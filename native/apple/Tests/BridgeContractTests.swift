import Foundation
import Testing
@testable import CrosstalkKit

@Test func webThemeRoomFollowsOnlyTheActiveConnection() throws {
    var selection = ActiveConnection()
    func update(_ json: String) throws {
        guard case .connection(let event) = try PageMessage.decode(json) else {
            Issue.record("Expected a connection event")
            return
        }
        selection.update(event)
    }
    func room() -> String? {
        selection.selectedRoom(row: "prior", machine: "", fragment: "/room/stale/home")
    }

    try update(#"{"t":"connection","machine":"","name":"Studio","state":"closed","active":true,"room":"garden"}"#)
    #expect(room() == "garden")
    try update(#"{"t":"connection","machine":"other","name":"Kitchen","state":"open","active":false,"room":"herbs"}"#)
    #expect(room() == "garden" && selection.current?.machine == "")
    try update(#"{"t":"connection","machine":"other","name":"Kitchen","state":"open","active":true,"room":"herbs"}"#)
    #expect(room() == "herbs" && selection.current?.machine == "other")
    try update(#"{"t":"connection","machine":"other","name":"Kitchen","state":"open","active":true}"#)
    #expect(room() == nil)
    try update(#"{"t":"connection","machine":"","name":"Studio","state":"open","active":true,"room":"../other"}"#)
    #expect(room() == nil)

    selection = ActiveConnection()
    try update(#"{"t":"connection","machine":"","name":"Studio","state":"open","active":true}"#)
    #expect(room() == "prior")
    #expect(selection.selectedRoom(row: "herbs", machine: "other", fragment: nil) == nil)
    #expect(selection.selectedRoom(row: nil, machine: nil, fragment: "/room/garden/home") == "garden")
    #expect(selection.selectedRoom(row: nil, machine: nil, fragment: "/room/garden/other") == nil)
}

@Test func modalRoomIgnoresInteractiveBackUntilTheSheetCloses() {
    var route = PhoneNavigation()
    route.sync(screen: "room", modal: false, selected: nil, back: "show-list")
    route.sync(screen: "room", modal: true, selected: nil, back: "close-sheet")
    #expect(route.finishPop(cancelled: false) == nil)
    #expect(route.pushed)
    route.sync(screen: "room", modal: false, selected: nil, back: "show-list")
    #expect(route.finishPop(cancelled: false) == "show-list")
}

@Test func previewExtensionsUseTheActualFilePolicy() {
    for ext in FileRequest.previews {
        let file = FileRequest(url: "", name: "Garden." + ext.uppercased())
        #expect(file.canPreview)
    }
    for ext in ["sh", "command", "url", "app", "html", "exe"] {
        #expect(!FileRequest.previews.contains(ext))
        #expect(!FileRequest(url: "", name: "Garden." + ext).canPreview)
    }
}

@MainActor @Test func retryPreservesOnlyTheOriginalHandoffAndDestination() throws {
    let location = URL.temporaryDirectory.appending(component: UUID().uuidString)
    try FileManager.default.createDirectory(at: location, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: location) }
    let id = UUID()
    let source = Session.Machine(key: "", name: "Studio", url: "https://studio.invalid", token: "sample", home: true)
    let other = Session.Machine(key: "", name: "Kitchen", url: "https://kitchen.invalid", token: "sample", home: true)
    let file = UploadedFile(name: "guide.txt", url: "/api/rooms/garden/uploads/guide.txt", folder: false)
    let guide = location.appending(component: "guide.txt")
    let second = location.appending(component: "other.txt")
    try Data("A".utf8).write(to: guide)
    try Data("B".utf8).write(to: second)
    let first = DraftHandoff(id: id, stagedAt: location)
    try first.remember([file], on: source, room: "garden", sources: [guide])
    let stored = try String(contentsOf: location.appending(component: ".uploaded"), encoding: .utf8)
    #expect(!stored.contains(source.token) && !stored.contains(location.lastPathComponent))
    let retry = DraftHandoff(id: id, stagedAt: location)
    #expect(retry.uploads(on: source, room: "garden", sources: [guide])?.first?.url == file.url)
    #expect(retry.uploads(on: other, room: "garden", sources: [guide]) == nil)
    #expect(retry.uploads(on: source, room: "other", sources: [guide]) == nil)
    #expect(retry.uploads(on: source, room: "garden", sources: [guide, second]) == nil)
    #expect(DraftHandoff(stagedAt: location).uploads(on: source, room: "garden", sources: [guide]) == nil)
    var differentPairing = source
    differentPairing.token = "new-pairing"
    #expect(retry.uploads(on: differentPairing, room: "garden", sources: [guide]) == nil)
    #expect(retry.uploads(on: source, room: "garden", sources: [second]) == nil)
    try Data("Updated".utf8).write(to: guide)
    #expect(retry.uploads(on: source, room: "garden", sources: [guide]) == nil)
    let original = try first.messageID(for: ["room": "garden", "text": "Basil"])
    #expect(try retry.messageID(for: ["text": "Basil", "room": "garden"]) == original)
    #expect(try retry.messageID(for: ["text": "Mint", "room": "garden"]) != original)
    #expect(try retry.messageID(for: ["text": "Basil", "room": "other"]) != original)
    #expect(try DraftHandoff().messageID(for: ["text": "Basil", "room": "garden"]) != original)
}
