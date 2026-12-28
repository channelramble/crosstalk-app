using System.Net;
using System.Text.Json;
using Crosstalk;

int checks = 0;
void Check(bool ok, string message)
{
    if (!ok) throw new InvalidOperationException(message);
    checks++;
}

ReviewPrivacy.Run(Check);
ReviewAxe.Run(Check);
ReviewDrop.Run(Check);
ReviewRelay.Run(Check);
ReviewHandshake.Run(Check);
ReviewContract.Run(Check);
var examples = Directory.GetFiles(Path.Combine(AppContext.BaseDirectory, "fixtures"), "*.json");
Check(examples.Length >= 24, "Missing common protocol examples");
foreach (var file in examples)
{
    var name = Path.GetFileNameWithoutExtension(file);
    if (name == "seal") continue; // For the watch: it isn't a message.
    var decoded = Bridge.Decode(File.ReadAllText(file));
    Check(name == "future" ? decoded is null : decoded is not null, name);
    if (name == "future-chrome")
        Check(decoded is Chrome { Trailing: [{ Label: "New feature" }] }, "Unknown icons and properties");
    if (name == "list")
        Check(decoded is Chats { Sections.Length: > 1 } c && c.Sections[0].Rows[0].Selected, "List order and selection");
}
foreach (var bad in new[] { "null", "[]", "{", "{}", """{"t":"list","sections":[null]}""", """{"t":"chrome","screen":null}""" })
    Check(Bridge.Decode(bad) is null, "Invalid envelope");
var shape = JsonSerializer.Deserialize<Mark>("""{"name":"agent","label":"Agent","path":"M1 2L3 4Z","box":"8 8 48 48"}""", Bridge.Json)!;
Check(Artwork.Svg(shape.Path, shape.Box, 0x123456, false) is { } svg && svg.Contains("8 8 48 48")
    && svg.Contains("fill='#123456'") && svg.Contains("M1 2L3 4Z"), "Agent marks preserve their view box");
Check(Artwork.Svg("M2 3L4 5M6 5A2 2 0 0 1 6 8", null, 0, true)?.Contains("stroke-width") == true, "Outlined icon path");
Check(Artwork.Svg("M1 2' href='file:unsafe", null, 0, false) == null &&
    Artwork.Svg("M1 2", "0 0 NaN 4", 0, false) == null && Artwork.Svg("M1 2", "0 0 10 0", 0, true) == null,
    "Only path data and safe numeric boxes");
Check(Shortcut.Parse("mod+shift+n") == new Shortcut(78, true, true, false), "New window shortcut");
Check(Shortcut.Parse("mod++") == Shortcut.Parse("mod+=") && Shortcut.Parse("mod+,")?.Key == 188, "Windows punctuation");
Check(Shortcut.Parse("alt+ArrowDown")?.Key == 40 && Shortcut.Parse("f5")?.Key == 116, "Navigation shortcuts");
Check(Shortcut.Parse("unknown+mod+b") == null && Shortcut.Parse("k") == null, "Never capture ordinary typing");
var hub = new Uri("https://hub.invalid");
Check(Hubs.OnApplication(hub, "https://HUB.invalid:443/#/room/garden"), "Exact origin");
foreach (var bad in new[] { "http://hub.invalid", "https://hub.invalid.example", "https://hub.invalid:4430",
    "https://hub.invalid@other.invalid", "https://other@hub.invalid", "https://hub.invalid/api/rooms/upload",
    "https://hub.invalid/?download=file", "javascript:alert(1)" })
    Check(!Hubs.OnApplication(hub, bad), "Wrong application");
foreach (var good in new[] { "https://hub.invalid", "http://localhost:8451", "http://[::1]", "http://10.0.2.2",
    "http://100.64.0.1", "http://192.168.0.1", "http://172.31.0.1", "http://desk.local" })
    Check(Hubs.Allowed(new Uri(good)), "Trusted transport");
