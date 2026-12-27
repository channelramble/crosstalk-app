using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Crosstalk;

/// Only a paired origin and a recognized download API are credential-bearing.
/// URLs in agent text, chat deep links and redirect targets never qualify.
public sealed record Transfer(Machine Machine, Uri Uri, string Name)
{
    static bool SingleValue(Uri uri, string key) =>
        uri.Query.StartsWith("?" + key + "=", StringComparison.Ordinal) &&
        uri.Query.Length > key.Length + 2 && !uri.Query.Contains('&');

    public static Transfer? Resolve(Session session, Link request)
    {
        if (request.T is not ("save" or "preview" or "share") || SessionStore.Home(session) is null ||
            !Uri.TryCreate(request.Url, UriKind.Absolute, out var uri) || !Hubs.Allowed(uri) ||
            !string.IsNullOrEmpty(uri.Fragment) || request.Url.Any(char.IsControl) || request.Url.Contains('\\')) return null;
        var machine = session.Machines.FirstOrDefault(m => m.Url == Hubs.Origin(uri));
        if (machine is null || !request.Url.StartsWith(machine.Url + "/api/", StringComparison.Ordinal)) return null;
        var path = uri.AbsolutePath;
        if (!request.Url.StartsWith(machine.Url + path, StringComparison.Ordinal) ||
            Regex.IsMatch(path, "%(2e|5c|2f|00)", RegexOptions.IgnoreCase)) return null;
        const string room = @"^/api/rooms/[a-zA-Z0-9_-]+/";
        var allowed = (uri.Query == "" && (Regex.IsMatch(path, room + "uploads/[^/]+$") ||
                                            Regex.IsMatch(path, @"^/api/chats/[a-zA-Z0-9_-]+/export\.md$"))) ||
                      (SingleValue(uri,"path") && Regex.IsMatch(path, room + "files$")) ||
                      (SingleValue(uri,"file") && Regex.IsMatch(path, room + "folders/[a-zA-Z0-9_-]+/[^/]+$"));
        return allowed ? new Transfer(machine, uri, SafeName(request.Name)) : null;
    }

