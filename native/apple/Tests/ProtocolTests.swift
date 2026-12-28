import Foundation
import Testing
import UserNotifications
@testable import CrosstalkKit

private let examples = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .appendingPathComponent("protocol/fixtures")

private func fixture(_ name: String) throws -> String {
    try String(contentsOf: examples.appendingPathComponent(name + ".json"), encoding: .utf8)
}

@Test func bridgeExamples() throws {
    let urls = try FileManager.default.contentsOfDirectory(at: examples, includingPropertiesForKeys: nil)
    #expect(urls.count >= 25)
    // (seal.json is no message: the keys and the sealed text that the watch and the hub are both tested with.)
    for url in urls where url.pathExtension == "json" && url.lastPathComponent != "seal.json" {
        let file = url.deletingPathExtension().lastPathComponent
        let message = try PageMessage.decode(fixture(file))
        switch (file, message) {
        case ("ready", .ready), ("chrome", .chrome), ("list", .list), ("look", .look),
             ("menu", .menu), ("alert", .alert), ("session", .session), ("signed-out", .session),
             ("signed-out-by-home", .session),
             ("open", .open), ("haptic", .haptic), ("badge", .badge), ("seen", .seen): break
        case ("future-chrome", .chrome(let value)):
            #expect(value.trailing.first?.symbolName == "circle.dashed")
            #expect(value.screen.id == "room")
        case ("window", .window), ("preview", .file), ("share", .file), ("save", .file), ("connection", .connection),
             ("composed", .composed): break
        case ("act", .unknown), ("state", .unknown), ("compose", .unknown), ("go", .unknown),
             ("system-look", .unknown), ("reply", .unknown), ("error", .unknown), ("future", .unknown),
             ("settings", .unknown), ("setting", .setting): break
        default: Issue.record("Unexpected message: \(file)")
        }
    }
}

@Test func invalidMessage() throws {
    #expect(throws: (any Error).self) { try PageMessage.decode(#"{"t":"chrome","rev":"bad"}"#) }
    #expect(throws: (any Error).self) { try PageMessage.decode(#"{"t":"list","sections":[]}"#) }
    guard case .unknown = try PageMessage.decode(#"{"t":"new-feature","draws":["future"]}"#) else {
        Issue.record("Future messages should have no effect")
        return
    }
}

@Test func originsAndFrames() throws {
    let home = try #require(Origin("HTTPS://Hub.Invalid:443/"))
    #expect(home.string == "https://hub.invalid")
    #expect(home.matches(scheme: "https", host: "hub.invalid", port: 0, mainFrame: true))
    #expect(!home.matches(scheme: "https", host: "hub.invalid", port: 0, mainFrame: false))
    #expect(!home.matches(scheme: "https", host: "hub.invalid", port: 8443, mainFrame: true))
    #expect(!home.matches(scheme: "http", host: "hub.invalid", port: 443, mainFrame: true))
    #expect(!home.matches(scheme: "https", host: "hub.invalid.example", port: 443, mainFrame: true))
    #expect(home.permits(URL(string: "https://hub.invalid/#/room/garden")!))
    #expect(!home.permits(URL(string: "https://hub.invalid:0/")!))
    #expect(!home.permits(URL(string: "https://hub.invalid/files/sample.html")!))
    #expect(!home.permits(URL(string: "https://hub.invalid/?redirect=true")!))
}

@Test func localNetworkOnlyForHTTP() {
    for allowed in ["localhost:8080", "127.0.0.1", "studio", "box.local", "10.20.0.1", "172.31.0.2",
                    "192.168.1.3", "169.254.0.1", "[::1]:8080", "[fd00::1]"] {
        #expect(Origin("http://" + allowed) != nil, "\(allowed)")
    }
    for bad in ["http://box.lan", "http://box.home", "http://box.home.arpa", "http://box.internal", "http://100.64.0.3", "http://example.org", "http://100.63.0.2", "http://172.32.0.1", "http://[2001:db8::1]",
                "http://127.0.0.1.example.org", "http://0x08080808", "http://2130706433", "http://10.2.2.099",
                "http://127.0.0.1:0", "https://other@hub.invalid", "https://hub.invalid/secret", "file:///tmp"] {
        #expect(Origin(bad) == nil, "\(bad)")
    }
}

