using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Crypto.Signers;
using Org.BouncyCastle.Security;

namespace Crosstalk;

/// The hub supplies only a release tag. Installer URLs, trusted keys and
/// architecture come from the app. No request carries the user's hub token.
public sealed class WindowsUpdate
{
    const string Releases = "https://github.com/channelramble/crosstalk-app/releases/download/";
    // Ed25519 SubjectPublicKeyInfo, kept in sync with hub/src/selfUpdate.ts.
    internal static readonly string[] ReleaseKeys = ["MCowBQYDK2VwAyEATsmjDiyf6XOvgvjT6pLBZPL6AuyohLDMFRG8cIEuVHI="];
    static readonly HttpClient Client = new(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false })
        { Timeout = Timeout.InfiniteTimeSpan };
    public static string? Platform => RuntimeInformation.ProcessArchitecture switch
    {
        Architecture.X64 => "windows-x64",
        Architecture.Arm64 => "windows-arm64",
        _ => null
    };

    readonly HttpClient client;
    readonly string hash;
    readonly Uri address;
    public string Version { get; }
    public string Name { get; }
    public long Size { get; }

    WindowsUpdate(HttpClient client, Uri release, string version, string name, long size, string hash)
    {
        this.client = client;
        address = new Uri(release, name);
        Version = version;
        Name = name;
        Size = size;
        this.hash = hash;
    }

    public static bool ValidTag(string? tag) => tag is { Length: > 1 and <= 48 } &&
        Regex.IsMatch(tag, @"\Av[0-9]{1,8}\.[0-9]{1,8}\.[0-9]{1,8}\z");

    public static Task<WindowsUpdate> CheckAsync(string tag, string installed, CancellationToken cancel) =>
        CheckAsync(Client, ReleaseKeys, Platform, tag, installed, cancel);

    internal static async Task<WindowsUpdate> CheckAsync(HttpClient client, string[] keys, string? platform,
        string tag, string installed, CancellationToken cancel)
    {
        if (!ValidTag(tag) || platform is not ("windows-x64" or "windows-arm64")) throw new InvalidDataException();
        var root = new Uri(Releases + tag + "/");
        var sums = await Read(client, new Uri(root, "SHA256SUMS"), 256 * 1024, cancel);
        var encoded = await Read(client, new Uri(root, "SHA256SUMS.sig"), 256, cancel);
        var signature = Convert.FromBase64String(Encoding.ASCII.GetString(encoded).Trim());
        if (signature.Length != 64 || !keys.Any(key => Signed(key, sums, signature))) throw new InvalidDataException();

        var manifest = await Read(client, new Uri(root, "apps.json"), 512 * 1024, cancel);
        var name = "Crosstalk-" + platform + "-setup.exe";
        var hashes = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (string row in Encoding.UTF8.GetString(sums).Split('\n', StringSplitOptions.RemoveEmptyEntries))
        {
            var match = Regex.Match(row, @"\A([0-9a-fA-F]{64}) [ *]([^\r\n]+)\r?\z");
            if (!match.Success || !hashes.TryAdd(match.Groups[2].Value, match.Groups[1].Value.ToLowerInvariant()))
                throw new InvalidDataException();
        }
        if (!hashes.TryGetValue("apps.json", out var expected) || !hashes.TryGetValue(name, out var hash) ||
            Convert.ToHexStringLower(SHA256.HashData(manifest)) != expected) throw new InvalidDataException();
        using var json = JsonDocument.Parse(manifest, new() { MaxDepth = 12, AllowDuplicateProperties = false });
        var version = json.RootElement.GetProperty("version").GetString();
        var file = json.RootElement.GetProperty("files").GetProperty(platform);
        long size = file.GetProperty("size").GetInt64();
        if (version == null || !ValidTag("v" + version) || !System.Version.TryParse(version, out var newer)
            || !System.Version.TryParse(installed, out var current) || newer <= current || size is < 1 or > 512 * 1024 * 1024
            || file.GetProperty("name").GetString() != name || file.GetProperty("sha256").GetString() != hash)
            throw new InvalidDataException();
        return new WindowsUpdate(client, root, version, name, size, hash);
    }

    static bool Signed(string spki, byte[] text, byte[] signature)
    {
        var key = PublicKeyFactory.CreateKey(Convert.FromBase64String(spki));
        if (key is not Ed25519PublicKeyParameters ed25519) return false;
        var verifier = new Ed25519Signer();
        verifier.Init(false, ed25519);
        verifier.BlockUpdate(text, 0, text.Length);
        return verifier.VerifySignature(signature);
    }

    static async Task<HttpResponseMessage> Open(HttpClient client, Uri url, CancellationToken cancel)
    {
        // GitHub serves release files by redirecting to its short-lived asset URLs.
        for (int i = 0; i < 4; i++)
        {
            if (url.Scheme != "https" || !url.IsDefaultPort || url.UserInfo != "" || url.Fragment != "" ||
                url.Host is not ("github.com" or "release-assets.githubusercontent.com" or "objects.githubusercontent.com"
                    or "github-releases.githubusercontent.com")) throw new InvalidDataException();
            using var request = new HttpRequestMessage(HttpMethod.Get, url);
            request.Headers.UserAgent.ParseAdd("Crosstalk-Windows");
            var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancel);
            if (response.StatusCode == HttpStatusCode.OK) return response;
            using (response)
            {
                if (response.StatusCode is not (HttpStatusCode.MovedPermanently or HttpStatusCode.Redirect or
                    HttpStatusCode.SeeOther or HttpStatusCode.TemporaryRedirect or HttpStatusCode.PermanentRedirect) ||
                    response.Headers.Location is not { } location) throw new HttpRequestException();
                url = new Uri(url, location);
            }
        }
        throw new InvalidDataException();
    }

    static async Task<byte[]> Read(HttpClient client, Uri url, int limit, CancellationToken cancel)
    {
        using var response = await Open(client, url, cancel);
        await response.Content.LoadIntoBufferAsync(limit, cancel);
        return await response.Content.ReadAsByteArrayAsync(cancel);
    }

    /// Use a new file in a private update directory and keep it locked for
    /// reading until the installer starts, including the final checksum check.
    public async Task DownloadAsync(Stream output, CancellationToken cancel, IProgress<TransferCount>? progress = null)
    {
        using var watch = new TransferWatch(cancel, progress);
        using var response = await Open(client, address, watch.Token);
        if (response.Content.Headers.ContentLength is long bytes && bytes != Size) throw new InvalidDataException();
        using var input = await response.Content.ReadAsStreamAsync(watch.Token);
        await watch.Copy(input, output, Size, Size);
        await output.FlushAsync(watch.Token);
        await VerifyAsync(output, cancel);
    }

    public async Task VerifyAsync(Stream input, CancellationToken cancel)
    {
        if (input.Length != Size) throw new InvalidDataException();
        input.Position = 0;
        if (Convert.ToHexStringLower(await SHA256.HashDataAsync(input, cancel)) != hash) throw new InvalidDataException();
    }
}
