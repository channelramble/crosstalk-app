import Foundation

/// Standalone Swift 6 executable. Test handoffs never consult the app group or a live computer.
@main struct MacPolicyTests {
    static func main() throws {
        let fm = FileManager.default
        let directory = fm.temporaryDirectory.appending(component: UUID().uuidString, directoryHint: .isDirectory)
        defer { try? fm.removeItem(at: directory) }
        try fm.createDirectory(at: directory, withIntermediateDirectories: false)
        let inbox = SharedInbox(root: directory.appending(component: "incoming", directoryHint: .isDirectory))
        let source = directory.appending(component: "test.txt")
        let sample = Data("seed packet".utf8)
        try sample.write(to: source)
        let link = directory.appending(component: "linked")
        try fm.createSymbolicLink(at: link, withDestinationURL: source)
        precondition(!SharedInbox.validFile(link))
        precondition(!SharedInbox.validFile(directory))
        precondition(!SharedInbox.validFile(URL(string: "https://example.invalid/test")!))
        let package = directory.appending(component: "Example.app", directoryHint: .isDirectory)
        try fm.createDirectory(at: package, withIntermediateDirectories: false)
        precondition(SharedInbox.selectionIssue([package], text: "")?.contains("ZIP") == true)
        precondition(SharedInbox.selectionIssue([source, directory], text: "") == nil)
        precondition(SharedInbox.selectionIssue([link], text: "")?.contains("regular files") == true)
        precondition(SharedInbox.selectionIssue(Array(repeating: source, count: 11), text: "")?.contains("10 files") == true)
        let id = try inbox.begin()
        for name in ["", "../test", ".", "..", "/test", "a\\b", "\ntest", String(repeating: "a", count: 256)] {
            precondition((try? inbox.stage(source, name: name, id: id, index: 0)) == nil)
        }
        precondition((try? inbox.stage(link, name: "name", id: id, index: 0)) == nil)
        precondition((try? inbox.stage(source, name: "name", id: id, index: 10)) == nil)
        let names = try [0, 1].map { try inbox.stage(source, name: "seed.txt", id: id, index: $0) }
        precondition(inbox.pending().isEmpty, "Unpublished draft")
        try inbox.publish(id, text: "Plant these", names: names)
        let items = inbox.pending()
        precondition(items.count == 1 && items[0].id == id && items[0].text == "Plant these")
        let files = items[0].files
        precondition(files.count == 2 && files[0] != files[1])
        for file in files {
            let bytes = try Data(contentsOf: file)
            precondition(bytes == sample)
        }
        try fm.removeItem(at: files[0])
        try fm.createSymbolicLink(at: files[0], withDestinationURL: source)
        precondition(inbox.pending().isEmpty, "Symlink in shared storage")
        inbox.discard(id)
        precondition(inbox.pending().isEmpty && fm.fileExists(atPath: source.path))
        let text = try inbox.begin()
        precondition((try? inbox.publish(text, text: "", names: [])) == nil)
        precondition((try? inbox.publish(text, text: String(repeating: "a", count: 100_001), names: [])) == nil)
        precondition((try? inbox.publish(text, text: "Test", names: Array(repeating: "file", count: 11))) == nil)
        try inbox.publish(text, text: "A short question", names: [])
        precondition(inbox.pending().first?.text == "A short question")
        inbox.discard(text)
        precondition(inbox.pending().isEmpty)
        print("Mac shared inbox: passed")
        let chat = ChatTarget(room: "garden", machine: "https://example.invalid")
        let otherMachine = ChatTarget(room: "garden", machine: "")
        let otherRoom = ChatTarget(room: "trip", machine: chat.machine)
        precondition(chat.bookmark == ChatTarget(room: chat.room, machine: chat.machine).bookmark)
        precondition(Set([chat, otherMachine, otherRoom].map(\.bookmark)).count == 3)
        precondition(!chat.bookmark.contains(chat.room) && !chat.bookmark.contains(chat.machine))
        print("Mac restoration bookmarks: passed")
        precondition(LocalHub.isCrosstalk(Data(#"{"name":"crosstalk","ok":true,"version":"example"}"#.utf8)))
        for bad in ["", "{}", #"{"name":"different","ok":true}"#, #"{"name":"crosstalk","ok":false}"#, #"{"name":"crosstalk","ok":1}"#] {
            precondition(!LocalHub.isCrosstalk(Data(bad.utf8)))
        }
        print("Mac local discovery response: passed")
    }
}