foreach (var bad in new[] { "http://hub.invalid", "http://100.128.0.1", "http://172.32.0.1", "http://[2001:db8::1]", "file:///a" })
    Check(!Hubs.Allowed(new Uri(bad)), "Unsafe transport");
foreach (var bad in new[] { "javascript:foo", "cmd:anything", "ms-settings:system", "data:text/plain,hi", "file:///a" })
    Check(!Hubs.External(bad, out _), "Unsafe link");
Check(Hubs.External("mailto:test@example.org", out _), "Mail link");
Check(Hubs.Pairing("https://hub.invalid/#pair=abcd-efgh", "") == (hub, "ABCD-EFGH"), "Pair by link");
Check(Hubs.Pairing("https://hub.invalid/?pair=AAAABBBB", "") is null, "No credentials in query strings");
Check(Hubs.Pairing("https://hub.invalid", "123") is null, "Short code");

Check(Hubs.Pairing("https://hub.invalid/#/settings/devices", "abcd-efgh") == (hub, "ABCD-EFGH") &&
    Hubs.Pairing("https://hub.invalid/#unexpected", "abcd-efgh") == null, "Allow copied app routes and use the separate code field");
Check(Hubs.PairMessage(429, """{"error":"Wait here."}""") == "Wait here." &&
    Hubs.PairMessage(421, "Unknown computer.\n") == "Unknown computer." &&
    Hubs.PairMessage(502, "<html>Proxy error</html>") == "Crosstalk isn't running on this computer." &&
    Hubs.PairMessage(503, "") == Hubs.PairMessage(502, ""), "Use hub errors and recognize a missing proxy backend");
var session = await Hubs.PairAsync(hub, "ABCD-EFGH", new HttpClient(new PairServer()));
Check(session.Machines[0].Name == Environment.MachineName, "Use this PC's name for pairing");
Check(Hubs.Pairing("192.168.1.5:7420", "abcd-efgh")?.Hub.Scheme == "http" &&
    Hubs.Pairing("server.example.org", "abcd-efgh")?.Hub.Scheme == "https" &&
    Hubs.Pairing("https://desk.local", "abcd-efgh")?.Hub.Scheme == "https", "Local implicit HTTP only for permitted transports");
Check(Hubs.Pairing("desk.local/#pair=", "abcd-efgh") == null, "Do not reuse an earlier code for an incomplete link");
var memory = new FakeSecrets();
var vault = new SessionStore(memory);
Check(vault.Save(hub, session) && vault.Restore()?.Machines[0].Token == "demo-token", "Restore session");
Check(!vault.Save(new("https://other.invalid"), session), "Reject changed home");
var home = session.Machines[0];
Check(!vault.Save(hub, new Session([home with { Key = "wrong" }])), "Reject a home with a second identity");
Check(!vault.Save(hub, new Session([home, home with { Key = home.Url, Home = false }])), "Reject duplicate origins");
Check(!vault.Save(hub, new Session([home, new("wrong", "Other", "https://other.invalid", "demo", false)])), "Reject mismatched peer key");
Check(!vault.Save(hub, new Session([home with { Url = home.Url + "/" }])), "Reject noncanonical origins");
Check(memory.Read() is not null, "Previous session retained");
var peer = new Machine("https://other.invalid", "Other", "https://other.invalid", "demo", false);
Check(vault.Save(hub, new Session([peer, home])) && vault.Restore()?.Machines[0] == peer, "Restore peers before home");
var ended = (Session)Bridge.Decode(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "fixtures", "signed-out-by-home.json")))!;
Check(ended.Ended == "This device was signed out of Workspace because it sent no message for 30 days. Pair it again with a new code." &&
    !vault.Save(hub, ended) && vault.Restore()!.Machines.SequenceEqual(new[] { peer, home }), "Expiry preserves the whole saved session");
