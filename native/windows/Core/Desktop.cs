using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace Crosstalk;

// The machine key is an exact origin in the saved session, never a URL to fetch.
public sealed record Destination(string Machine, string Url)
{
    public static bool Id(string? s) => s is { Length: > 0 and <= 256 } && Regex.IsMatch(s, @"\A[a-zA-Z0-9_-]+\z");
    public static bool Route(string? value) => value is { Length: >= 3 and <= 280 } &&
        Regex.IsMatch(value, @"\A#/(room/[a-zA-Z0-9_-]+(?:/home)?|settings(/[a-zA-Z0-9_-]+)?|rooms|bookmarks|terminal|screen|devices|setup|usage)\z");
    public bool Available(Session? session) => Route(Url) && session?.Machines.Any(m => m.Key == Machine) == true;
    public Uri? LegacyAddress(Session? session)
    {
        if (Machine != "" || !Available(session) || SessionStore.Home(session!) is not { } origin) return null;
        var fragment = Url.StartsWith("#/room/", StringComparison.Ordinal) && Url.EndsWith("/home", StringComparison.Ordinal)
            ? Url[..^5] : Url;
        return new Uri(origin, fragment);
    }
    public static Destination? Notification(Machine source, string? room, bool home) =>
        Id(room) && room != "-" ? new(source.Key, "#/room/" + room + (home ? "/home" : "")) : null;

    public static Destination? FromUri(Uri url)
    {
        if (url.Scheme != "crosstalk" || url.Host != "room" || url.UserInfo != "" || url.Port != -1 ||
            url.Fragment != "" || !url.AbsolutePath.StartsWith('/') || !Id(url.AbsolutePath[1..])) return null;
        if (url.Query == "") return new("", "#/room" + url.AbsolutePath);
        if (!url.Query.StartsWith("?machine=", StringComparison.Ordinal) || url.Query.Contains('&')) return null;
        string machine = Uri.UnescapeDataString(url.Query[9..]);
        return Uri.TryCreate(machine, UriKind.Absolute, out var origin) && Hubs.Allowed(origin) && machine == Hubs.Origin(origin)
            ? new(machine, "#/room" + url.AbsolutePath) : null;
    }

    public static (Uri Hub, string Code)? Pairing(Uri url)
    {
        if (url.Scheme != "crosstalk" || url.Host != "pair" || url.UserInfo != "" || url.Port != -1 ||
            url.AbsolutePath is not ("/" or "") || !url.Query.StartsWith("?url=", StringComparison.Ordinal) ||
            url.Query.Contains('&') || !url.Fragment.StartsWith("#pair=", StringComparison.Ordinal)) return null;
        var address = Uri.UnescapeDataString(url.Query[5..]);
        return address.Contains('#') ? null : Hubs.Pairing(address + url.Fragment, "");
    }

    public static Uri? ChatLink(Session session, string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var link) || !Hubs.Allowed(link) ||
            !link.Fragment.StartsWith("#/room/", StringComparison.Ordinal) || !Route(link.Fragment)) return null;
        return session.Machines.Any(m => m.Url + "/" + link.Fragment == url) ? link : null;
    }
}

// Saved titles and the last route are protected by the app. Never cache messages,
// replies, command payloads or tokens in the window state.
public sealed record ChatSnapshot(string Origin, string[] Names, Destination? Selected)
{
    public static bool CanCache(Chats? list) => list != null && string.IsNullOrEmpty(list.Search?.Value);
    public Dictionary<string, string>? ComputerNames { get; init; }
    public static ChatSnapshot From(Chats list, Session session)
    {
        var rows = list.Sections.SelectMany(section => section.Rows);
        var selected = rows.FirstOrDefault(row => row.Selected);
        var route = selected != null && Destination.Id(selected.Room)
            ? new Destination(selected.Machine ?? "", "#/room/" + selected.Room) : null;
        return new(session.Machines.Single(m => m.Home).Url,
            rows.Take(300).Select(row => row.Title[..Math.Min(row.Title.Length, 240)]).ToArray(),
            route?.Available(session) == true ? route : null);
    }
}

