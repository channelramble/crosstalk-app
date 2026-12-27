import Foundation

/// Shared by the extensions and the app. An app group is only available in provisioned builds.
/// Each item becomes visible after its metadata and all file copies are complete.
enum SharedInbox {
    static var group: URL? {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "CTAppGroup") as? String,
              !group.isEmpty, !group.contains("$") else { return nil }
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?
            .appending(component: "Crosstalk")
    }
    // Siri and Shortcuts launch the app directly. They don't need an extension container.
    static var mailbox: URL? {
        let directory = (group ?? URL.applicationSupportDirectory).appending(component: "Drafts")
        return directory
    }

    struct Draft: Codable, Sendable {
        let id: UUID
        var text: String
        var names: [String]
        var newChat: Bool
        var directory: URL? { mailbox?.appending(component: id.uuidString) }
        var files: [URL] {
            guard let directory else { return [] }
            return names.compactMap { name in
                guard !name.isEmpty, !name.hasPrefix("."), !name.contains("/"), !name.contains("\\") else { return nil }
                return directory.appending(component: name)
            }
        }
        init(text: String = "", newChat: Bool = false) throws {
            self.id = UUID()
            self.text = text
            names = []
            self.newChat = newChat
            guard let directory else { throw CocoaError(.fileNoSuchFile) }
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                                    attributes: [.protectionKey: FileProtectionType.complete])
        }
        func finish() throws {
            guard let directory, newChat || !text.isEmpty || !names.isEmpty else { throw CocoaError(.fileReadUnknown) }
            var folder = directory
            var metadata = URLResourceValues()
            metadata.isExcludedFromBackup = true
            try folder.setResourceValues(metadata)
            let data = try JSONEncoder().encode(self)
            try data.write(to: directory.appending(component: ".draft"), options: [.atomic, .completeFileProtection])
        }
        func remove() {
            if let directory { try? FileManager.default.removeItem(at: directory) }
        }
        mutating func attach(_ file: URL) throws {
            guard let directory, file.isFileURL else { throw CocoaError(.fileNoSuchFile) }
            let name = file.lastPathComponent
            let source = try file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
            guard source.isRegularFile == true, source.isSymbolicLink != true,
                  !name.hasPrefix("."), !name.contains("\\") else { throw CocoaError(.fileReadUnsupportedScheme) }
            let safe = names.contains(name) ? String(names.count + 1) + "-" + name : name
            let copy = directory.appending(component: safe)
            try FileManager.default.copyItem(at: file, to: copy)
            try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: copy.path)
            names.append(safe)
        }
    }

    static func pending() -> [Draft] {
        guard let mailbox, let directories = try? FileManager.default.contentsOfDirectory(at: mailbox,
                        includingPropertiesForKeys: [.isSymbolicLinkKey, .creationDateKey]) else { return [] }
        return directories.compactMap { directory in
            guard let id = UUID(uuidString: directory.lastPathComponent),
                  let attributes = try? directory.resourceValues(forKeys: [.isSymbolicLinkKey, .creationDateKey]),
                  attributes.isSymbolicLink == false else { return nil }
            if let date = attributes.creationDate, date.timeIntervalSinceNow < -86400,
               !FileManager.default.fileExists(atPath: directory.appending(component: ".draft").path) {
                try? FileManager.default.removeItem(at: directory)
                return nil
            }
            guard let data = try? Data(contentsOf: directory.appending(component: ".draft")),
                  let item = try? JSONDecoder().decode(Draft.self, from: data), item.id == id,
                  item.names.count == item.files.count else { return nil }
            return item
        }
    }
}
