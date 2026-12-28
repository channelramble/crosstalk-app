using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Crosstalk;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Crypto.Signers;
using Org.BouncyCastle.Security;
using Org.BouncyCastle.X509;

internal static class UpdateChecks
{
    const string Platform = "windows-x64";
    const string Name = "Crosstalk-windows-x64-setup.exe";
    const string Tag = "v0.15.4";

    // Entirely in memory. Sign a fictional manifest with a fresh disposable
    // key and verify both the metadata and the exact installer bytes.
    public static async Task Run(Action<bool, string> check)
    {
        foreach (var tag in new[] { "v1", "1.2.3", "v1.2.3/other", "v1.2.3\n", "v1.2.3-beta", "v1.٢.3" })
            check(!WindowsUpdate.ValidTag(tag), "Invalid tag rejected");
        check(Bridge.Decode("""{"t":"setting","act":"native.update","value":"v0.15.4"}""")
            is ActionMessage { T:"setting", Act:"native.update" }, "Version tag setting");
        foreach (var valid in new[] {
            """{"t":"setting","act":"native.update.found","value":"v0.15.4"}""",
            """{"t":"setting","act":"native.update.now"}""", """{"t":"setting","act":"native.update.now","value":true}""",
            """{"t":"setting","act":"native.update.auto","value":false}""" })
            check(Bridge.Decode(valid) is ActionMessage { T: "setting" }, "Update frame");
        foreach (var invalid in new[] {
            """{"t":"setting","act":"native.update.found","value":"latest"}""",
            """{"t":"setting","act":"native.update.auto"}""",
            """{"t":"setting","act":"native.update.auto","value":"off"}""",
            """{"t":"setting","act":"native.update"}""",
            """{"t":"setting","act":"native.update","value":true}""",
            """{"t":"setting","act":"native.update","value":"https://example.invalid/app.exe"}""",
            """{"t":"setting","act":"native.update","value":"v2.3.4","value":"v2.9.0"}""" })
            check(Bridge.Decode(invalid) is null, "Invalid update frame");
        var test = new Ed25519PrivateKeyParameters(new SecureRandom());
        var spki = SubjectPublicKeyInfoFactory.CreateSubjectPublicKeyInfo(test.GeneratePublicKey()).GetDerEncoded();
        var testKeys = new[] { Convert.ToBase64String(spki) };
        var file = "Fictional file for the update test."u8.ToArray();
        var hash = Convert.ToHexStringLower(SHA256.HashData(file));
        using var server = new Release();
        using var client = new HttpClient(server);
        Task<WindowsUpdate> Check(string installed = "1.0.0", string platform = Platform, string[]? keys = null) =>
            WindowsUpdate.CheckAsync(client, keys ?? testKeys, platform, Tag, installed, CancellationToken.None);
        void Publish(string name = Name, long? size = null, string? claimed = null)
        {
            var apps = JsonSerializer.SerializeToUtf8Bytes(new
            {
                version = "1.2.3", minHub = "0.15.4",
                files = new Dictionary<string, object> { [Platform] = new { name, size = size ?? file.Length, sha256 = claimed ?? hash } }
            });
            var sums = Encoding.UTF8.GetBytes($"{Convert.ToHexStringLower(SHA256.HashData(apps))}  apps.json\n{hash}  {Name}\n");
            var signer = new Ed25519Signer();
            signer.Init(true, test);
            signer.BlockUpdate(sums, 0, sums.Length);
            server.Files["SHA256SUMS.sig"] = Encoding.UTF8.GetBytes(Convert.ToBase64String(signer.GenerateSignature()) + "\n");
            server.Files["SHA256SUMS"] = sums;
            server.Files["apps.json"] = apps;
            server.Files[Name] = file;
        }
        async Task Reject(Func<Task> act, string reason)
        {
            try { await act(); }
            catch (Exception e) when (e is InvalidDataException or KeyNotFoundException or HttpRequestException)
            {
                check(true, reason);
                return;
            }
            throw new InvalidOperationException(reason);
        }
        Publish();
        var update = await Check();
        check(update.Version == "1.2.3" && update.Name == Name && update.Size == file.Length, "Verified newer signed version");
        using var verified = new MemoryStream();
        await update.DownloadAsync(verified, CancellationToken.None);
        check(verified.ToArray().SequenceEqual(file), "Exact file fetched from a fixed GitHub asset URL");
        verified.Position = 0;
        verified.WriteByte(0);
        await Reject(() => update.VerifyAsync(verified, CancellationToken.None), "Changed staged file");
        await Reject(() => Check("1.2.3"), "Already installed");
        await Reject(() => Check("2.1.0"), "Rollback");
        await Reject(() => Check(platform: "windows-arm64"), "Wrong architecture");
        await Reject(() => Check(keys: WindowsUpdate.ReleaseKeys), "Unsigned by the real release key");
        server.Files["apps.json"][0] ^= 1;
        await Reject(() => Check(), "Unverified manifest");
        server.Files["SHA256SUMS"][0] ^= 1;
        await Reject(() => Check(), "Changed signed checksums");
        Publish("../installer.exe");
        await Reject(() => Check(), "Unsafe installer filename");
        Publish(size: 0);
        await Reject(() => Check(), "Empty file rejected");
        Publish(size: long.MaxValue);
        await Reject(() => Check(), "Oversized file rejected");
        Publish(claimed: new string('a', 64));
        await Reject(() => Check(), "Manifest and signed list must agree");
        Publish();
        server.Files[Name] = [0, 1, 2];
        await Reject(() => update.DownloadAsync(new MemoryStream(), CancellationToken.None), "Truncated bytes");
        server.Files[Name] = new byte[file.Length];
        await Reject(() => update.DownloadAsync(new MemoryStream(), CancellationToken.None), "Different bytes with the right length");
        server.Redirect = new Uri("https://example.invalid/another-host");
        await Reject(() => Check(), "No untrusted redirects");
        server.Redirect = new Uri("http://github.com/not-secure");
        await Reject(() => Check(), "No plain HTTP redirects");
    }

    sealed class Release : HttpMessageHandler
    {
        public readonly Dictionary<string, byte[]> Files = new();
        public Uri? Redirect;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            if (request.Method != HttpMethod.Get || request.Headers.Authorization != null || request.Headers.Contains("Cookie") ||
                request.RequestUri is not { } url || url.Query.Length != 0 ||
                !url.AbsoluteUri.StartsWith("https://github.com/channelramble/crosstalk-app/releases/download/" + Tag + "/", StringComparison.Ordinal))
                throw new InvalidOperationException("Unexpected request or credentials in updater");
            if (Redirect != null)
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.Redirect) { Headers = { Location = Redirect } });
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(Files[url.Segments[^1]]) });
        }
    }
}
