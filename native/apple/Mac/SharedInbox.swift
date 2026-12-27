import Foundation

/// A Share extension has no hub token and cannot choose where a message goes.
/// Only completed handoffs in this app's private group can be opened as drafts.
struct SharedInbox: Sendable {
    struct Draft: Sendable {
        let id: UUID
        let text: String
        let files: [URL]
        let directory: URL
    }

    static let signal = Notification.Name("app.crosstalk.share-arrived")
    static var configured: SharedInbox? {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "CTAppGroup") as? String,
              !group.isEmpty, !group.contains("$"),
              let groupURL = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else { return nil }
        return SharedInbox(root: groupURL.appending(component: "Incoming", directoryHint: .isDirectory))
    }

    let root: URL
    private var fm: FileManager { FileManager.default }

    private struct Contents: Codable {
        let text: String
        let names: [String]
    }

    static func validFile(_ url: URL) -> Bool {
        guard url.isFileURL, url.host == nil || url.host == "" || url.host == "localhost",
              let values = try? url.resourceValues(forKeys: [.isSymbolicLinkKey, .isRegularFileKey]) else { return false }
        return values.isRegularFile == true && values.isSymbolicLink == false
    }

    static func validSelection(_ url: URL) -> Bool {
        if validFile(url) { return true }
        guard url.isFileURL, url.host == nil || url.host == "" || url.host == "localhost",
              let values = try? url.resourceValues(forKeys: [.isSymbolicLinkKey, .isDirectoryKey, .isPackageKey]) else { return false }
        return values.isDirectory == true && values.isSymbolicLink == false && values.isPackage != true
    }

    static func selectionIssue(_ files: [URL], text: String) -> String? {
        guard files.count <= 10, text.utf16.count <= 100_000 else {
            return "Choose up to 10 files or folders, or a shorter text selection."
        }
        for file in files where !validSelection(file) {
            if file.isFileURL, (try? file.resourceValues(forKeys: [.isPackageKey]).isPackage) == true {
                return "Crosstalk can’t add an app or package. Make a ZIP of it first."
            }
            return "Choose regular files or folders you can open on this Mac."
        }
        return nil
    }

    private static func validName(_ name: String) -> Bool {
        !name.isEmpty && name != "." && name != ".." && name.utf8.count <= 255 &&
            !name.contains("/") && !name.contains("\\") && name.rangeOfCharacter(from: .controlCharacters) == nil
    }

    func begin() throws -> UUID {
        let id = UUID()
        try fm.createDirectory(at: folder(id), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        return id
    }

    private func folder(_ id: UUID) -> URL { root.appending(component: id.uuidString, directoryHint: .isDirectory) }

    // NSItemProvider's temporary URL expires when its callback returns. Copy inside that callback.
    func stage(_ url: URL, name: String, id: UUID, index: Int) throws -> String {
        guard Self.validName(name), Self.validFile(url), (0..<10).contains(index) else { throw CocoaError(.fileReadInvalidFileName) }
        let slot = folder(id).appending(component: String(index), directoryHint: .isDirectory)
        try fm.createDirectory(at: slot, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        let file = slot.appending(component: name)
        try fm.copyItem(at: url, to: file)
        try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        return name
    }

    func publish(_ id: UUID, text: String, names: [String]) throws {
        guard text.utf16.count <= 100_000, names.count <= 10, names.allSatisfy(Self.validName),
              !text.isEmpty || !names.isEmpty else { throw CocoaError(.fileWriteInvalidFileName) }
        let contents = try JSONEncoder().encode(Contents(text: text, names: names))
        let marker = folder(id).appending(component: "draft.json")
        try contents.write(to: marker, options: .atomic)
    }

    func pending() -> [Draft] {
        let paths = (try? fm.contentsOfDirectory(at: root, includingPropertiesForKeys: [.creationDateKey, .isDirectoryKey, .isSymbolicLinkKey])) ?? []
        return paths.compactMap { folder -> Draft? in
            guard let id = UUID(uuidString: folder.lastPathComponent), folder.lastPathComponent == id.uuidString,
                  let info = try? folder.resourceValues(forKeys: [.creationDateKey, .isDirectoryKey, .isSymbolicLinkKey]),
                  info.isDirectory == true, info.isSymbolicLink == false else { return nil }
            if let created = info.creationDate, created.timeIntervalSinceNow < -86400,
               !fm.fileExists(atPath: folder.appending(component: "draft.json").path) {
                discard(id)
                return nil
            }
            let marker = folder.appending(component: "draft.json")
            guard Self.validFile(marker), let data = try? Data(contentsOf: marker),
                  let entry = try? JSONDecoder().decode(Contents.self, from: data),
                  entry.text.utf16.count <= 100_000, entry.names.count <= 10 else { return nil }
            var files = [URL]()
            for (i, name) in entry.names.enumerated() {
                guard Self.validName(name) else { return nil }
                let file = folder.appending(component: String(i), directoryHint: .isDirectory).appending(component: name)
                guard Self.validFile(file), file.resolvingSymlinksInPath().path.hasPrefix(folder.resolvingSymlinksInPath().path + "/")
                else { return nil }
                files.append(file)
            }
            return Draft(id: id, text: entry.text, files: files, directory: folder)
        }
    }

    func discard(_ id: UUID) { try? fm.removeItem(at: folder(id)) }
}
