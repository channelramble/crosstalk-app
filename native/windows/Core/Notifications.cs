using System.Net.Http.Json;
using System.Net.WebSockets;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Crosstalk;

public sealed record SourceComputer(string Url, string Name);
public sealed record Permission(string Id, string Kind);
public sealed record Notice(string Tag, string Title, string Body, string? Room, Permission? Approval, bool Question = false, bool Reply = false, SourceComputer? From = null, bool Request = false, string? Url = null)
{
    // Windows may wrap each line into several visual lines. Use a tighter
    // budget than the transport and defer a doubtful command to its chat.
    public bool Fits(double scale = 1)
    {
        if (string.IsNullOrWhiteSpace(Body) || Body.Length > 150 || Body.TrimEnd().EndsWith('…') ||
            Body.TrimEnd().EndsWith("...", StringComparison.Ordinal) || Body.Any(c => char.IsControl(c) && c != '\n' && c != '\r') ||
            Body.Any(c => char.GetUnicodeCategory(c) is System.Globalization.UnicodeCategory.Format or
                System.Globalization.UnicodeCategory.LineSeparator or System.Globalization.UnicodeCategory.ParagraphSeparator)) return false;
        var columns = Math.Max(1, (int)(24 / Math.Max(1, scale)));
        var lines = Body.ReplaceLineEndings("\n").Split('\n');
        return lines.Length <= 3 && lines.Sum(line => Math.Max(1, (line.Sum(c => c <= 127 ? 1 : 2) + columns - 1) / columns)) <= 3;
    }

    public static string Shorten(string text, int limit)
    {
        var value = new string(text.Select(c => char.IsControl(c) && c != '\r' && c != '\n' ? ' ' : c).ToArray());
        if (value.Length <= limit) return value;
        int end = char.IsHighSurrogate(value[limit - 1]) ? limit - 1 : limit;
        return value[..end] + "…";
    }

    // A request can be open-only because its text was clipped or too long.
    // Older computers identify requests only by a structured approval.
    // Persist only a flag for the canonical route. Never navigate to a URL
    // taken from notification text, or promote a relayed chat to this hub.
    public bool HomeRoute => From == null && Room != null && Url == $"./#/room/{Room}/home";
    public bool IsRequest => Request || Approval != null;
    // A relay's pending list describes its own requests only. A forwarded
    // request stays until that socket withdraws the original prefixed tag.
    public bool IsDirectRequest => IsRequest && From == null;
    public bool Actionable => From == null && Approval?.Id == Tag && Fits() && Room != null && !Question && Approval is { Kind: "command" or "file_change" or "permission" or "tool" };
    public bool MayReply => From == null && Room != null && !Question && !IsRequest && Reply;

    // Call only from an explicit activation of a trusted button after checking the OS lock state.
    public async Task AnswerAsync(Machine machine, string action, string? text, bool unlocked, CancellationToken cancel)
    {
        if (!unlocked || Room == null) throw new InvalidOperationException();
        string path;
        JsonContent content;
        if (action is "approve" or "deny" && Actionable)
        {
            path = "/api/approvals/" + Approval!.Id;
            content = JsonContent.Create(new { decision = action });
        }
        else if (action == "reply" && MayReply && !string.IsNullOrWhiteSpace(text))
        {
            path = "/api/rooms/" + Room + "/messages";
            content = JsonContent.Create(new { text });
        }
        else throw new InvalidOperationException();
        using var request = Requests.Authorized(machine,HttpMethod.Post,new Uri(machine.Url + path));
        request.Content = content;
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        timeout.CancelAfter(TimeSpan.FromSeconds(30));
        using var response = await Requests.Client.SendAsync(request,timeout.Token);
        response.EnsureSuccessStatusCode();
    }
}

public sealed record NoticeEvent(string T, Notice? Note, string? Tag)
{
    static bool Id(string? s) => s is {Length: > 0 and <= 256} && Regex.IsMatch(s, @"\A[A-Za-z0-9_-]+\z");
    static bool ValidTag(string? s) => s is { Length: > 0 and <= 512 } && !s.Any(char.IsControl);
    public static NoticeEvent? Parse(ReadOnlySpan<byte> data)
    {
        try
        {
            var e = JsonSerializer.Deserialize<NoticeEvent>(data,Bridge.Json);
            if (e is { T: "ready" or "pong" }) return new(e.T, null, null);
            if (e is {T:"withdraw"} && ValidTag(e.Tag)) return e with {Note = null};
            if (e is not {T:"note",Note:{Title:not null,Body:not null} n} || !ValidTag(n.Tag) ||
                (n.Room != null && !Id(n.Room)) || (n.Approval != null && !Id(n.Approval.Id))) return null;
            if (n.From is { } source && (!Uri.TryCreate(source.Url, UriKind.Absolute, out var origin) ||
                !Hubs.Allowed(origin) || Hubs.Origin(origin) != source.Url || source.Name is null)) return null;
            return e with {Tag = n.Tag};
        }
        catch (JsonException) { return null; }
    }
}