Check(Bridge.Decode("""{"t":"session","machines":[],"ended":null}""") == null &&
    Bridge.Decode("""{"t":"session","machines":[],"ended":""}""") == null, "A malformed expiry cannot become a sign-out");
var changed = home with { Url = "https://new.invalid", Token = "replacement" };
var repaired = vault.Restore()!.ReplaceHome(new([changed]));
Check(SessionStore.Home(repaired) == new Uri(changed.Url) && repaired.Machines.SequenceEqual(new[] { peer, changed }),
    "Repair replaces only the home sign-in");
Check(repaired.ReplaceHome(new([changed with { Url = peer.Url }])).Machines is [{ Home: true }],
    "Re-pairing at a known address never creates duplicate keys");
Check(!session.Machines[0].ToString().Contains("demo-token"), "Redact secret");
var script = Bridge.Bootstrap(hub, session, new { scheme = "light" }, "1");
var frame = JsonSerializer.Serialize(session, Bridge.Json);
Check(script.Contains(frame) && Bridge.Decode(frame) is Session, "Inject a complete protocol session");
Check(script.Contains("location.search"), "Reject query documents at document creation");
Check(script.Contains("window !== window.top") && script.Contains("location.origin !==") &&
    !script.Contains("localStorage") && !script.Contains("sessionStorage"), "Isolated bootstrap");
Check(vault.Save(hub, new Session([])) && vault.Restore() is null, "Forget sign-in");
foreach (var damaged in new[] { "null", """{"machines":[]}""", """{"machines":[{"key":""}]}""" })
{
    memory.Write(damaged);
    try
    {
        vault.Restore();
        throw new InvalidOperationException("A damaged profile cannot be treated as a first launch.");
    }
    catch (InvalidDataException) { Check(memory.Read() == damaged, "Keep the unreadable profile for recovery"); }
}
vault.Clear();
Check(vault.Restore() is null, "Explicit reset can remove an unreadable profile");
try { throw new InvalidDataException("private-code", new ArgumentException("private-token")); }
catch (Exception error)
{
    var note = CrashNote.Describe(CrashNote.Stage.Controller, error);
    Check(note.Contains("Controller") && note.Contains("InvalidDataException") && note.Contains("ArgumentException") &&
        note.Contains("Main") && !note.Contains("private-") && !note.Contains("Program.cs") &&
        !note.Contains(Environment.CurrentDirectory), "Keep only diagnostic types and method names");
}
var two = new Session([peer,home]);
var pendingDisk = new FakeSecrets();
var recovered = new ReplyStore(pendingDisk).Keep(peer, "garden", "Water the basil");
var reopenedReplies = new ReplyStore(pendingDisk);
Check(reopenedReplies.Read().Single().Resolve(two) == peer && !pendingDisk.Read()!.Contains(peer.Url) &&
    !pendingDisk.Read()!.Contains(peer.Token) && !recovered.ToString().Contains("basil"),
    "A failed reply survives a relaunch without saving the sign-in or logging text");
Check(recovered.Resolve(new Session([peer with { Token = "other" }, home])) == null,
    "Do not reinsert a reply on a different pairing");
var noTarget = reopenedReplies.Keep(null, null, "Copy this");
Check(noTarget.Resolve(two) == null, "A removed pairing leaves a copyable reply only");
reopenedReplies.Queue(recovered);
Check(reopenedReplies.Waiting.Single() == recovered && new ReplyStore(pendingDisk).Waiting.Length == 0,
    "A pending draft survives offline, but is not blindly sent after a restart");
