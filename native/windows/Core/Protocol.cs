using System.Text.Json;
using System.Text.Json.Serialization;

namespace Crosstalk;

/// An agent's picture as the page draws it: its mark's colour, the tile's behind it and the line's round it.
public sealed record Tile(string? Ink, string? Fill, string? Edge);
public sealed record Mark(string Name, string Label, string? Color, string? Path = null, string? Box = null, Tile? Tile = null);
public sealed record Icon(string Name, string? Path);
public sealed record Item(string Act, string Label, Icon? Icon = null, string? Key = null, string? Role = null,
    bool? On = null, bool? Off = null, int? Count = null, string? Hint = null, Item[]? Items = null, string? About = null);
public sealed record Search(string Act, string Label, string Value);
public sealed record Group(string Id, string Label, Item[] Items);
public sealed record Screen(string Id, string Title, string? Subtitle, Mark? Mark, string? State, string? TitleAct, bool Modal);
public sealed record Chrome(int Rev, Screen Screen, Item? Back, Item[] Leading, Item[] Trailing, Item[] More,
    Search? Search, Item[] Segments, Item[] Tabs, Group[] Commands);
public sealed record Swipe(Item[] Start, Item[] End);
public sealed record Row(string Id, string Title, string? Line, string? Time, Mark? Mark, Mark[]? Marks, string State,
    string? StateWords, bool Unread, int Count, bool Pinned, bool Selected, string Act, Item[] Menu, Swipe? Swipe, string? Room = null, string? Machine = null)
{
    // Idle rows use the timestamp as their subtitle, optionally followed by the machine. The others say it only aloud.
    bool InSubtitle(string? value) => value == Line || value != null && Line?.StartsWith(value + " · ", StringComparison.Ordinal) == true;
    internal string AccessibleName(string? agent) => string.Join(", ",
        new[] { Title, Line, agent, Unread ? (Count > 0 ? $"{Count} unread" : "New reply") : null, InSubtitle(StateWords) ? null : StateWords, InSubtitle(Time) ? null : Time }
            .Where(s => !string.IsNullOrWhiteSpace(s)).Distinct());
}
/// `Count`: the chats in it, folded or not.
public sealed record Section(string Id, string Title, bool Folded, string? Act, Row[] Rows, int? Count = null)
{
    internal int Size => Count is >= 0 ? Count.Value : Rows.Length;
    internal string Spoken => $"{Title}, {Size} {(Size == 1 ? "chat" : "chats")}";
}
public sealed record Outline(string Path, string Box);
public sealed record Chats(int Rev, Search? Search, Item[] New, Item[] Machines, Section[] Sections, string? Empty, Item[] Foot,
    Dictionary<string, Outline>? Outlines = null)
{
    public Mark? Resolve(Mark? mark) =>
        mark is { Path: null, Name: not null } && Outlines?.GetValueOrDefault(mark.Name) is { } outline
            ? mark with { Path = outline.Path, Box = outline.Box } : mark;
}
public sealed record Look(string Scheme, string? Mode, Dictionary<string, string>? Colors);
public sealed record Machine(string Key, string Name, string Url, string Token, bool Home)
{
    // An interpolated record would otherwise include the sign-in.
    public override string ToString() => "Paired machine";
}
public sealed record Session(Machine[] Machines, [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Ended = null)
{
    // The web app validates the whole frame before taking a one-use session.
    public string T => "session";

    internal Session ReplaceHome(Session fresh)
    {
        var replacement = fresh.Machines.Single(m => m.Home);
        // A peer already at the new address becomes home. There may be only one key per origin.
        return new(Machines.Where(m => m.Home || m.Url != replacement.Url)
            .Select(m => m.Home ? replacement : m).ToArray());
    }
}
public sealed record Choice(string Id, string Label, string? Role);
public sealed record Field(string? Label, string? Value, string? Placeholder);
public sealed record Alert(string Id, string Title, string Body, Choice[] Buttons, Field? Field);
public sealed record Anchor(double X, double Y, double W, double H);
public sealed record Menu(string Id, Anchor At, Item[] Items);
public sealed record Link(string T, string Url, string? Name, string? Machine = null);
public sealed record Ready(string Web);
public sealed record WindowKey(int Rev, string Act);
public sealed record ActionMessage(string Act, JsonElement Value, string? T = null);
public sealed record Reply(string Id, JsonElement Value, string? Error);
public sealed record Compose(string? Room, string Text, JsonElement Attachments, string? Machine = null, string? Id = null);
public sealed record Composed(string Id, [property: JsonRequired] bool Ok);
public sealed record SettingsMessage(Item[] Items);
public enum NotePermission { Unavailable, Disabled, Policy, Allowed }
public sealed record DeviceState(bool Active, double Width, Dictionary<string, double> Insets);
public sealed record Badge(int Count);
public sealed record Haptic(string Kind);
public sealed record Seen(string Tag, string? Machine = null);
public sealed record ConnectionState(string Machine, string Name, string State, [property: JsonRequired] bool Active, string? Room = null);

/// <summary>Only additive changes to protocol 1. Unknown messages never change native state.</summary>
public static class Bridge
{
    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Skip,
        PropertyNameCaseInsensitive = false,
        AllowDuplicateProperties = false,
        MaxDepth = 32
    };

    public static object? Decode(string? json)
    {
        if (string.IsNullOrEmpty(json) || json.Length > 8 * 1024 * 1024) return null;
        try
        {
            using var doc = JsonDocument.Parse(json, new() { MaxDepth = Json.MaxDepth, AllowDuplicateProperties = false });
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("t", out var t) ||
                t.ValueKind != JsonValueKind.String) return null;
            T? Read<T>() => root.Deserialize<T>(Json);
            return t.GetString() switch
            {
                "windows.key" => Read<WindowKey>() is { Act.Length: > 0 } key ? key : null,
                "ready" => Read<Ready>() is { Web: not null } r ? r : null,
                "list" => Valid(Read<Chats>()),
                "chrome" => Valid(Read<Chrome>()),
                "look" => Read<Look>() is { Scheme: "light" or "dark" } l ? l : null,
                "menu" => Read<Menu>() is { At: not null, Id.Length: > 0 } m && Valid(m.Items) ? m : null,
                "alert" => Read<Alert>() is { Id.Length: > 0, Title: not null, Buttons.Length: > 0 and <= 16 } a
                    && a.Buttons.All(b => b is { Id.Length: > 0, Label: not null }) ? a : null,
                "session" => Read<Session>() is { Machines: not null } s &&
                    (!root.TryGetProperty("ended", out _) || s.Machines.Length == 0 && !string.IsNullOrWhiteSpace(s.Ended)) ? s : null,
                "share" or "save" or "preview" or "window" or "go" or "open" =>
                    Read<Link>() is { Url.Length: > 0 } u ? u : null,
                "haptic" => Read<Haptic>(),
                "badge" => Read<Badge>(),
                "seen" => Read<Seen>(),
                "connection" => Read<ConnectionState>() is {Machine:not null, Name:not null, State:"connecting" or "closed" or "open"} c
                    && (!root.TryGetProperty("room", out _) || Destination.Id(c.Room)) ? c : null,
                "composed" => Read<Composed>() is { Id.Length: > 0 and <= 256 } receipt && !string.IsNullOrWhiteSpace(receipt.Id) ? receipt : null,
                "settings" => root.TryGetProperty("items", out var rows) && rows.ValueKind == JsonValueKind.Array
                    && rows.GetArrayLength() <= 100 && rows.EnumerateArray().All(row => ValidRow(row, 0)) ? Read<SettingsMessage>() : null,
                "setting" => ValidSetting(Read<ActionMessage>()),
                "act" => Read<ActionMessage>(),
                "reply" => Read<Reply>(),
                "compose" => Read<Compose>(),
                "state" => Read<DeviceState>(),
                _ => null
            };
        }
        catch (JsonException) { return null; }
    }

    // Settings is a host-to-page description. Decoding a row does not grant
    // permission to invoke it. Only the advertised actions below can run.
    static bool ValidRow(JsonElement row, int depth)
    {
        static bool Text(JsonElement o, string key, bool required = false) =>
            o.TryGetProperty(key, out var v) ? v.ValueKind == JsonValueKind.String : !required;
        bool Flag(string key) => !row.TryGetProperty(key, out var v) || v.ValueKind is JsonValueKind.True or JsonValueKind.False;
        return depth < 10 && row.ValueKind == JsonValueKind.Object && Text(row, "act", true) && Text(row, "label", true)
            && Text(row, "hint") && Text(row, "key") && Flag("on") && Flag("off")
            && (!row.TryGetProperty("about", out var about) || about.ValueKind == JsonValueKind.String && about.ValueEquals("notifications"))
            && (!row.TryGetProperty("count", out var n) || n.ValueKind == JsonValueKind.Number && n.TryGetInt32(out var count) && count >= 0)
            && (!row.TryGetProperty("icon", out var icon) || icon.ValueKind == JsonValueKind.Object && Text(icon, "name", true) && Text(icon, "path"))
            && (!row.TryGetProperty("items", out var items) || items.ValueKind == JsonValueKind.Array
                && items.EnumerateArray().All(item => ValidRow(item, depth + 1)));
    }

    static ActionMessage? ValidSetting(ActionMessage? setting) => setting switch
    {
        { T: "setting", Act: "native.update" or "native.update.found", Value.ValueKind: JsonValueKind.String } update
            when WindowsUpdate.ValidTag(update.Value.GetString()) => update,
        { T: "setting", Act: "native.update.auto", Value.ValueKind: JsonValueKind.True or JsonValueKind.False } => setting,
        { T: "setting", Act: "native.update.now", Value.ValueKind: JsonValueKind.Undefined or JsonValueKind.True } => setting,
        { T: "setting", Act: "windows.notifications", Value.ValueKind: JsonValueKind.True or JsonValueKind.False } => setting,
        { T: "setting", Act: "preferences" or "new.window" or "paste.draft",
            Value.ValueKind: JsonValueKind.Undefined or JsonValueKind.True or JsonValueKind.False } => setting,
        _ => null
    };

    static bool Valid(Item[]? items) => items is not null && items.All(x => x is { Act: not null, Label: not null }
        && (x.Items is null || Valid(x.Items)));

    static Chrome? Valid(Chrome? c) => c is { Screen.Title: not null, Screen.Id: not null, Commands: not null }
        && Valid(c.Leading) && Valid(c.Trailing) && Valid(c.More) && Valid(c.Tabs) && Valid(c.Segments)
        && c.Commands.All(g => g is { Label: not null } && Valid(g.Items)) ? c : null;

    static Chats? Valid(Chats? c) => c is { Sections: not null } && Valid(c.New) && Valid(c.Machines) && Valid(c.Foot)
        && c.Sections.All(s => s is { Id.Length: > 0, Rows: not null, Title: not null }
            && s.Rows.All(r => r is { Id.Length: > 0, Title: not null, Act.Length: > 0 } && Valid(r.Menu))) ? c : null;

    internal static string NoteHint(NotePermission permission) => permission switch
    {
        NotePermission.Allowed => "Keep Crosstalk running in the system tray to receive alerts.",
        NotePermission.Disabled => "Turned off in Windows settings. Open Settings → System → Notifications and allow Crosstalk.",
        NotePermission.Policy => "Notifications are blocked by your organization's Windows policy.",
        _ => "Not available in this Windows session."
    };

    internal static object[] DeviceSettings(bool notifications, bool enabled, NotePermission? permission = null) =>
    [
        new { act = "preferences", label = "Windows preferences", hint = "Startup, keyboard shortcut and File Explorer" },
        new { act = "new.window", label = "Open another window" },
        new { act = "paste.draft", label = "Paste into a chat" },
        new { act = "windows.notifications", label = "Show notifications", about = "notifications", on = enabled,
            hint = NoteHint(permission ?? (notifications ? NotePermission.Allowed : NotePermission.Unavailable)) }
    ];

    // Never interpolate a value directly into executable script. Pairing only grants the hub's app document access.
    public static string Bootstrap(Uri hub, Session session, object look, string version, bool notifications = false, string legacy = "", string build = "1", bool? notesEnabled = null, NotePermission? permission = null)
    {
        var info = new {
            protocol = 1, platform = "windows",
            app = new { version, build, settings = DeviceSettings(notifications, notesEnabled ?? notifications, permission) },
            previews = Transfer.PreviewExtensions,
            device = new { name = Hubs.DeviceName, os = "Windows" },
            draws = new[] { "list", "bar", "tabs", "menubar", "menus", "alerts" },
            can = new[] { "share", "save", "preview", "windows", "badge", "listOutlines" }
                .Concat(notifications ? new[] { "notes" } : Array.Empty<string>())
                .Concat(WindowsUpdate.Platform is { } platform ? new[] { "update.self", "update." + platform } : Array.Empty<string>()), look
        };
        return $$"""
            (() => {
              if (window !== window.top || location.origin !== {{JsonSerializer.Serialize(Hubs.Origin(hub))}}
                  || location.pathname !== "/" || location.search) return;
              const host = window.chrome.webview;
              const freeze = x => {
                if (x && typeof x === 'object') Object.values(x).forEach(freeze);
                return Object.freeze(x);
              };
              const info = {{JsonSerializer.Serialize(info, Json)}};
              info.post = json => { if (typeof json === "string") host.postMessage(json); };
              Object.defineProperty(window, "crosstalkNative", {value: freeze(info)});
              Object.defineProperty(window, "crosstalkNativeSession",
                {configurable: true, value: {{JsonSerializer.Serialize(session, Json)}}});
              {{legacy}}
              // Edge owns the keyboard inside a WinUI WebView2. Consume only
              // this window's currently displayed accelerators. Never intercept
              // an IME, a terminal, or a key generated by page script.
              let shortcuts = [];
              window.addEventListener?.("keydown", e => {
                if (!e.isTrusted || e.isComposing || e.metaKey || e.defaultPrevented ||
                    e.target?.closest?.(".xterm,.terminal,[aria-modal=true]") || e.getModifierState?.("AltGraph")) return;
                const item = shortcuts.find(s => s.key === e.keyCode && s.control === e.ctrlKey &&
                  s.alt === e.altKey && s.shift === e.shiftKey);
                if (!item) return;
                e.preventDefault();
                e.stopImmediatePropagation();
                if (!e.repeat) host.postMessage(JSON.stringify({ t: "windows.key", rev: item.rev, act: item.act }));
              }, true);
              host.addEventListener("message", event => {
                if (typeof event.data !== "string") return;
                if (event.data.startsWith('{"t":"windows.keys",')) {
                  shortcuts = JSON.parse(event.data).items;
                  return;
                }
                window.crosstalkNativeReceive?.(event.data);
              });
            })();
            """;
    }
}