public sealed record Presented(Machine Machine, Notice Notice, string Key)
{
    public string Tag => TagOf(Machine.Url, Notice.Tag);
    public string RouteKey => TagOf(Notice.From?.Url ?? Machine.Url, "route");
    public string? HistoryGroup => Notice.IsDirectRequest ? ApprovalGroup(Machine) : null;
    public static string ApprovalGroup(Machine machine) => TagOf(machine.Url, "approval-history");
    public static Machine? Source(Session? session, string? key) =>
        session?.Machines.FirstOrDefault(m => TagOf(m.Url, "route") == key);
    public static string TagOf(string origin, string tag) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(origin + "\n" + tag)))[..16];

    // The OS receives opaque, one-use arguments. Nothing in a title or body
    // controls routing or a decision. Replayed and withdrawn buttons do nothing.
    public bool Permits(string key, string action, bool unlocked) =>
        key == Key && (action == "open" || unlocked && (action switch
        {
            "approve" or "deny" => Notice.Actionable,
            "reply" => Notice.MayReply,
            _ => false
        }));
}

public sealed class PresentedNotices
{
    readonly Dictionary<string, Presented> byTag = new();
    // Only the delivering computer's own pending requests participate in
    // reconciliation. Ungrouped history can silence a repeat but cannot
    // authorize an action or expire when the relay sends its pending list.
    readonly Dictionary<string, HashSet<string>> approvals = new();
    readonly HashSet<string> ungrouped = new();
    public void RememberHistory(string? group, string tag)
    {
        if (string.IsNullOrEmpty(group)) ungrouped.Add(tag);
        else RememberApproval(group, tag);
    }
    public void RememberApproval(string group, string tag)
    {
        if (!approvals.TryGetValue(group, out var groupTags)) approvals[group] = groupTags = new();
        groupTags.Add(tag);
    }
    public string[] Reconcile(Machine machine, HashSet<string> pending)
    {
        if (!approvals.TryGetValue(Presented.ApprovalGroup(machine), out var known)) return [];
        var expired = known.Except(pending).ToArray();
        foreach (var tag in expired) { byTag.Remove(tag); known.Remove(tag); }
        return expired;
    }

    public bool KnownRequest(Machine machine, Notice notice)
    {
        if (!notice.IsRequest) return false;
        var tag = Presented.TagOf(machine.Url, notice.Tag);
        return ungrouped.Contains(tag) || (notice.IsDirectRequest &&
            approvals.TryGetValue(Presented.ApprovalGroup(machine), out var known) && known.Contains(tag));
    }
    public bool Showing(Machine machine, Notice notice) => notice.IsRequest &&
        byTag.TryGetValue(Presented.TagOf(machine.Url, notice.Tag), out var shown) && shown.Notice == notice;
    public Presented Add(Machine machine, Notice notice)
    {
        var item = new Presented(machine, notice, Guid.NewGuid().ToString("N"));
        byTag[item.Tag] = item;
        ungrouped.Remove(item.Tag);
        if (!notice.IsDirectRequest)
            approvals.GetValueOrDefault(Presented.ApprovalGroup(machine))?.Remove(item.Tag);
        if (notice.IsRequest) RememberHistory(item.HistoryGroup, item.Tag);
        return item;
    }
    public Presented? Take(string key, string action, bool unlocked)
    {
        var item = byTag.Values.FirstOrDefault(x => x.Permits(key, action, unlocked));
        return item != null && byTag.Remove(item.Tag) ? item : null;
    }
    public void Withdraw(string origin, string tag)
    {
        var key = Presented.TagOf(origin, tag);
        byTag.Remove(key);
        ungrouped.Remove(key);
        approvals.GetValueOrDefault(Presented.TagOf(origin, "approval-history"))?.Remove(key);
    }
    public IEnumerable<Presented> Reset()
    {
        var all = byTag.Values.ToArray();
        byTag.Clear();
        ungrouped.Clear();
        approvals.Clear();
        return all;
    }
}