reopenedReplies.Delete(recovered.Id);
Check(reopenedReplies.Waiting.Length == 0, "Deleting an unsent copy retires its queued insertion before reconnect");
Check(reopenedReplies.Read().Single() == noTarget, "Keep other failed replies");
reopenedReplies.Clear();
Check(pendingDisk.Read() == null, "Sign-out removes all failed replies");
const string getFile = "/api/rooms/garden/uploads/planting%20guide.pdf";
var job = Transfer.Resolve(two,new("save",peer.Url + getFile,"garden.pdf"));
Check(job?.Machine == peer && job.CanPreview, "Only the paired source of the file supplies credentials");
Check(Transfer.Resolve(two,new("save",home.Url+"/api/chats/garden/export.md","garden.md"))?.Machine == home,"Markdown export");
Check(Transfer.Resolve(two,new("preview",peer.Url+"/api/rooms/garden/files?path=docs%2Fplant.txt","CON.txt"))?.Name == "_CON.txt","Reserve DOS device names");
Check(!Transfer.Resolve(two,new("preview",peer.Url + getFile,"launch.exe"))!.CanPreview,"Do not preview executables");
Check(Transfer.SafeName("run.command") == "run.command.download" && Transfer.SafeName("site.LNK") == "site.LNK.download", "Launcher names are inert");
foreach (var kind in new[] { "hta","js","wsf","jar","msix","reg","iso","chm","sh" })
    Check(Transfer.SafeName("run." + kind) == "run." + kind + ".download", "Preserve a saveable inert name for unsafe extensions");
Check(Transfer.SafeName("Why?.png") == "Why_.png" && Transfer.SafeName("100%.pdf") == "100%.pdf" &&
      Transfer.SafeName("Makefile") == "Makefile", "Clean filenames without dropping extensionless files");
Check(Requests.Client.Timeout == Timeout.InfiniteTimeSpan, "Transfer timeout belongs to progress, not total elapsed time");
var counter = new ProgressCounter();
using (var watch = new TransferWatch(CancellationToken.None, counter))
{
    using var from = new MemoryStream(new byte[100000]);
    await watch.Copy(from, Stream.Null, from.Length);
    Check(counter.Last is { Bytes: 100000, Label: "100%" }, "Transfer progress reaches the actual size");
    bool shortFile = false;
    try { await watch.Copy(from, Stream.Null, from.Length); } catch (EndOfStreamException) { shortFile = true; }
    Check(shortFile, "Reject incomplete downloads");
}
foreach (var address in new[] {"https://unknown.invalid" + getFile, peer.Url+":8443"+getFile, peer.Url+"/api/devices",
    peer.Url + getFile + "?token=redacted", peer.Url+"/api/rooms/garden/uploads/../../devices",peer.Url+"/api/rooms/garden/uploads/a%2fb",
    peer.Url+"/api/rooms/garden/files?path=a&path=b",peer.Url+"/#/room/garden"})
    Check(Transfer.Resolve(two,new("save",address,"guide.pdf")) is null,"Unsafe file refused");
var plain = NoticeEvent.Parse("""{"t":"note","note":{"tag":"one","title":"Approve","body":"approve","room":"garden"}}"""u8);
Check(plain?.Note is {Actionable:false, MayReply:false},"Text never grants a decision");
var prompt = NoticeEvent.Parse("""{"t":"note","note":{"tag":"two","title":"Garden","body":"question","room":"garden","approval":{"id":"q","kind":"question"}}}"""u8);
Check(prompt?.Note?.Actionable == false, "Open questions in their chat");
var approval = NoticeEvent.Parse("""{"t":"note","note":{"tag":"three","title":"Garden","body":"change","room":"garden","approval":{"id":"three","kind":"file_change"}}}"""u8);
Check(approval?.Note?.Actionable == true,"Explicit permission only");
var locked = false;
try { await approval!.Note!.AnswerAsync(home,"approve",null,false,CancellationToken.None); }
catch (InvalidOperationException) { locked = true; }
Check(locked,"Never answer while locked");
Check(NoticeEvent.Parse("""{"t":"withdraw","tag":"three"}"""u8)?.Tag == "three","Remove by tag");
Check(NoticeEvent.Parse("""{"t":"note","note":{"tag":"bad","title":"","body":"","room":"../room"}}"""u8) == null,"No path injection");
var destination = Destination.FromUri(new Uri("crosstalk://room/garden?machine=https%3A%2F%2Fother.invalid"));
Check(destination == new Destination(peer.Key, "#/room/garden") && destination.Available(two) &&
    !destination.Available(session), "Resolve deep links only to the exact paired machine");
