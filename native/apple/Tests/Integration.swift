// Runs against the repository's disposable browser-test hub only. No access to the system Keychain.
import Foundation
import Testing
import WebKit
@testable import CrosstalkKit
#if os(iOS)
import UIKit
#else
import AppKit
#endif

private final class IntermittentStore: SessionStorage {
    private(set) var value: Session?
    var refuseNext = true
    private var unreadable = true
    func read() throws -> Session? {
        if unreadable { unreadable = false; throw Pairing.Failure.storage }
        return value
    }
    func write(_ session: Session?) throws {
        if refuseNext { refuseNext = false; throw Pairing.Failure.storage }
        value = session
    }
}

private struct WaitExpired: Error {
    let step: String
}

@MainActor private func waitFor(_ step: String, check: () async throws -> Bool) async throws {
    for _ in 0..<180 {
        if try await check() { return }
        try await Task.sleep(for: .milliseconds(100))
    }
    throw WaitExpired(step: step)
}

#if os(macOS)
@Test(.enabled(if: ProcessInfo.processInfo.environment["CT_APP_TEST_CODE"] != nil))
#else
@Test
#endif
@MainActor func testHubInWebKit() async throws {
    let provided = ProcessInfo.processInfo.environment["CT_APP_TEST_CODE"]
    let code = try #require(provided)
    let store = IntermittentStore()
    #if os(macOS)
    _ = NSApplication.shared
    #endif
    let id = UUID()
    let profile = Profile(data: WKWebsiteDataStore(forIdentifier: id), storage: store)
    let hub = Hub(dialogs: true, profile: profile)
    #expect(profile.data.isPersistent)
    try #require(hub.readFailed && hub.error != nil && !hub.paired)
    hub.retry()
    try #require(!hub.readFailed && hub.error == nil && !hub.paired)
    hub.messageRejected = { error in
        let path: [CodingKey]
        switch error {
        case .keyNotFound(let key, let context): path = context.codingPath + [key]
        case .typeMismatch(_, let context), .valueNotFound(_, let context), .dataCorrupted(let context):
            path = context.codingPath
        @unknown default: path = []
        }
        // The fixture field names help diagnose drift. Never print a message or a decoding context.
        let field = path.map(\.stringValue).joined(separator: ".")
        Issue.record("The bridge rejected a fixture field at \(field)")
    }
    let view = hub.webView
    #if os(iOS)
    let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
    let window = try UIWindow(windowScene: #require(scene))
    window.rootViewController = UIViewController()
    window.rootViewController?.view = view
    window.makeKeyAndVisible()
    defer { window.isHidden = true }
    #else
    let rect = CGRect(x: 20, y: 20, width: 1000, height: 650)
    let window = NSWindow(contentRect: rect, styleMask: .borderless, backing: .buffered, defer: false)
    window.contentView = view
    window.orderFrontRegardless()
    defer { window.orderOut(nil) }
    #endif

    func check(_ js: String) async throws -> Bool {
        try await withCheckedThrowingContinuation { done in
            view.evaluateJavaScript(js) { value, error in
                if let error { done.resume(throwing: error) }
                else { done.resume(returning: (value as? Bool) == true) }
            }
        }
    }

    let port = try #require(ProcessInfo.processInfo.environment["CT_APP_TEST_PORT"].flatMap(UInt16.init))
    try #require(port > 1024 && port != 7420)
    let address = "http://127.0.0.1:\(port)"
    await hub.pair(address: address, code: code)
    try #require(hub.needsSave && !hub.paired && hub.pairingCode == code && store.value == nil)
    // The one-time code has been consumed. Only the local save can make this retry succeed.
    await hub.pair(address: address, code: code)
    #expect(!hub.needsSave && hub.pairingCode.isEmpty)
    try #require(hub.paired && hub.error == nil)
    #expect(store.value?.home?.url == address)
    func testRow() -> Row? {
        hub.list?.sections.flatMap(\.rows).first { $0.title == "Garden calendar" }
    }
    try await waitFor("Recognise the paired page") { hub.ready }
    #expect(try await check("""
        Object.isFrozen(window.crosstalkNative) &&
        Array.isArray(window.crosstalkNative.previews) &&
        Object.isFrozen(window.crosstalkNative.previews) &&
        window.crosstalkNative.previews.includes("png") && window.crosstalkNative.previews.includes("pdf") &&
        !window.crosstalkNative.previews.includes("sh") &&
        !('previews' in window.crosstalkNative.app) &&
        !('crosstalkNativeSession' in window) &&
        !localStorage.getItem('crosstalk.machines.v1') && !localStorage.getItem('crosstalk.conn.v1')
        """))
    do {
        try await waitFor("Receive the native list") { testRow() != nil }
    } catch {
        let showing = try await check("document.visibilityState === 'visible'")
        let draws = try await check("document.documentElement.dataset.nativeDraws?.includes('list')")
        let rows = hub.list?.sections.flatMap(\.rows).count ?? -1
        Issue.record("Page visible \(showing), list enabled \(draws), received bar \(hub.chrome != nil), rows \(rows)")
        throw error
    }
    hub.act(try #require(testRow()?.act))
    try await waitFor("Open the test chat") { hub.chrome?.screen.id == "room" && testRow()?.selected == true }
    try await waitFor("Fill in the composer") {
        try await check("""
            (() => {
              const box = document.querySelector('textarea[aria-label="Message"]');
              if (!box || box.disabled) return false;
              Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, 'ASK_RUN:make');
              box.dispatchEvent(new Event('input', { bubbles: true }));
              return true;
            })()
            """)
    }
    try await waitFor("Send a message to the fake agent") {
        try await check("""
            (() => {
              const button = document.querySelector('button[aria-label="Send"]:enabled');
              if (!button) return false;
              button.click();
              return true;
            })()
            """)
    }
    try await waitFor("See the fake approval") {
        try await check("!!document.querySelector('.a-actions button.primary:enabled')")
    }
    let machine = try #require(store.value?.home)
    guard machine.url == address else { throw WaitExpired(step: "Wrong test hub") }
    let room = try #require(testRow()?.room)
    let stream = NoteStream(machine: machine)
    defer { stream.stop() }
    var incoming: Note?
    var replay: Set<String>?
    stream.onReplay = { replay = $0 }
    var withdrawn = false
    // Connect after the prompt to test replay in addition to the normal ack path.
    stream.start { event in
        if let note = event.note, note.room == room, note.approvalID != nil {
            incoming = note
            return true
        }
        if event.t == "withdraw", let tag = event.tag, tag == incoming?.tag { withdrawn = true }
        return false
    }
    try await waitFor("Receive the replayed notification") { incoming != nil }
    let notification = try #require(incoming)
    try await waitFor("Close the replay on pong") { replay?.contains(notification.tag) == true }
    #expect(stream.connected)
    try await notification.route(machine: machine.url).perform(.approve, target: machine)
    try await waitFor("Withdraw the answered notification") { withdrawn }
    stream.stop()
    #expect(!stream.connected)
    replay = nil
    stream.start { _ in true }
    try await waitFor("Reconnect with the answered request absent") { replay?.contains(notification.tag) == false }
    try await waitFor("See the approval result") {
        try await check("[...document.querySelectorAll('.msg.agent')].some(m => m.textContent.includes('Decision: accept'))")
    }
    var shared: SharedResource?
    hub.onResource = { shared = $0 }
    try await waitFor("Send a file to the native share handler") {
        try await check("""
        (() => {
            window.crosstalkNative.post(JSON.stringify({
              t:"share",url:location.origin + "/api/chats/\(room)/export.md",name:"Garden.md"
            }));
            return true;
        })()
        """)
    }
    try await waitFor("Download the authenticated export") { shared != nil }
    let resource = try #require(shared)
    #expect(resource.url.isFileURL)
    #expect(resource.action == .share)
    #expect(try String(contentsOf: resource.url, encoding: .utf8).contains("Decision: accept"))
    resource.finish()
    #expect(!FileManager.default.fileExists(atPath: resource.url.path))
    func switchLink(_ state: String) async throws {
        let url = try #require(URL(string: address + "/__ct-fixture/" + state))
        let (_, response) = try await URLSession.shared.data(from: url)
        try #require((response as? HTTPURLResponse)?.statusCode == 204)
    }
    #expect(try await check("""
        (() => {
            window.testDocument = true;
            const box = document.querySelector('textarea[aria-label="Message"]');
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, 'Plant basil');
            box.dispatchEvent(new Event('input', { bubbles: true }));
            return true;
        })()
        """))
    let page = view.url
    try await switchLink("down")
    try await waitFor("A broken hub connection shows offline status") { hub.offline != nil }
    #expect(hub.ready && testRow()?.selected == true)
    #expect(try await check("window.testDocument && document.querySelector('textarea[aria-label=Message]').value === 'Plant basil'"))
    #expect(hub.cachedNames.contains("Garden calendar"))
    try await switchLink("up")
    try await waitFor("Automatically restore the hub connection") { hub.offline == nil && hub.ready }
    #expect(page == view.url)
    #expect(try await check("window.testDocument && document.querySelector('textarea[aria-label=Message]').value === 'Plant basil'"))
    #expect(hub.chrome?.screen.id == "room")
    var restart = URLRequest(url: URL(string: "http://127.0.0.1:8452/api/test/restart")!)
    restart.httpMethod = "POST"
    let (_, accepted) = try await URLSession.shared.data(for: restart)
    try #require((accepted as? HTTPURLResponse)?.statusCode == 202)
    try await waitFor("Reopen the page on the replacement web bundle") {
        (try? await check("document.documentElement.dataset.nativeRevision === '2' && !window.testDocument")) == true
    }
    try await waitFor("Restore the current chat and draft") {
        guard hub.ready, testRow()?.selected == true else { return false }
        return try await check("document.querySelector('textarea[aria-label=Message]')?.value === 'Plant basil'")
    }
    try await waitFor("The original message and response appear exactly once") {
        guard hub.ready, testRow()?.selected == true else { return false }
        return (try? await check("""
            document.querySelectorAll('.msg.human').length === 1 &&
              [...document.querySelectorAll('.msg.agent')].filter(m => m.textContent.includes('Decision: accept')).length === 1
            """)) == true
    }
    hub.act(try #require(hub.chrome?.back?.act))
    try await waitFor("A finished pop closes the page’s room") { testRow()?.selected == false }
    hub.go(room: room, homeLink: true)
    try await waitFor("Opening a notification follows its chat and computer") {
        testRow()?.selected == true && hub.selectedRoom == room && hub.selectedMachine == ""
    }
    // Exercise WebKit's directory-input change handler with the same nested FileList shape
    // as the system picker. The harness checks the actual file on the disposable hub too.
    #expect(try await check("""
        (() => {
            const picker = document.querySelector('input[aria-label="Choose a folder"][webkitdirectory]');
            if (!picker) return false;
            const transfer = new DataTransfer();
            transfer.items.add(new File(['Plant seeds'], 'basil.txt', {type:'text/plain'}));
            picker.files = transfer.files;
            Object.defineProperty(picker.files[0], 'webkitRelativePath', {value:'Garden/notes/basil.txt'});
            picker.dispatchEvent(new Event('change', {bubbles:true}));
            return true;
        })()
        """))
    try await waitFor("The folder is fully uploaded before it is removed") {
        try await check("""
            (() => {
                const remove = document.querySelector('button[aria-label="Remove folder Garden"]');
                if (!remove || !document.querySelector('.composer-files .upload-status.done')) return false;
                remove.click();
                return true;
            })()
            """)
    }
    let folder = URL.temporaryDirectory.appending(component: UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: folder) }
    let guide = folder.appending(component: "Basil guide.txt")
    try Data("Water the herbs.".utf8).write(to: guide)
    var dispatched: Bool?
    // Delay one actual handoff until after the native wait was interrupted.
    // The page still saves it, but the sender never observed the receipt.
    #expect(try await check("""
        (() => {
            const receive = window.crosstalkNativeReceive;
            window.crosstalkNativeReceive = raw => {
                if (JSON.parse(raw).t !== "compose") return receive(raw);
                if (!window.offeredDraft) {
                    window.offeredDraft = raw;
                    window.finishOffer = () => receive(raw);
                    return true;
                }
                window.sameOffer = raw === window.offeredDraft;
                return receive(raw);
            };
            return true;
        })()
        """))
    let draftID = UUID()
    hub.compose(text: "Add thyme", files: [guide], room: room, machine: "",
                handoff: DraftHandoff(id: draftID, stagedAt: folder)) { dispatched = $0 }
    try await waitFor("Interrupt the delivery before a receipt") { try await check("!!window.offeredDraft") }
    hub.cancelDraft(draftID)
    try await waitFor("Keep the unconfirmed draft") { dispatched != nil }
    #expect(dispatched == false)
    #expect(try await check("window.finishOffer(); true"))
    try await waitFor("Show the text and attachment without sending them") {
        try await check("""
            document.querySelector('textarea[aria-label=Message]')?.value.includes("Add thyme") &&
            !!document.querySelector('.composer-files button[aria-label="Remove Basil guide.txt"]')
        """)
    }
    // Construct a new handoff as the same staged share would after relaunch.
    dispatched = nil
    hub.compose(text: "Add thyme", files: [guide], room: room, machine: "",
                handoff: DraftHandoff(id: draftID, stagedAt: folder)) { dispatched = $0 }
    try await waitFor("Receive a matching receipt for the repeated offer") { dispatched != nil }
    #expect(dispatched == true)
    #expect(try await check("""
        window.sameOffer === true &&
        document.querySelector('textarea[aria-label=Message]').value.split("Add thyme").length === 2 &&
        document.querySelectorAll('.composer-files button[aria-label="Remove Basil guide.txt"]').length === 1
        """))
    // An unrelated success followed by a rejection must never delete the saved copy.
    #expect(try await check("""
        (() => {
            const receive = window.crosstalkNativeReceive;
            window.crosstalkNativeReceive = raw => {
                const request = JSON.parse(raw);
                if (request.t !== "compose") return receive(raw);
                window.crosstalkNative.post(JSON.stringify({t:"composed",id:"other",ok:true}));
                setTimeout(() => window.crosstalkNative.post(JSON.stringify({t:"composed",id:request.id,ok:false})), 250);
                return true; // Transport success alone must never release the native copy.
            };
            return true;
        })()
        """))
    dispatched = nil
    hub.compose(text: "Held for review", room: room, machine: "") { dispatched = $0 }
    try await waitFor("Retain a rejected draft") { dispatched != nil }
    #expect(dispatched == false)
    var forget: AlertRequest?
    hub.onAlert = { forget = $0 }
    store.refuseNext = true
    let change = """
        (() => {
            const peer = "https://garden.invalid";
            window.crosstalkNative.post(JSON.stringify({t:"session", machines:[
              {key:"", home:true, name:"Review device", url:location.origin, token:"example-only"},
              {key:peer, home:false, name:"Review device", url:peer, token:"example-only"}
            ]}));
            return true;
        })()
        """
    #expect(try await check(change))
    try await waitFor("The failed live Keychain save shows an alert") { forget?.title == "Couldn’t save changes to your computers" }
    #expect(hub.error == nil && hub.ready && store.value?.machines.count == 1)
    #expect(try await check(change))
    try await waitFor("Retry the same unsaved change") { store.value?.machines.count == 2 }
    hub.repair(true)
    #expect(hub.pairingAddress == address)
    await hub.pair(address: address + "/#unknown", code: "ABCD-EFGH")
    #expect(hub.error != nil && hub.pairingCode == "ABCD-EFGH")
    await hub.pair(address: address + "/#/settings/devices", code: code)
    #expect(hub.error?.contains("wrong or expired") == true && hub.pairingCode.isEmpty)
    await hub.pair(address: "https://changed.invalid", code: "ABCD-EFGH")
    try #require(forget?.title == "Change the home address?")
    #expect(forget?.body.contains("other saved sign-ins") == true)
    hub.reply(try #require(forget?.id), value: ["button":"cancel"])
    #expect(store.value?.home?.url == address && hub.pairingCode == "ABCD-EFGH")
    hub.repair(false)
    hub.requestForget()
    hub.reply(try #require(forget?.id), value: ["button":"cancel"])
    #expect(hub.paired && store.value != nil)
    hub.requestForget()
    hub.reply(try #require(forget?.id), value: ["button":"forget"])
    await profile.clearing?.value
    #expect(store.value == nil && !hub.paired)
    let records = await profile.data.dataRecords(ofTypes: [WKWebsiteDataTypeLocalStorage, WKWebsiteDataTypeIndexedDBDatabases])
    #expect(records.isEmpty)
}
