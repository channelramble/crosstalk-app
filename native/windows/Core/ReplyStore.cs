using System.Text.Json;

namespace Crosstalk;

// Remember only the upload references, never the original local paths.
internal sealed record DraftFile(string Name, string Url)
{
    public override string ToString() => "Draft attachment";
}

// A null file list denotes a notification reply. A text-only paste has an
// empty list and may be addressed to the next chat on the selected machine.
internal sealed record SavedReply(string Id, string? Binding, string? Room, string Text,
    DraftFile[]? Files = null, bool? Home = null)
{
    internal static string Key(Machine source) => Presented.TagOf(source.Url, "reply:" + source.Token);
    internal Machine? Resolve(Session? saved)
    {
        if (Binding == null || !(Destination.Id(Room) || (Room == null && Files is { Length: 0 }))) return null;
        return saved?.Machines.FirstOrDefault(m => Key(m) == Binding && (Home == null || Home == m.Home));
    }
    public override string ToString() => "Unconfirmed draft";
}

internal sealed class ReplyStore(ISecrets disk)
{
    // The queue is process-local. Backup copies outlive a one-way bridge
    // send, but a restart must never automatically resend the text.
    readonly Dictionary<string, SavedReply> waiting = new();
    internal SavedReply[] Waiting => waiting.Values.ToArray();
    internal void Queue(SavedReply reply) => waiting[reply.Id] = reply;
    internal void Retire(string id) => waiting.Remove(id);
    internal SavedReply[] Read() => disk.Read() is { } file
        ? JsonSerializer.Deserialize<SavedReply[]>(file, Bridge.Json) ?? [] : [];

    internal bool Contains(string id) => Read().Any(reply => reply.Id == id);

    internal SavedReply Keep(Machine? source, string? room, string text, DraftFile[]? files = null)
    {
        var reply = new SavedReply(Guid.NewGuid().ToString("N"), source == null ? null : SavedReply.Key(source),
            room, text, files, source?.Home);
        var saved = Read().Append(reply).ToArray();
        disk.Write(JsonSerializer.Serialize(saved, Bridge.Json));
        return reply;
    }

    internal void Delete(string id)
    {
        Retire(id);
        var remain = Read().Where(reply => reply.Id != id).ToArray();
        if (remain.Length == 0) disk.Write(null);
        else disk.Write(JsonSerializer.Serialize(remain, Bridge.Json));
    }

    internal void Clear()
    {
        waiting.Clear();
        disk.Write(null);
    }
}

// A copy has one immutable payload and id, even across restarts. A retry
// therefore matches the page's receipt history. Only accept receipts in
// a window and document that offered that copy to the original pairing.
internal sealed class DraftReceipts
{
    readonly HashSet<string> attempts = new();
    internal object Begin(SavedReply copy, Session? session)
    {
        var source = copy.Resolve(session) ?? throw new InvalidOperationException();
        if (attempts.Count >= 256 && !attempts.Contains(copy.Id)) attempts.Remove(attempts.First());
        attempts.Add(copy.Id);
        return new { t = "compose", id = copy.Id, machine = source.Key, room = copy.Room,
            text = copy.Text, attachments = copy.Files ?? Array.Empty<DraftFile>() };
    }

    internal bool Complete(Composed receipt, ReplyStore store, Session? session)
    {
        if (!attempts.Remove(receipt.Id) || !receipt.Ok) return false;
        if (!store.Read().Any(copy => copy.Id == receipt.Id && copy.Resolve(session) != null)) return false;
        store.Delete(receipt.Id);
        return true;
    }

    internal void Clear() => attempts.Clear();
}