@Test func pairingAndExternalLinks() throws {
    let copied = try Pairing(address: "https://box.invalid/#/settings/devices", code: "ABCD-EFGH")
    #expect(copied.origin.string == "https://box.invalid" && copied.code == "ABCDEFGH")
    #expect(throws: Pairing.Failure.code) { try Pairing(address: "https://box.invalid/#/settings", code: "") }
    #expect(throws: Pairing.Failure.address) { try Pairing(address: "https://box.invalid/#else", code: "ABCDEFGH") }
    let qr = try Pairing(address: "https://hub.invalid/#pair=aBcd-eFGH", code: "")
    #expect(qr.origin.string == "https://hub.invalid")
    #expect(qr.code == "ABCDEFGH")
    #expect(throws: Pairing.Failure.self) { try Pairing(address: "https://hub.invalid", code: "bad") }
    #expect(throws: Pairing.Failure.self) { try Pairing(address: "https://hub.invalid/?pair=ABCD-EFGH", code: "") }
    for link in ["tel:123", "mailto:mail@example.invalid", "https://example.org/info", "http://example.org"] {
        #expect(Origin.external(URL(string: link)!))
    }
    for link in ["javascript:void(0)", "file:///directory", "crosstalk://pair", "data:text/html,x", "ftp://example.org"] {
        #expect(!Origin.external(URL(string: link)!))
    }
}

@Test func storedSessionRequiresPairedOrigin() throws {
    let source = try #require(Origin("https://hub.invalid"))
    let other = try #require(Origin("https://other.invalid"))
    guard case .session(let session) = try PageMessage.decode(fixture("session")) else {
        Issue.record("Missing example session")
        return
    }
    #expect(session.valid(for: source))
    #expect(!session.valid(for: other))
    #expect(try JSONDecoder().decode(Session.self, from: JSONEncoder().encode(session)) == session)
    var bad = session
    bad.machines[0].token = ""
    #expect(!bad.valid(for: source))
    bad.machines = session.machines
    bad.machines[0].key = "https://other.invalid"
    #expect(!bad.valid(for: source))
    bad.machines = session.machines + session.machines
    #expect(!bad.valid(for: source))
    #expect(!Session(machines: []).valid(for: source))
}

@Test func boundedNativeArtwork() throws {
    let icon = try #require(Outline("M2 2H22v20H2Z M6 9l3 3-3 3 M12 15h6"))
    #expect(icon.box.width == 24)
    #expect(icon.path.boundingRect.width == 20)
    let logo = try #require(Outline("M14 22a8 8 0 018-8h14a8 8 0 0 1 8 8v6z", box: "8 8 48 48"))
    #expect(logo.box.width == 48)
    #expect(abs(logo.path.boundingRect.minY - 14) < 0.01)
    #expect(Outline("M1 1 L 999999 0") == nil)
    #expect(Outline("M0 1 <script>") == nil)
    #expect(Outline("M1 1zzz 55") == nil)
    #expect(Outline("M0 0L1 1", box: "0 0 0 100") == nil)
}

@Test func phoneFollowsPageAndCommitsOnlyCompletedPops() {
    var route = PhoneNavigation()
    route.sync(screen: "settings", modal: false, selected: "view.settings", back: nil)
    #expect(route.tab == "view.settings" && !route.pushed)
    route.sync(screen: "room", modal: false, selected: nil, back: "late-link.back")
    #expect(route.tab == "view.rooms" && route.pushed)
    #expect(route.finishPop(cancelled: true) == nil)
    #expect(route.pushed)
    #expect(route.finishPop(cancelled: false) == "late-link.back")
    #expect(route.finishPop(cancelled: false) == nil)
    route.sync(screen: "home", modal: false, selected: "view.rooms", back: nil)
    route.sync(screen: "dialog", modal: true, selected: nil, back: "cancel")
    #expect(route.pushed)
    route.sync(screen: "room", modal: false, selected: nil, back: "new-chat.back")
    #expect(route.finishPop(cancelled: false) == "new-chat.back")
}

@Test func downloadAllowList() throws {
    guard case .session(let session) = try PageMessage.decode(fixture("session")) else { return }
    let origin = "https://hub.invalid"
    for path in ["/api/rooms/r/uploads/My%20notes.pdf", "/api/rooms/r/files?path=%2Fguide.pdf",
                 "/api/rooms/r/folders/docs/guide?file=guide.pdf", "/api/chats/r/export.md"] {
        let value = FileRequest(url: origin + path, name: "Guide.pdf")
        #expect(value.resolve(.preview, session: session)?.1 == session.home)
    }
    for url in ["https://elsewhere.invalid/api/rooms/r/uploads/one.pdf", origin + ":444/api/rooms/r/uploads/one.pdf",
                origin + "/api/rooms/r/uploads/%2e%2e", origin + "/api/rooms/r/uploads/a%2Fb.pdf",
                origin + "/api/rooms/r/files?path=x&other=y", origin + "/api/rooms/r/uploads/a?url=elsewhere",
                origin + "/api/rooms/r/uploads/a#secret", origin + "/api/approvals/run",
                origin + "/#/room/guide?token=example", origin + "@elsewhere.invalid/api/rooms/r/uploads/a.pdf"] {
        #expect(FileRequest(url: url, name: "Guide.pdf").resolve(.share, session: session) == nil)
    }
    let link = FileRequest(url: origin + "/#/room/garden", name: "Garden")
    #expect(link.resolve(.share, session: session) != nil)
    #expect(link.resolve(.share, session: session)?.1 == nil)
    #expect(link.resolve(.save, session: session) == nil)
    for name in ["a:b", ".hidden", "a/b", "dir\\x", "foo\u{202E}app", "ok.exe", "evil.html"] {
        #expect(FileRequest(url: origin + "/api/chats/r/export.md", name: name).resolve(.preview, session: session) == nil)
    }
}