// Windows can retain an old notification while its computer is asleep.
// A route is safe to open, but an approval needs a current replay.
internal sealed class NoteConnection
{
    enum Status { Offline, Replaying, Live }
    volatile Status status;
    internal bool Receiving => status != Status.Offline;
    internal bool CanAct => status == Status.Live;
    internal void BeginReplay() => status = Status.Replaying;
    internal void Reconciled() { if (status == Status.Replaying) status = Status.Live; }
    internal void Disconnected() => status = Status.Offline;
}

// A transport pong proves only that the socket is alive. Keep the connect
// deadline through the first JSON ready, even across fragmented or noisy data.
internal sealed class NoteHandshake(CancellationToken deadline, CancellationToken listener)
{
    enum Stage { Waiting, Replaying, Live }
    Stage stage;
    internal CancellationToken ReceiveToken => stage == Stage.Waiting ? deadline : listener;

    internal bool Accept(NoticeEvent item)
    {
        ReceiveToken.ThrowIfCancellationRequested();
        if (stage == Stage.Waiting)
        {
            if (item.T != "ready") return false;
            stage = Stage.Replaying;
            return true;
        }
        if (item.T == "ready") return false;
        if (item.T == "pong")
        {
            if (stage != Stage.Replaying) return false;
            stage = Stage.Live;
        }
        // Older computers may never answer the JSON ping. Keep delivering
        // their notes and withdrawals without inferring a complete replay.
        return true;
    }
}

public static class NotificationStream
{
    /// One connection per machine. Acceptance means the OS has accepted the
    /// notice, not merely that it reached our process. Push can cover failures.
    public static async Task ListenAsync(Machine machine, Func<NoticeEvent,Task<bool>> receive, CancellationToken cancel, Action? refused = null,
        Action? disconnected = null)
    {
        if (!Uri.TryCreate(machine.Url, UriKind.Absolute, out var origin) || !Hubs.Allowed(origin) ||
            Hubs.Origin(origin) != machine.Url) throw new InvalidDataException();
        var uri = new UriBuilder(origin) { Scheme = origin.Scheme == "https" ? "wss" : "ws", Path = "/api/notes/stream" }.Uri;
        var retry = 1;
        while (!cancel.IsCancellationRequested)
        {
            try
            {
                using var client = new ClientWebSocket();
                client.Options.CollectHttpResponseDetails = true;
                client.Options.KeepAliveInterval = TimeSpan.FromSeconds(30);
                client.Options.KeepAliveTimeout = TimeSpan.FromSeconds(15);
                client.Options.SetRequestHeader("Authorization", "Bearer " + machine.Token);
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancel);
                timeout.CancelAfter(TimeSpan.FromSeconds(20));
                // Block redirects before credentials could be replayed to another origin.
                using var transport = new HttpMessageInvoker(new SocketsHttpHandler {AllowAutoRedirect=false,UseCookies=false});
                try { await client.ConnectAsync(uri,transport,timeout.Token); }
                catch (WebSocketException) when (client.HttpStatusCode is System.Net.HttpStatusCode.Unauthorized or System.Net.HttpStatusCode.Forbidden)
                {
                    refused?.Invoke();
                    return;
                }
                var data = new byte[256 * 1024];
                var handshake = new NoteHandshake(timeout.Token, cancel);
                while (client.State == WebSocketState.Open && !cancel.IsCancellationRequested)
                {
                    var count = 0;
                    ValueWebSocketReceiveResult part;
                    do
                    {
                        var token = handshake.ReceiveToken;
                        token.ThrowIfCancellationRequested();
                        part = await client.ReceiveAsync(data.AsMemory(count), token);
                        count += part.Count;
                        if (part.MessageType != WebSocketMessageType.Text || count == data.Length) throw new InvalidDataException();
                    } while (!part.EndOfMessage);
                    if (NoticeEvent.Parse(data.AsSpan(0,count)) is not { } e || !handshake.Accept(e)) continue;
                    if (e.T == "ready")
                    {
                        // The hub queues all pending approvals immediately after
                        // ready. Its reply to this application ping follows them.
                        timeout.CancelAfter(Timeout.InfiniteTimeSpan);
                        retry = 1;
                        await receive(e);
                        await client.SendAsync("{\"t\":\"ping\"}"u8.ToArray(), WebSocketMessageType.Text, true, cancel);
                        continue;
                    }
                    if (!await receive(e) || e.T != "note") continue;
                    var receipt = JsonSerializer.SerializeToUtf8Bytes(new { t = "got", tag = e.Tag });
                    await client.SendAsync(receipt,WebSocketMessageType.Text,true,cancel);
                }
            }
            catch (Exception e) when (e is WebSocketException or HttpRequestException or IOException or OperationCanceledException or InvalidDataException)
            {
                if (cancel.IsCancellationRequested) return;
            }
            finally { disconnected?.Invoke(); }
            await Task.Delay(TimeSpan.FromSeconds(retry),cancel);
            retry = Math.Min(60,retry * 2);
        }
    }
}