    public static string SafeName(string? value)
    {
        var name = Regex.Replace(value ?? "", """[\x00-\x1F\x7F<>:"/\\|?*\u202A-\u202E\u2066-\u2069]""", "_").Trim(' ','.');
        if (name.Length > 160) name = name[^160..].TrimStart(' ', '.');
        if (name.Length == 0) return "download";
        if (Regex.IsMatch(name, @"\.(lnk|desktop|command|url|scf|pif|exe|com|bat|cmd|ps1|vbs|msi|scr|hta|js|jse|wsf|jar|msix|reg|iso|chm|vbe|ws|wsh|msp|msu|msc|dll|appx|application|cpl|inf|gadget|msixbundle|sct|vb|psm1|cmd|com|sh)$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant))
            name += ".download";
        return Regex.IsMatch(name, @"^(CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³]) *(\.|$)", RegexOptions.IgnoreCase) ? "_" + name : name;
    }

    internal static IReadOnlyList<string> PreviewExtensions { get; } =
        ["png", "jpg", "jpeg", "gif", "bmp", "webp", "txt", "md", "pdf", "wav", "mp3", "mp4", "mov", "webm"];
    public bool CanPreview => PreviewExtensions.Contains(Path.GetExtension(Name).TrimStart('.'), StringComparer.OrdinalIgnoreCase);

    public static async Task<string> UploadAsync(Machine machine, string room, string name, Stream file, CancellationToken cancel,
        IProgress<TransferCount>? progress = null)
    {
        if (!Destination.Id(room)) throw new InvalidDataException();
        string prefix = $"/api/rooms/{room}/uploads";
        var endpoint = new Uri(machine.Url + prefix + "?name=" + Uri.EscapeDataString(SafeName(name)));
        using var request = Requests.Authorized(machine, HttpMethod.Post, endpoint);
        using var watch = new TransferWatch(cancel, progress);
        JsonElement result;
        try
        {
            request.Content = new Upload(file, watch);
            using var response = await Requests.Client.SendAsync(request, watch.Token);
            response.EnsureSuccessStatusCode();
            result = await response.Content.ReadFromJsonAsync<JsonElement>(watch.Token);
        }
        catch (OperationCanceledException) when (!cancel.IsCancellationRequested) { throw new TimeoutException(); }
        var filename = result.GetProperty("filename").GetString();
        if (filename is not {Length: > 0 and < 1024} || filename is "." or ".." || filename.Any(char.IsControl) ||
            filename.IndexOfAny(['/', '\\']) != -1) throw new InvalidDataException();
        return prefix + "/" + Uri.EscapeDataString(filename);
    }

    internal sealed class Upload(Stream input, TransferWatch watch) : HttpContent
    {
        protected override bool TryComputeLength(out long length)
        {
            length = input.CanSeek ? input.Length - input.Position : 0;
            return input.CanSeek;
        }

        protected override Task SerializeToStreamAsync(Stream stream, TransportContext? context) =>
            watch.Copy(input, stream, input.CanSeek ? input.Length - input.Position : null);
    }

    public async Task CopyToAsync(Stream output, CancellationToken cancel, int? limit = null,
        IProgress<TransferCount>? progress = null)
    {
        using var watch = new TransferWatch(cancel, progress);
        try
        {
            using var request = Requests.Authorized(Machine, HttpMethod.Get, Uri);
            using var response = await Requests.Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, watch.Token);
            response.EnsureSuccessStatusCode();
            using var input = await response.Content.ReadAsStreamAsync(watch.Token);
            await watch.Copy(input, output, response.Content.Headers.ContentLength, limit);
        }
        catch (OperationCanceledException) when (!cancel.IsCancellationRequested) { throw new TimeoutException(); }
    }
}

public readonly record struct TransferCount(long Bytes, long? Total)
{
    public string Label => Total > 0 ? $"{Math.Min(100, Bytes * 100 / Total.Value)}%" : $"{Bytes / 1024} KB";
}

// Measure stalls only. Steady progress can take much longer than HttpClient's
// default 100 seconds, especially when sending a folder over home broadband.
internal sealed class TransferWatch : IDisposable
{
    readonly CancellationTokenSource lifetime;
    readonly IProgress<TransferCount>? progress;
    static readonly TimeSpan timeout = TimeSpan.FromSeconds(60);
    public CancellationToken Token => lifetime.Token;

    public TransferWatch(CancellationToken cancel, IProgress<TransferCount>? progress)
    {
        this.progress = progress;
        lifetime = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        lifetime.CancelAfter(timeout);
    }

    public async Task Copy(Stream input, Stream output, long? total, long? limit = null)
    {
        if (limit != null && total > limit) throw new InvalidDataException();
        byte[] buffer = new byte[81920];
        long received = 0;
        long last = 0;
        while (await input.ReadAsync(buffer, Token) is int length && length > 0)
        {
            received += length;
            if (limit != null && received > limit) throw new InvalidDataException();
            await output.WriteAsync(buffer.AsMemory(0, length), Token);
            lifetime.CancelAfter(timeout);
            if (Environment.TickCount64 - last >= 150)
            {
                last = Environment.TickCount64;
                progress?.Report(new(received, total));
            }
        }
        if (total != null && received != total) throw new EndOfStreamException();
        progress?.Report(new(received, total));
    }

    public void Dispose() => lifetime.Dispose();
}

internal static class Requests
{
    internal static readonly HttpClient Client = new(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false })
        { Timeout = Timeout.InfiniteTimeSpan, MaxResponseContentBufferSize = 1024 * 1024 };
    internal static HttpRequestMessage Authorized(Machine machine, HttpMethod method, Uri url)
    {
        if (!Hubs.Allowed(url) || Hubs.Origin(url) != machine.Url || url.Fragment != "") throw new InvalidDataException();
        return new HttpRequestMessage(method,url) { Headers = { Authorization = new AuthenticationHeaderValue("Bearer",machine.Token) } };
    }
}