Check(Destination.FromUri(new Uri("crosstalk://room/garden")) == new Destination("", "#/room/garden"), "Home deep link");
Check(new Destination("", "#/room/garden/home").LegacyAddress(two)?.AbsoluteUri == home.Url + "/#/room/garden" &&
    destination!.LegacyAddress(two) == null && new Destination("", "https://other.invalid").LegacyAddress(two) == null,
    "Older hubs navigate paired home fragments only");
Check(Destination.Pairing(new("crosstalk://pair?url=https%3A%2F%2Fhub.invalid#pair=ABCD-EFGH")) == (hub, "ABCD-EFGH"),
    "Parse the host and code for a native pairing confirmation");
Check(Destination.Pairing(new("crosstalk://pair?url=http%3A%2F%2Fhub.invalid#pair=ABCD-EFGH")) == null,
    "External plain HTTP pairing forbidden");
foreach (var invalid in new[] { "https://room/garden", "crosstalk://room/fruit%2Flime", "crosstalk://room/garden?unknown=1",
    "crosstalk://evil@room/garden", "crosstalk://room/garden?machine=https%3A%2F%2Fother.invalid&machine=" })
    Check(Destination.FromUri(new Uri(invalid)) == null, "Unsafe route");
Check(Destination.ChatLink(two, peer.Url + "/#/room/garden") != null &&
    Destination.ChatLink(two, peer.Url + "/secret#/room/garden") == null &&
    Destination.ChatLink(two, home.Url + "/?token=bad#/room/garden") == null, "Only canonical bare chat links can be shared");
var notices = new PresentedNotices();
var old = notices.Add(home, approval!.Note!);
Check(notices.Showing(home, old.Notice) && !notices.Showing(peer, old.Notice), "A replay is acknowledged without a second toast");
Check(Presented.Source(two, old.RouteKey) == home && Presented.Source(new Session([peer]), old.RouteKey) == null, "Cold toast identifies exact source");
foreach (string cut in new[] { new string('x', 5000), "one\ntwo\nthree\nfour", "command…", "command...", "command…  ", "command\u2028ls", "command\u2029ls", "command\u202e" })
    Check(!(old.Notice with { Body = cut }).Actionable, "Decide only on complete visible text");
Check(!(old.Notice with { Body = new string('x', 50) }).Fits(2), "Reduce the action budget at large system text");
Check(Notice.Shorten(new string('x', 10000), 500).Length == 501, "Bound large toast payloads");
var forwarded = old.Notice with { From = new(peer.Url, "Studio") };
Check(!forwarded.Actionable && !(forwarded with { Approval = null, Reply = true }).MayReply &&
    Presented.Source(two, (old with { Notice = forwarded }).RouteKey) == peer, "Forwarded notes carry an open-only destination");
Check(!(old.Notice with { Tag = "wrong" }).Actionable, "A button's id must match the withdrawable approval");
Check(NoticeEvent.Parse("""{"t":"ready"}"""u8)?.T == "ready" && NoticeEvent.Parse("""{"t":"pong"}"""u8)?.T == "pong",
    "Pending replay has explicit start and end markers");
