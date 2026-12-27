using Crosstalk;
using System.Text.Json;

static class ReviewContract
{
    public static void Run(Action<bool, string> check)
    {
        check(Bridge.Decode("""
            {"t":"settings","items":[{"act":"launch","label":"Start when I sign in","on":false},
            {"act":"alerts","label":"Notification settings","hint":"Sounds and the lock screen","about":"notifications"}]}
            """) is SettingsMessage { Items: [{ On: false }, { About: "notifications", On: null }] },
            "Settings keep an off switch value and a notifications button");
        check(Bridge.Decode("""{"t":"settings","items":[]}""") is SettingsMessage { Items.Length: 0 },
            "An empty replacement clears device settings");
        check(Bridge.Decode("""{"t":"composed","id":"draft-1","ok":true}""") is Composed { Id: "draft-1", Ok: true } &&
            Bridge.Decode("""{"t":"composed","id":"draft-2","ok":false}""") is Composed { Ok: false },
            "Distinguish a stored draft from a negative receipt");
        check(Bridge.Decode("""{"t":"connection","machine":"","name":"Studio","state":"closed","active":true,"room":"garden"}""")
            is ConnectionState { Active: true, Room: "garden" } &&
            Bridge.Decode("""{"t":"connection","machine":"","name":"Studio","state":"open","active":false}""")
            is ConnectionState { Active: false, Room: null }, "Connection room is optional on older pages");
        var settings = System.Text.Json.JsonSerializer.Serialize(new { t = "settings", items = Bridge.DeviceSettings(false, true) }, Bridge.Json);
        check(Bridge.Decode(settings) is SettingsMessage configured &&
            configured.Items.Single(row => row.About == "notifications") is { Act: "windows.notifications", On: true } &&
            Bridge.Decode("""{"t":"setting","act":"windows.notifications","value":false}""") is ActionMessage,
            "Notification preferences use a grouped switch whose saved value survives a refused permission");
        check(Bridge.NoteHint(NotePermission.Disabled).StartsWith("Turned off in Windows settings") &&
            Bridge.NoteHint(NotePermission.Unavailable) == "Not available in this Windows session." &&
            Bridge.NoteHint(NotePermission.Policy).Contains("policy") && !Bridge.NoteHint(NotePermission.Allowed).Contains("off"),
            "Explain available, denied, policy-blocked and unavailable Windows notifications separately");
        var source = new Machine("", "Studio", "https://studio.invalid", "demo", true);
        var session = new Session([source]);
        var peer = new Machine("https://peer.invalid", "Peer", "https://peer.invalid", "demo", false);
        var pending = NoticeEvent.Parse("""
            {"t":"note","note":{"tag":"a1","title":"Garden","body":"Review","room":"garden","url":"./#/room/garden/home"}}
            """u8)?.Note ?? throw new InvalidDataException();
        check(pending.HomeRoute && Destination.Notification(peer, pending.Room, pending.HomeRoute)
            == new Destination(peer.Key, "#/room/garden/home"), "A peer's home route carries the exact paired key");
        check(!(pending with { Url = "./#/room/other/home" }).HomeRoute &&
            !(pending with { From = new SourceComputer(peer.Url, peer.Name) }).HomeRoute &&
            Destination.Notification(peer, "../garden", true) == null && Destination.Notification(source, "garden", false)
            == new Destination("", "#/room/garden"), "Relays, old notices and arbitrary URLs cannot redirect a room");
        var disk = new FakeSecrets();
        var copies = new ReplyStore(disk);
        var first = copies.Keep(source, "garden", "Add a water reminder");
        var second = copies.Keep(source, "garden", "Check the shade");
        var attempts = new DraftReceipts();
        string Offer(SavedReply copy, Session target) => JsonSerializer.Serialize(attempts.Begin(copy, target), Bridge.Json);
        var firstOffer = Offer(first, session);
        check(firstOffer == Offer(first, session) && first.Id != second.Id &&
            !attempts.Complete(new(second.Id, true), copies, session) &&
            !new DraftReceipts().Complete(new(first.Id, true), copies, session) && copies.Read().Length == 2,
            "Retries preserve their id and payload. Unoffered and other-window receipts cannot release a backup");
        check(!attempts.Complete(new(first.Id, false), copies, session) &&
            !attempts.Complete(new(first.Id, true), copies, session) && copies.Read().Length == 2,
            "Negative receipts retain the original and expire the attempt");
        attempts.Begin(first, session);
        attempts.Clear();
        check(!attempts.Complete(new(first.Id, true), copies, session) && copies.Read().Length == 2 &&
            firstOffer == Offer(new ReplyStore(disk).Read().First(), session),
            "A reload retires the old document but leaves the same draft available for retry");
        check(!attempts.Complete(new(first.Id, true), copies,
            new Session([source with { Token = "other" }])) && copies.Read().Length == 2,
            "A different pairing cannot acknowledge the original chat's draft");
        attempts.Begin(first, session);
        check(attempts.Complete(new(first.Id, true), copies, session) && copies.Read().Single() == second &&
            !attempts.Complete(new(first.Id, true), copies, session), "Only the confirmed copy is deleted, exactly once");
        var linked = new Session([source, peer]);
        const string upload = "/api/rooms/garden/uploads/note%201.txt";
        var share = copies.Keep(peer, "garden", "Read this", [new("note 1.txt", upload)]);
        var sent = Offer(share, linked);
        attempts.Clear();
        var reopened = new ReplyStore(disk);
        var restored = reopened.Read().Single(r => r.Id == share.Id);
        using var frame = JsonDocument.Parse(sent);
        var root = frame.RootElement;
        check(root.GetProperty("id").GetString() == share.Id && root.GetProperty("machine").GetString() == peer.Key &&
            root.GetProperty("room").GetString() == "garden" && root.GetProperty("text").GetString() == "Read this" &&
            root.GetProperty("attachments")[0].GetProperty("name").GetString() == "note 1.txt" &&
            root.GetProperty("attachments")[0].GetProperty("url").GetString() == upload &&
            restored.Resolve(session) == null && restored.Resolve(new Session([peer with { Key = "", Home = true }])) == null &&
            Offer(restored, linked) == sent && attempts.Complete(new(share.Id, true), reopened, linked) &&
            !copies.Contains(share.Id), "Upload retries reuse the same room, pairing, id and file reference across a restart");
        var paste = copies.Keep(peer, null, "Choose the chat later", []);
        check(paste.Resolve(linked) == peer && paste.Resolve(session) == null &&
            (paste with { Files = null }).Resolve(linked) == null, "Only a text paste can target a machine's next chat");
        attempts.Begin(paste, linked);
        reopened.Delete(paste.Id);
        check(!attempts.Complete(new(paste.Id, true), copies, linked) && copies.Read().Single() == second,
            "A late receipt after explicit removal cannot consume another draft");
        foreach (var bad in new[]
        {
            """{"t":"settings"}""", """{"t":"settings","items":[null]}""",
            """{"t":"settings","items":[{"act":"x","label":"Y","on":null}]}""",
            """{"t":"settings","items":[{"act":"x","label":"Y","about":"bogus"}]}""",
            """{"t":"settings","items":[{"act":"x","label":"Y","items":[{}]}]}""",
            """{"t":"settings","items":[{"act":"x","label":"Y","count":"2"}]}""",
            """{"t":"setting","act":"paste.draft","value":"text"}""",
            """{"t":"setting","act":"windows.notifications"}""", """{"t":"setting","act":"windows.notifications","value":"false"}""",
            """{"t":"composed","ok":true}""", """{"t":"composed","id":"x"}""",
            """{"t":"composed","id":"","ok":true}""", """{"t":"composed","id":"x","ok":"true"}""",
            """{"t":"connection","machine":"","name":"Studio","state":"open"}""",
            """{"t":"connection","machine":"","name":"Studio","state":"open","active":true,"room":"../garden"}"""
        }) check(Bridge.Decode(bad) == null, "Reject invalid settings, receipts and connection destinations");
    }
}
