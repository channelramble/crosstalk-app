using System.Net;
using System.Net.Http.Json;
using System.Text.Json;

namespace Crosstalk;

public static class Hubs
{
    public static string DeviceName => Environment.MachineName;

    public static string Origin(Uri url) => url.GetComponents(UriComponents.SchemeAndServer, UriFormat.UriEscaped);

    public static bool Allowed(Uri uri)
    {
        if (!uri.IsAbsoluteUri || !string.IsNullOrEmpty(uri.UserInfo) || uri.IsDefaultPort == false && uri.Port is < 1 or > 65535)
            return false;
        if (uri.Scheme == Uri.UriSchemeHttps) return true;
        if (uri.Scheme != Uri.UriSchemeHttp) return false;
        string host = uri.IdnHost.ToLowerInvariant();
        if (!IPAddress.TryParse(host, out var ip))
            return !host.Contains('.') || new[] { ".local", ".lan", ".home", ".home.arpa", ".internal" }.Any(s => host.EndsWith(s, StringComparison.Ordinal));
        if (IPAddress.IsLoopback(ip)) return true;
        if (ip.IsIPv4MappedToIPv6) return false;
        var octets = ip.GetAddressBytes();
        if (octets.Length == 16) return ip.IsIPv6LinkLocal || (octets[0] & 0xfe) == 0xfc;
        return octets[0] switch
        {
            10 => true,
            172 => octets[1] is >= 16 and <= 31,
            192 => octets[1] == 168,
            169 => octets[1] == 254,
            100 => octets[1] is >= 64 and <= 127,
            _ => false,
        };
    }

    public static bool OnApplication(Uri hub, string? source) =>
        Uri.TryCreate(source, UriKind.Absolute, out var uri) && Allowed(uri) && uri.AbsolutePath == "/" && uri.Query == ""
        && string.Equals(uri.Scheme, hub.Scheme, StringComparison.Ordinal)
        && string.Equals(uri.IdnHost, hub.IdnHost, StringComparison.OrdinalIgnoreCase) && uri.Port == hub.Port;

    public static bool External(string? input, out Uri? url)
    {
        if (!Uri.TryCreate(input, UriKind.Absolute, out url) || input!.Any(char.IsControl)) return false;
        return url.Scheme is "tel" or "mailto" || url.Scheme is "https" or "http" && url.UserInfo == "";
    }

    public static (Uri Hub, string Code)? Pairing(string address, string code)
    {
        var text = address.Trim();
        if (text.Length == 0 || text.Any(char.IsControl)) return null;
        if (!text.Contains("://"))
        {
            // Never silently downgrade an explicit HTTPS link.
            var local = Uri.TryCreate("http://" + text, UriKind.Absolute, out var candidate) && Allowed(candidate);
            text = (local ? "http://" : "https://") + text;
        }
        if (!Uri.TryCreate(text, UriKind.Absolute, out var uri) || !Allowed(uri) ||
            uri.AbsolutePath != "/" || uri.Query.Length != 0) return null;
        if (uri.Fragment.StartsWith("#pair=", StringComparison.Ordinal)) code = uri.Fragment[6..];
        else if (uri.Fragment.Length != 0 && !uri.Fragment.StartsWith("#/", StringComparison.Ordinal)) return null;
        var bare = code.Trim().Replace("-", "").ToUpperInvariant();
        if (bare.Length != 8 || !bare.All(char.IsAsciiLetterOrDigit)) return null;
        return (new Uri(Origin(uri)), bare.Insert(4, "-"));
    }

    public static readonly HttpClient Client = new(new HttpClientHandler
    {
        AllowAutoRedirect = false, UseCookies = false
    }) { Timeout = TimeSpan.FromSeconds(12), MaxResponseContentBufferSize = 64 * 1024 };

    internal sealed class PairFailure(string message, bool rejected) : Exception(message)
    {
        public bool Rejected { get; } = rejected;
    }

    internal static string PairMessage(int status, string body)
    {
        try
        {
            using var json = JsonDocument.Parse(body);
            var root = json.RootElement;
            if (root.ValueKind == JsonValueKind.Object && root.TryGetProperty("error", out var error) &&
                error.ValueKind == JsonValueKind.String && error.GetString()?.Trim() is { Length: > 0 and <= 2048 } text)
                return text;
        }
        catch (JsonException) { /* A rejected host name returns plain text, proxies may return HTML. */ }
        if (status == 421 && body.Trim() is { Length: > 0 and <= 2048 } reason && !reason.Contains('<')) return reason;
        return status switch
        {
            401 => "The code wasn't accepted. Get a new one on your computer and try again.",
            429 => "Too many attempts. Wait a few minutes and try again.",
            502 or 503 => "Crosstalk isn't running on this computer.",
            _ => $"Pairing failed (HTTP {status}). Check the address and try again."
        };
    }

    public static async Task<Session> PairAsync(Uri hub, string code, HttpClient? client = null)
    {
        if (!Allowed(hub)) throw new ArgumentException("Check the computer address. Use HTTPS outside your local network.");
        using var reply = await (client ?? Client).PostAsJsonAsync(new Uri(hub, "/api/pair"),
            new { code, name = DeviceName, platform = "Windows app" });
        if (!reply.IsSuccessStatusCode)
        {
            var text = await reply.Content.ReadAsStringAsync();
            throw new PairFailure(PairMessage((int)reply.StatusCode, text), reply.StatusCode == HttpStatusCode.Unauthorized);
        }
        var payload = await reply.Content.ReadFromJsonAsync<JsonElement>();
        if (payload.ValueKind != JsonValueKind.Object || !payload.TryGetProperty("token", out var token) ||
            token.ValueKind != JsonValueKind.String || token.GetString() is not { Length: > 0 } value)
            throw new InvalidDataException();
        return new Session([new("", DeviceName, Origin(hub), value, true)]);
    }
}

/// <summary>A single local secret owns the whole session. The page cannot change its home origin.</summary>
public interface ISecrets
{
    string? Read();
    void Write(string? value);
}

public sealed class SessionStore(ISecrets secrets)
{
    public static Uri? Home(Session session)
    {
        if (session.Machines is not { Length: > 0 and <= 100 }) return null;
        Uri? home = null;
        var keys = new HashSet<string>();
        foreach (var m in session.Machines)
        {
            if (m is not { Token.Length: > 0, Name: not null, Key: not null } ||
                !Uri.TryCreate(m.Url, UriKind.Absolute, out var url) || !Hubs.Allowed(url) ||
                url.AbsolutePath != "/" || url.Query != "" || url.Fragment != "" || m.Url != Hubs.Origin(url)
                || m.Key != (m.Home ? "" : m.Url) || !keys.Add(m.Url))
                return null;
            if (!m.Home) continue;
            if (home is not null) return null;
            home = url;
        }
        return home;
    }

    public Session? Restore()
    {
        if (secrets.Read() is not { } data) return null;
        var session = JsonSerializer.Deserialize<Session>(data, Bridge.Json);
        // An unreadable record is not permission to replace the sign-ins or clear drafts.
        if (session is null || session.Ended != null || Home(session) == null) throw new InvalidDataException();
        return session;
    }

    internal void Clear() => secrets.Write(null);

    public bool Save(Uri trusted, Session session)
    {
        // A remote expiry is a request for repair, never a write or an erasure.
        if (session.Ended != null) return false;
        if (session.Machines.Length == 0) { Clear(); return true; }
        if (Home(session) is not { } home || !Hubs.OnApplication(trusted, home.AbsoluteUri)) return false;
        secrets.Write(JsonSerializer.Serialize(session, Bridge.Json));
        return true;
    }
}