@Test func notificationActionsAreStructuredAndScoped() throws {
    func route(_ fields: String) throws -> NoteRoute {
        let input = #"{"url":"./#/room/garden","tag":"ap_1","title":"Approve","body":"Approve this request","room":"garden","# + fields + "}"
        let note = try JSONDecoder().decode(Note.self, from: Data(input.utf8))
        return note.route(machine: "https://hub.invalid")
    }
    let known = try route(#""approval":{"kind":"command","id":"ap_1"}"#)
    #expect(known.approval == "ap_1")
    #expect(known.reply == false)
    #expect(known.key != NoteRoute.key("https://other.invalid", "ap_1"))
    #expect(try route(#""question":true,"reply":true"#).reply == false)
    #expect(try route(#""question":true"#).approval == nil)
    #expect(try route(#""approval":{"kind":"question","id":"ap_1"}"#).approval == nil)
    #expect(try route(#""approval":{"kind":"tool","id":"another"}"#).approval == nil)
    #expect(try route(#""reply":true"#).reply == true)
    #expect(try route(#""reply":true"#).approval == nil)
}

#if os(macOS)
@Test func encryptedPushInterop() throws {
    let key = PushKey(machine: "https://example.invalid")
    let task = Process()
    let input = Pipe(), output = Pipe()
    task.executableURL = URL(fileURLWithPath: "/usr/bin/env")
    task.arguments = ["bun", "-e", """
        import { pushPayload } from "./hub/src/pushPayload.ts";
        const keys = await Bun.stdin.json();
        const note = { title:"Garden", body:"Ready", url:"./#/room/garden", tag:"done-garden" };
        process.stdout.write(pushPayload(note, keys).toString("base64url"));
    """]
    task.currentDirectoryURL = examples.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    task.standardInput = input
    task.standardOutput = output
    try task.run()
    input.fileHandleForWriting.write(try JSONEncoder().encode(key.registration()))
    try input.fileHandleForWriting.close()
    let bytes = output.fileHandleForReading.readDataToEndOfFile()
    task.waitUntilExit()
    #expect(task.terminationStatus == 0)
    var record = try #require(Data(base64url: String(decoding: bytes, as: UTF8.self)))
    let payload = try key.decrypt(record)
    #expect(try JSONDecoder().decode(Note.self, from: payload).destination == "garden")
    record[record.count - 1] ^= 0x01
    #expect(throws: (any Error).self) { try key.decrypt(record) }
}
#endif

@Test func explicitRoutesValidateHostAndRoom() throws {
    let pair = try #require(URL(string: "crosstalk://pair?url=https%3A%2F%2Fhub.invalid#pair=ABCD-EFGH"))
    guard case .pair(let destination) = AppLink(pair) else { Issue.record("Expected a pairing invitation"); return }
    #expect(destination.origin.string == "https://hub.invalid")
    let room = try #require(URL(string: "crosstalk://room/garden?machine=https%3A%2F%2Fhub.invalid"))
    guard case .room(let name, let origin) = AppLink(room) else { Issue.record("Expected a chat link"); return }
    #expect(name == "garden")
    #expect(origin == destination.origin.string)
    for input in ["crosstalk://pair?url=https%3A%2F%2Fhub.invalid&code=ABCD1234",
                  "crosstalk://room/garden/evil", "crosstalk://room/%2Fbad",
                  "crosstalk://room/garden?machine=https%3A%2F%2Fuser%40hub.invalid",
                  "crosstalk://room/garden?machine=http%3A%2F%2Funsafe.invalid",
                  "crosstalk://pair?url=https%3A%2F%2Fhub.invalid%2Fwrong#pair=ABCD-EFGH",
                  "crosstalk://pair?url=file%3A%2F%2Ftmp#pair=ABCD-EFGH"] {
        #expect(AppLink(try #require(URL(string: input))) == nil)
    }
}

@Test func listScopedOutlines() throws {
    let plain = try fixture("list")
    let packed = plain.replacingOccurrences(of: #""t": "list""#, with:
        #""t": "list", "outlines": {"codex":{"box":"0 0 24 24","path":"M1 2L4 5Z"}}"#)
    guard case .list(let a) = try PageMessage.decode(packed),
          case .list(let b) = try PageMessage.decode(plain) else {
        Issue.record("Could not read list")
        return
    }
    #expect(a.sections[0].rows[0].mark?.path == "M1 2L4 5Z")
    #expect(a.sections[0].rows[0].mark?.color == b.sections[0].rows[0].mark?.color)
    #expect(b.sections[0].rows[0].mark?.path == nil)
}

@Test func localDefaultsAndPairingErrors() throws {
    for host in ["localhost:7420", "192.168.1.20:7420", "mini.local:7420"] {
        #expect(try Pairing(address: host, code: "ABCD-EFGH").origin.string == "http://" + host)
    }
    #expect(try Pairing(address: "hub.invalid", code: "ABCD-EFGH").origin.scheme == "https")
    #expect(throws: Pairing.Failure.httpsRequired) { try Pairing(address: "http://box.lan", code: "ABCD-EFGH") }
    #expect(throws: Pairing.Failure.incomplete) { try Pairing(address: "mini.local/#pair=", code: "") }
    let insecure = try #require(URL(string: "http://studio.lan/#pair=ABCD1234"))
    #expect(AppLink.failure(for: insecure) == .httpsRequired)
    #expect(Pairing.error(for: URLError(.serverCertificateHasBadDate)) == .certificate)
}

@Test func truncatedAndRelayedInstructionsNeverHaveActions() throws {
    let machine = "https://garden.invalid"
    func route(_ text: String, forwarded: Bool = false) throws -> NoteRoute {
        var fields: [String: Any] = ["url":"./#/room/demo/home", "title":"Task", "body":text, "tag":"a1",
                                     "approval":["id":"a1", "kind":"command"]]
        if forwarded { fields["from"] = ["url":"https://studio.invalid", "name":"Studio"] }
        return try JSONDecoder().decode(Note.self, from: JSONSerialization.data(withJSONObject: fields)).route(machine: machine)
    }
    #expect(try route("List files").approval == "a1")
    for body in ["", "Run…", "Run...", "Run\nSecond\nThird", String(repeating: "x", count: 91), "abc\u{202e}xyz"] {
        #expect(try route(body).approval == nil)
    }
    let forwarded = try route("List files", forwarded: true)
    #expect(forwarded.approval == nil && !forwarded.reply)
    #expect(forwarded.machine == "https://studio.invalid" && forwarded.relay == machine)
    #expect(forwarded.room == "demo")
}

@MainActor @Test func failedReplySurvivesRelaunchUntilInserted() throws {
    let directory = URL.temporaryDirectory.appending(component: UUID().uuidString)
    let store = ReplyStore(directory: directory)
    defer { store.clear() }
    let route = NoteRoute(machine: "https://studio.invalid", tag: "done", room: "garden",
                          approval: nil, reply: true, relay: nil)
    let reply = Unsent(id: UUID(), route: route, text: "Water basil")
    try store.save(reply)
    let pending = try #require(ReplyStore(directory: directory).pending().first)
    #expect(pending.route == reply.route && pending.text == reply.text)
    store.remove(pending.id)
    #expect(store.pending().isEmpty)
}

@Test func fileNamesDoNotChangeAuthorizedRoutes() {
    let address = "https://studio.invalid"
    let session = Session(machines: [.init(key: "", name: "Garden", url: address, token: "sample", home: true)])
    for name in ["100%.pdf", "Why?.png", "10:30 call.m4a", "What's new.pdf", "setup.sh", "demo.dmg"] {
        let encoded = name.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
        let file = FileRequest(url: address + "/api/rooms/r/uploads/" + encoded, name: name)
        #expect(file.resolve(.save, session: session) != nil)
        #expect(file.resolve(.share, session: session) != nil)
        #expect(FileRequest.safeName(FileRequest.cleanName(name)))
        if name == "Why?.png" { #expect(file.resolve(.preview, session: session) != nil) }
    }
    for name in ["..", "%2e%2e", "%252e%252e", "a%252fb", "x%00", "x%5cy", "x%2fy"] {
        let file = FileRequest(url: address + "/api/rooms/r/uploads/" + name, name: "Readme.txt")
        #expect(file.resolve(.save, session: session) == nil)
    }
}

@Test func liveActivityLeadsWithWhatWaitsThenWithWhatWorksLongest() throws {
    let input = #"{"members":[{"id":"1","roomId":"a","status":"working","provider":"claude"},{"id":"2","roomId":"b","status":"thinking","provider":"codex"},"# +
        #"{"id":"3","roomId":"c","status":"idle","provider":"claude"},{"id":"4","roomId":"d","status":"queued","provider":"claude"}],"# +
        #""approvals":[{"roomId":"a","createdAt":9000}],"replyStarts":{"1":{"at":1000},"2":{"at":5500}}}"#
    let snapshot = try JSONDecoder().decode(WorkSnapshot.self, from: Data(input.utf8))
    #expect(snapshot.lead(of: ["b", "a", "c"]) == .init(room: "a", agent: "claude", waiting: true, since: 9, more: 1))
    #expect(snapshot.lead(of: ["d", "b"]) == .init(room: "b", agent: "codex", waiting: false, since: 5, more: 1))
    #expect(snapshot.lead(of: ["d"]) == .init(room: "d", agent: "claude", waiting: false, since: 0, more: 0))
    #expect(snapshot.lead(of: ["c", "removed"]) == nil)
}

@MainActor @Test func menuCommandsUsePresentationIdentityAndRespectSystemKeys() throws {
    func command(_ label: String, _ key: String) throws -> Item {
        let data = try JSONEncoder().encode(["act":"room.same", "label":label, "key":key])
        return try JSONDecoder().decode(Item.self, from: data)
    }
    let next = try command("Next chat", "mod+shift+]")
    let previous = try command("Previous chat", "mod+shift+[")
    #expect(next.id != previous.id)
    #expect(next.shortcut != nil && previous.shortcut != nil)
    for key in ["mod+h", "mod+w", "mod+q", "mod+t", "mod+m", "mod+tab", "mod+,", "enter"] {
        #expect(try command("Another command", key).shortcut == nil)
    }
}

#if os(macOS)
@Test func folderSharingUsesAStandaloneZipAndRejectsLinks() throws {
    let root = URL.temporaryDirectory.appending(component: UUID().uuidString)
    let nested = root.appending(component: "Notes")
    let manager = FileManager.default
    try manager.createDirectory(at: nested, withIntermediateDirectories: true)
    defer { try? manager.removeItem(at: root) }
    let file = nested.appending(component: "Readme.txt")
    try Data("Test".utf8).write(to: file)
    let archive = try FolderArchive.prepare(root)
    defer { try? manager.removeItem(at: archive.directory) }
    #expect(archive.file.pathExtension == "zip")
    #expect(try Data(contentsOf: archive.file).prefix(2) == Data("PK".utf8))
    try manager.createSymbolicLink(at: root.appending(component: "link"), withDestinationURL: file)
    #expect(throws: (any Error).self) { try FolderArchive.prepare(root) }
}
#endif

@Test func notificationReplaysOnlyReconcileRequestsFromTheirOwnComputer() throws {
    let studio = "https://studio.invalid"
    let source = #"{"title":"Garden","tag":"one","url":"./#/room/garden","body":"Long…"}"#
    let card = try JSONDecoder().decode(Note.self, from: Data(source.utf8))
    let regular = card.route(machine: studio)
    let replayed = card.route(machine: studio, replay: true)
    #expect(!regular.expired(afterReplayFrom: studio, pending: []))
    #expect(replayed.approval == nil)
    #expect(!replayed.expired(afterReplayFrom: "https://garden.invalid", pending: []))
    #expect(!replayed.expired(afterReplayFrom: studio, pending: ["one"]))
    #expect(replayed.expired(afterReplayFrom: studio, pending: []))
}

@Test func openOnlyRequestsOverrideInlineRepliesAfterRelaunch() throws {
    let origin = "https://studio.invalid"
    let input = #"{"title":"Garden","tag":"one","url":"./#/room/garden","body":"Open to review","request":true,"reply":true}"#
    let note = try JSONDecoder().decode(Note.self, from: Data(input.utf8))
    let route = note.route(machine: origin)
    #expect(route == note.route(machine: origin, replay: true))
    #expect(route.request == true && !route.reply && route.approval == nil)
    #expect(route.room == "garden" && route.category == "chat")
    #expect(route.expired(afterReplayFrom: origin, pending: []))
    #expect(!route.expired(afterReplayFrom: origin, pending: ["one"]))

    let content = UNMutableNotificationContent()
    try route.apply(note, to: content)
    #expect(content.categoryIdentifier == "chat" && content.sound != nil)
    let data = try #require(content.userInfo["route"] as? Data)
    #expect(try JSONDecoder().decode(NoteRoute.self, from: data) == route)
    let saved = #"{"machine":"https://studio.invalid","tag":"one","room":"garden","request":true,"reply":true}"#
    let restored = try JSONDecoder().decode(NoteRoute.self, from: Data(saved.utf8))
    #expect(restored == route)
    #expect(!restored.permits(.reply, current: nil))
    #expect(!restored.permits(.approve, current: nil))
    #expect(!restored.permits(.deny, current: nil))
    let answer = saved.replacingOccurrences(of: #""request":true,"#, with: "")
    #expect(try JSONDecoder().decode(NoteRoute.self, from: Data(answer.utf8)).category == "reply")
    let relayed = answer.dropLast() + #","relay":"https://peer.invalid"}"#
    #expect(try JSONDecoder().decode(NoteRoute.self, from: Data(relayed.utf8)).category == "chat")
}

@Test func replayAcknowledgesDuplicatesAndSilentlyReplacesStaleControls() throws {
    let origin = "https://studio.invalid"
    func card(_ fields: String) throws -> Note {
        let json = #"{"title":"Garden","tag":"one","url":"./#/room/garden","body":"List files","request":true,"# + fields + "}"
        return try JSONDecoder().decode(Note.self, from: Data(json.utf8))
    }
    let actionable = try card(#""approval":{"id":"one","kind":"command"}"#)
    let openOnly = try card(#""reply":true"#)
    let old = actionable.route(machine: origin)
    let route = openOnly.route(machine: origin, replay: true)
    #expect(old.category == "approval" && !old.reply)
    #expect(old.permits(.approve, current: old))
    #expect(!old.permits(.approve, current: route))
    #expect(!old.permits(.deny, current: route))
    #expect(try JSONDecoder().decode(NoteRoute.self, from: JSONEncoder().encode(old)) == old)
    #expect(route.delivery(of: openOnly, shown: false, delivered: nil, previous: nil) == .notify)
    #expect(route.delivery(of: openOnly, shown: true, delivered: nil, previous: nil) == .acknowledge)
    let content = UNMutableNotificationContent()
    try old.apply(actionable, to: content)
    #expect(old.delivery(of: actionable, shown: true, delivered: content, previous: old) == .acknowledge)
    #expect(route.delivery(of: openOnly, shown: true, delivered: content, previous: old) == .replaceQuietly)
    // A restored route can be normalized but the previous app's category still offers Reply.
    content.categoryIdentifier = "reply"
    #expect(route.delivery(of: openOnly, shown: true, delivered: content, previous: route) == .replaceQuietly)
    try route.apply(openOnly, to: content, quietly: true)
    #expect(content.categoryIdentifier == "chat" && content.sound == nil)
    #expect(route.delivery(of: openOnly, shown: true, delivered: content, previous: route) == .acknowledge)
    #expect(old.delivery(of: actionable, shown: true, delivered: content, previous: route) == .replaceQuietly)

    let relay = try card(#""from":{"url":"https://studio.invalid","name":"Studio"}"#).route(machine: "https://peer.invalid")
    #expect(relay.delivery(of: openOnly, shown: false, delivered: content, previous: route) == .acknowledge)
}

@Test func notificationRelayWithdrawsOnlyItsOwnPrefixedTag() throws {
    let source = "https://studio.invalid", relay = "https://garden.invalid"
    let input = #"{"t":"note","note":{"from":{"url":"https://studio.invalid","name":"Studio"},"title":"Garden · Studio","body":"Open to review","url":"./#/room/garden","room":"garden","tag":"rl1-ap2","request":true}}"#
    let withdrawal = #"{"t":"withdraw","tag":"rl1-ap2"}"#
    let forwarded = try #require(JSONDecoder().decode(NoteEvent.self, from: Data(input.utf8)).note)
    let event = try JSONDecoder().decode(NoteEvent.self, from: Data(withdrawal.utf8))
    let tag = try #require(event.tag)
    let route = forwarded.route(machine: relay)
    let restored = try JSONDecoder().decode(NoteRoute.self, from: JSONEncoder().encode(route))
    let direct = NoteRoute(machine: source, tag: "ap2", room: "garden", approval: "ap2", reply: false, relay: nil)
    #expect(route.machine == source && route.relay == relay && route.category == "chat")
    #expect(restored.matchesRelayedWithdrawal(via: relay, tag: tag, source: event.from?.url))
    #expect(!restored.matchesRelayedWithdrawal(via: relay, tag: direct.tag, source: nil))
    #expect(!restored.matchesRelayedWithdrawal(via: relay, tag: tag, source: "https://other.invalid"))
    #expect(!restored.matchesRelayedWithdrawal(via: "https://other.invalid", tag: tag, source: nil))
    #expect(!direct.matchesRelayedWithdrawal(via: relay, tag: direct.tag, source: nil))
    #expect(!direct.expired(afterReplayFrom: relay, pending: []))
    #expect(!restored.expired(afterReplayFrom: relay, pending: []))
    #expect(direct.expired(afterReplayFrom: source, pending: []))
}

@Test func notificationHandshakeRequiresReadyAndOnlyReconcilesOneSnapshot() throws {
    func frame(_ text: String) throws -> NoteEvent {
        try JSONDecoder().decode(NoteEvent.self, from: Data(text.utf8))
    }
    let ready = try frame(#"{"t":"ready"}"#)
    let pong = try frame(#"{"t":"pong"}"#)
    let card = try frame(#"{"t":"note","note":{"tag":"one","title":"Garden","url":"./#/room/garden","body":"Open","request":true}}"#)
    let withdrawn = try frame(#"{"t":"withdraw","tag":"one"}"#)
    let relay = try frame(#"{"t":"note","note":{"tag":"rl1-other","from":{"url":"https://studio.invalid","name":"Studio"},"title":"Garden","url":"./#/room/garden","body":"Open","request":true}}"#)

    var state = NoteHandshake()
    for early in [pong, card, withdrawn, pong] {
        let effect = state.receive(early)
        #expect(effect == .ignore)
    }
    #expect(!state.connected && !state.replaying)
    let noReady = state.heartbeat()
    #expect(!noReady)
    let late = state.receive(ready)
    #expect(late == .reconnect)

    state = NoteHandshake()
    let first = state.receive(ready)
    #expect(first == .ping && state.replaying && !state.connected)
    let direct = state.receive(card)
    let duplicateReady = state.receive(ready)
    let forwarded = state.receive(relay)
    #expect(direct == .deliver && duplicateReady == .ignore && forwarded == .deliver)
    let snapshot = state.receive(pong)
    #expect(snapshot == .reconcile(["one"]))
    #expect(state.connected && !state.replaying)
    let unsolicited = state.receive(pong)
    let check = state.heartbeat()
    let heartbeatReply = state.receive(pong)
    #expect(unsolicited == .ignore && check && heartbeatReply == .ignore)
    #expect(state.connected)
    let nextCheck = state.heartbeat()
    let unanswered = state.heartbeat()
    #expect(nextCheck && !unanswered && !state.connected)
    let latePong = state.receive(pong)
    #expect(latePong == .reconnect)

    state = NoteHandshake()
    _ = state.receive(ready)
    _ = state.receive(card)
    let drop = state.receive(withdrawn)
    let empty = state.receive(pong)
    #expect(drop == .deliver && empty == .reconcile([]))
}

@Test func notificationHandshakeNeverPrunesAnIncompleteReplay() throws {
    let ready = NoteEvent(t: "ready", note: nil, tag: nil, from: nil)
    let pong = NoteEvent(t: "pong", note: nil, tag: nil, from: nil)
    let incomplete: [NoteEvent?] = [nil, NoteEvent(t: "note", note: nil, tag: nil, from: nil),
                                    NoteEvent(t: "withdraw", note: nil, tag: nil, from: nil)]
    for message in incomplete {
        var state = NoteHandshake()
        _ = state.receive(ready)
        let result = state.receive(message)
        let subsequent = state.receive(pong)
        #expect(result == .reconnect && subsequent == .reconnect && !state.connected)
    }
    var state = NoteHandshake()
    _ = state.receive(ready)
    let missed = state.heartbeat()
    let late = state.receive(pong)
    #expect(!missed && late == .reconnect && !state.connected)
}

@Test func hubPairingErrorsAndRetries() {
    let data = Data(#"{"error":"Try again later."}"#.utf8)
    for status in [401, 421, 429, 503] {
        let error = Pairing.responseError(status: status, data: data)
        #expect(error.localizedDescription == "Try again later.")
        #expect(error.rejected == (status == 401))
    }
    let plain = Data("This address isn’t one Crosstalk knows.\n".utf8)
    #expect(Pairing.responseError(status: 421, data: plain).localizedDescription == "This address isn’t one Crosstalk knows.")
    #expect(!Pairing.responseError(status: 421, data: Data("<html>error</html>".utf8)).localizedDescription.contains("<html>"))
    for status in [502, 503] {
        #expect(Pairing.responseError(status: status).localizedDescription == "Crosstalk isn’t running on this computer.")
    }
    #expect(Pairing.error(for: URLError(.timedOut)).localizedDescription.contains("Check the address and connection"))
}

@MainActor @Test func replyIsSavedBeforeSendingAndRemovedOnlyAfterSuccess() async throws {
    let store = ReplyStore(directory: URL.temporaryDirectory.appending(component: UUID().uuidString))
    defer { store.clear() }
    let route = NoteRoute(machine: "https://studio.invalid", tag: "done", room: "garden",
                          approval: nil, reply: true, relay: nil)
    let reply = Unsent(id: UUID(), route: route, text: "Water basil")
    do {
        try await store.deliver(reply) {
            #expect(store.pending().first?.id == reply.id)
            throw URLError(.timedOut)
        }
        Issue.record("Expected timeout")
    } catch let error as URLError { #expect(error.code == .timedOut) }
    #expect(ReplyStore(directory: store.directory).pending().first?.text == reply.text)
    let sent = Unsent(id: UUID(), route: route, text: "Water mint")
    try await store.deliver(sent) { #expect(store.pending().count == 2) }
    #expect(store.pending().map(\.id) == [reply.id])
}

@Test func chatRestorationExpiresBeforeLateRowsAreConsidered() {
    var restore = ChatRestoration()
    #expect(restore.allows(at: restore.opened + .seconds(29)))
    #expect(!restore.allows(at: restore.opened + .seconds(30)))
    #expect(!restore.allows(at: restore.opened + .seconds(3600)))
    restore.sawChat = true
    #expect(!restore.allows(at: restore.opened + .seconds(1)))
}

@Test func refusedFilesExplainKnownCauses() {
    let data = Data(#"{"error":"This chat has been removed."}"#.utf8)
    for upload in [false, true] {
        #expect(FileFailure.refused(status: 404, data: data, upload: upload).localizedDescription == "This chat has been removed.")
        #expect(FileFailure.refused(status: 503, data: Data(), upload: upload).localizedDescription.contains("running"))
    }
    #expect(FileFailure.refused(status: 413, data: Data(), upload: true).localizedDescription.contains("smaller"))
    #expect(FileFailure.refused(status: 404, data: Data(), upload: false).localizedDescription == FileFailure.missing.localizedDescription)
    #expect(FileFailure.describe(URLError(.badServerResponse)) == FileFailure.missing.localizedDescription)
}

@Test func rePairingReplacesOnlyTheHomeSignIn() throws {
    guard case var .session(previous) = try PageMessage.decode(fixture("session")) else {
        Issue.record("Missing original sign-in")
        return
    }
    let url = "https://garden.invalid"
    let peer = Session.Machine(key: url, name: "Review device", url: url, token: "sample", home: false)
    previous.machines.append(peer)
    for address in ["https://hub.invalid", "https://new.invalid", url] {
        let origin = try #require(Origin(address))
        let home = Session.Machine(key: "", name: "Review device", url: address, token: "new", home: true)
        let replacement = Session(machines: [home]).keepingPeers(from: previous, at: origin)
        if address == url { #expect(replacement == nil) }
        else { #expect(replacement?.machines == [home, peer]) }
    }
}

private final class UnreadableStore: SessionStorage {
    var locked = true, refuses = true
    func read() throws -> Session? {
        if locked { throw Pairing.Failure.storage }
        return nil
    }
    func write(_ session: Session?) throws {
        if refuses { throw Pairing.Failure.storage }
        locked = false
    }
}

@MainActor @Test func unreadableSignInCanBeForgotten() throws {
    let store = UnreadableStore()
    let hub = Hub(profile: Profile(data: .nonPersistent(), storage: store))
    var question: AlertRequest?
    hub.onAlert = { question = $0 }
    #expect(hub.readFailed && !hub.paired)
    hub.retry()
    #expect(hub.readFailed && hub.error != nil)

    func answer(_ button: String) throws {
        question = nil
        hub.requestForget()
        hub.reply(try #require(question).id, value: ["button": button])
    }
    try answer("cancel")
    #expect(hub.readFailed && store.locked)
    // Keychain can refuse that too. The same two ways stay open.
    try answer("forget")
    #expect(hub.readFailed && store.locked && hub.error != nil)
    store.refuses = false
    try answer("forget")
    #expect(!hub.readFailed && !store.locked && hub.error == nil)
}

@Test func anUpdateIsWantedNowOrOnlyNoticed() throws {
    func read(_ act: String, _ value: String) throws -> PageMessage {
        try PageMessage.decode("{\"t\":\"setting\",\"act\":\"\(act)\",\"value\":\(value)}")
    }
    guard case .update(let wanted, now: true) = try read("native.update", "\"v0.18.0\"") else { Issue.record("not wanted"); return }
    #expect(wanted.tag == "v0.18.0")
    guard case .update(_, now: false) = try read("native.update.found", "\"v0.18.0\"") else { Issue.record("not noticed"); return }
    guard case .unknown = try read("native.update.found", "\"https://example.com\"") else { Issue.record("took an address"); return }
    guard case .setting("native.update.auto", false) = try read("native.update.auto", "false") else { Issue.record("no switch"); return }
}