var connection = new NoteConnection();
Check(!connection.Receiving && !connection.CanAct, "Configured peers without a socket cannot suppress relayed alerts");
connection.BeginReplay();
Check(connection.Receiving && !connection.CanAct, "Do not act on stale buttons before the pending set arrives");
connection.Reconciled();
Check(connection.CanAct, "Only a current completed replay permits live actions");
connection.Disconnected();
connection.Reconciled();
Check(!connection.Receiving && !connection.CanAct, "A disconnected source neither suppresses forwarding nor retains authorization");
var reconnect = new PresentedNotices();
var stale = reconnect.Add(home, old.Notice);
var otherMachine = reconnect.Add(peer, old.Notice);
var regular = reconnect.Add(home, plain!.Note!);
var restoredTag = Presented.TagOf(home.Url, "restored");
reconnect.RememberApproval(Presented.ApprovalGroup(home), restoredTag);
Check(reconnect.Reconcile(home, [stale.Tag]).SequenceEqual([restoredTag]) && reconnect.Showing(home, stale.Notice),
    "Expire an answered approval from previous Windows history while retaining the live one");
Check(reconnect.Reconcile(home, []).SequenceEqual([stale.Tag]) && reconnect.Take(stale.Key, "approve", true) == null &&
    reconnect.Take(otherMachine.Key, "open", true) == otherMachine && reconnect.Take(regular.Key, "open", true) == regular,
    "Missing approval expires its authorization, preserving other computers and non-approval toasts");
var openOnly = NoticeEvent.Parse("""{"t":"note","note":{"tag":"three","title":"Garden","body":"Review changes","room":"garden","request":true,"reply":true}}"""u8)?.Note
    ?? throw new InvalidDataException("An open-only request must be a valid notice");
Check(openOnly is { Request: true, IsRequest: true, Actionable: false, MayReply: false, Approval: null },
    "A request marker permits tracking only, even when a reply flag is present");
Check(old.Notice is { Request: false, IsRequest: true, Actionable: true } && !regular.Notice.IsRequest,
    "Legacy permissions count as requests without treating ordinary messages as approvals");
var openRequests = new PresentedNotices();
var original = openRequests.Add(home, old.Notice);
Check(openRequests.KnownRequest(home, openOnly) && !openRequests.Showing(home, openOnly) &&
    !openRequests.KnownRequest(peer, openOnly), "Changed request text must replace the old toast silently on its own computer");
var replacement = openRequests.Add(home, openOnly);
Check(openRequests.Take(original.Key, "approve", true) == null && !replacement.Permits(replacement.Key, "approve", true) &&
    !replacement.Permits(replacement.Key, "deny", true) && !replacement.Permits(replacement.Key, "reply", true) &&
    replacement.Permits(replacement.Key, "open", true), "Replacing an approval revokes its buttons and allows opening only");
Check(openRequests.Showing(home, openOnly) && openRequests.Reconcile(home, [replacement.Tag]).Length == 0,
    "A replayed open-only request is deduplicated and remains in history");
Check(openRequests.Reconcile(home, []).SequenceEqual([replacement.Tag]) && !openRequests.Showing(home, openOnly) &&
    !openRequests.KnownRequest(home, openOnly), "Missing open-only requests expire after reconnect");
openRequests.RememberApproval(Presented.ApprovalGroup(home), replacement.Tag);
Check(openRequests.KnownRequest(home, openOnly) && !openRequests.Showing(home, openOnly),
    "Restarted request history suppresses display while the toast receives a fresh key");
openRequests.Withdraw(home.Url, openOnly.Tag);
Check(!openRequests.KnownRequest(home, openOnly) && openRequests.Reconcile(home, []).Length == 0,
    "Explicit withdrawal clears the open-only request from restored history");
var pending = notices.Add(home, approval.Note!);
var mirror = notices.Add(peer, approval.Note!);
Check(pending.Tag == old.Tag && pending.Tag != mirror.Tag && notices.Take(old.Key, "approve", true) == null,
    "Replacement revokes old actions without merging machines");
Check(notices.Take(pending.Key, "approve", false) == null && notices.Take(pending.Key, "reply", true) == null,
    "Only unlocked structured decisions are allowed");
Check(notices.Take(pending.Key, "deny", true) == pending && notices.Take(pending.Key, "approve", true) == null,
    "Consume each button at most once");
notices.Withdraw(peer.Url, mirror.Notice.Tag);
Check(notices.Take(mirror.Key, "open", true) == null, "Withdrawals invalidate actions");
var question = notices.Add(peer, approval.Note! with { Question = true });
Check(notices.Take(question.Key, "approve", true) == null && notices.Take(question.Key, "open", true) == question,
    "Structured questions stay in the app");
var reply = notices.Add(peer, plain!.Note! with { Reply = true });
Check(notices.Take(reply.Key, "approve", true) == null && notices.Take(reply.Key, "reply", false) == null &&
    notices.Take(reply.Key, "reply", true) == reply, "Replies require a dedicated action on an unlocked device");
var mockList = (Chats)Bridge.Decode(File.ReadAllText(examples.Single(f => Path.GetFileName(f) == "list.json")))!;
var sample = mockList.Sections[0].Rows[0] with { Machine = peer.Key, Room = "garden", Line = "do-not-cache" };
var idle = sample with { Title = "Lemon tart", Line = "29m ago", Time = "29m ago", StateWords = "29m ago" };
Check(idle.AccessibleName("Agent") == "Lemon tart, 29m ago, Agent",
    "Draw and announce a timestamp once");
var multi = idle with { Line = "29m ago · Studio" };
Check(multi.AccessibleName(null) == "Lemon tart, 29m ago · Studio",
    "Keep the machine without repeating its timestamp");
var busy = idle with { Line = "Working", StateWords = "Working" };
Check(busy.AccessibleName(null) == "Lemon tart, Working, 29m ago",
    "Keep distinct times and announce a status once");
Check(!ChatSnapshot.CanCache(mockList with { Search = new("search", "Search", "basil") }) && ChatSnapshot.CanCache(mockList),
    "Never replace the offline list with filtered names");
Check(mockList.Sections[0] is { Rows: [{ Mark.Tile: { Ink.Length: 7, Fill.Length: 7, Edge.Length: 7 } }, ..] } pinned &&
    pinned.Spoken == $"{pinned.Title}, {pinned.Rows.Length} chats" && (pinned with { Count = 1 }).Spoken == pinned.Title + ", 1 chat",
    "The tile's own colours, and how many chats a section holds");
Check((idle with { Unread = true, Count = 0 }).AccessibleName(null).Contains("New reply"), "Announce unread chat");
var compact = mockList with { Outlines = new() { ["garden"] = new("M0 0", "0 0 10 10") } };
Check(compact.Resolve(new("garden","Test",null))?.Path == "M0 0" && compact.Resolve(new("garden","Test",null,"M1 1"))?.Path == "M1 1",
    "Use only this revision's outlines, preserving inline paths");
foreach (int limit in new[] { 16, 17 }) {
    var alert = new { t = "alert", title = "Choose", id = "test", buttons = Enumerable.Range(0, limit).Select(i => new { id = i.ToString(), label = "Option" }) };
    Check((Bridge.Decode(JsonSerializer.Serialize(alert)) is Alert) == (limit <= 16), "All 16 choices, same limit as page");
}
Check(Destination.Route("#/room/garden/home") && !Destination.Route("#/room/garden/other"), "Current and legacy room links");
var cache = ChatSnapshot.From(mockList with { Sections = [mockList.Sections[0] with { Rows = [sample] }] }, two);
Check(cache.Selected == destination && cache.Names.SequenceEqual([sample.Title]) &&
    !JsonSerializer.Serialize(cache).Contains("do-not-cache"), "Offline snapshot has titles only and the exact destination");
Check(Bridge.Decode("""{"t":"connection","machine":"","name":"Sample","active":true,"state":"offline"}""") == null,
    "Unknown connection states never change native status");
if (args is not ["--sample-bootstrap"]) await UpdateChecks.Run(Check);
if (args is ["--live-core"])
{
    // The launcher supplies a fresh code for the seeded loopback test hub.
    // No interaction with saved sign-ins or a user's subscriptions.
    using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(12));
    var machine = (await Hubs.PairAsync(new Uri("http://127.0.0.1:8451"), Console.ReadLine()!)).Machines.Single();
    var incoming = new TaskCompletionSource<Notice>(TaskCreationOptions.RunContinuationsAsynchronously);
    var removed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
    var listener = NotificationStream.ListenAsync(machine, e =>
    {
        if (e.Note is { Tag:"ap_calendar" } n) incoming.TrySetResult(n);
        if (e.T == "withdraw" && e.Tag == "ap_calendar") removed.TrySetResult();
        return Task.FromResult(true);
    },cancel.Token);
    try
    {
        var message = await incoming.Task.WaitAsync(cancel.Token);
        Check(message is {Actionable:true,Approval.Id:"ap_calendar",Room:not null},"Pending review arrives after pairing");
        var export = Transfer.Resolve(new Session([machine]),new("save",machine.Url+"/api/chats/"+message.Room+"/export.md","Planting.md"));
        using var bytes = new MemoryStream();
        await export!.CopyToAsync(bytes,cancel.Token);
        Check(System.Text.Encoding.UTF8.GetString(bytes.ToArray()).Contains("basil"), "Authenticated chat export");
        using var draft = new MemoryStream("Basil and sage"u8.ToArray());
        string uploaded = await Transfer.UploadAsync(machine, message.Room!, "garden.txt", draft, cancel.Token);
        var download = Transfer.Resolve(new Session([machine]), new("preview", machine.Url + uploaded, "garden.txt"));
        using var copy = new MemoryStream();
        await download!.CopyToAsync(copy, cancel.Token, 1000);
        Check(copy.ToArray().AsSpan().SequenceEqual("Basil and sage"u8), "A draft attachment uploads and downloads on its own machine");
        bool capped = false;
        try { await download.CopyToAsync(Stream.Null, cancel.Token, 2); }
        catch (InvalidDataException) { capped = true; }
        Check(capped, "Limit preview size independently of HTTP headers");
        var button = notices.Add(machine, message);
        await notices.Take(button.Key,"approve",true)!.Notice.AnswerAsync(machine,"approve",null,true,cancel.Token);
        await removed.Task.WaitAsync(cancel.Token);
        Check(true,"Answered fixture approval withdrawn");
    }
    finally
    {
        cancel.Cancel();
        try { await listener; } catch (OperationCanceledException) { }
    }
}
if (args is ["--sample-bootstrap"])
{
    Console.Write(Bridge.Bootstrap(hub, session, new { scheme = "light" }, "1", true,
        File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "legacy.js"))));
    return;
}
Console.WriteLine($"{checks} Windows checks passed, including {examples.Length} protocol fixtures.");

sealed class PairServer : HttpMessageHandler
{
    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
    {
        if (request.Method != HttpMethod.Post || request.RequestUri!.AbsoluteUri != "https://hub.invalid/api/pair")
            throw new InvalidOperationException("Pairing request must be a POST without query parameters");
        using var doc = JsonDocument.Parse(await request.Content!.ReadAsStringAsync(token));
        if (doc.RootElement.GetProperty("code").GetString() != "ABCD-EFGH" || doc.RootElement.GetProperty("name").GetString() != Environment.MachineName)
            throw new InvalidOperationException("Missing pairing code");
        return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("""{"token":"demo-token"}""") };
    }
}

sealed class FakeSecrets : ISecrets
{
    private string? value;
    public string? Read() => value;
    public void Write(string? secret) => value = secret;
}


sealed class ProgressCounter : IProgress<TransferCount>
{
    public TransferCount Last { get; private set; }
    public void Report(TransferCount value) => Last = value;
}
