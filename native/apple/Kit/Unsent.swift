import Foundation

/// Notification replies that couldn't reach their computer. Never automatically resubmit.
struct Unsent: Codable, Sendable {
    let id: UUID
    let route: NoteRoute
    let text: String
}

@MainActor struct ReplyStore {
    let directory: URL
    static let app = ReplyStore(directory: URL.applicationSupportDirectory
        .appending(component: Bundle.main.bundleIdentifier ?? "app.crosstalk")
        .appending(component: "Unsent"))

    func save(_ value: Unsent) throws {
        let manager = FileManager.default
        var directory = self.directory
        try manager.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        var metadata = URLResourceValues()
        metadata.isExcludedFromBackup = true
        try directory.setResourceValues(metadata)
        let file = directory.appending(component: value.id.uuidString)
        #if os(iOS)
        try JSONEncoder().encode(value).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try JSONEncoder().encode(value).write(to: file, options: .atomic)
        try manager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        #endif
    }

    // Keep a private backup across suspension and termination. Only a confirmed
    // HTTP response removes it. A later launch offers it for review, never resends.
    func deliver(_ draft: Unsent?, perform: () async throws -> Void) async throws {
        if let draft { try save(draft) }
        try await perform()
        if let draft { remove(draft.id) }
    }

    func pending() -> [Unsent] {
        let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        return files.compactMap { file in
            guard let id = UUID(uuidString: file.lastPathComponent), let data = try? Data(contentsOf: file),
                  let reply = try? JSONDecoder().decode(Unsent.self, from: data), reply.id == id else { return nil }
            return reply
        }
    }

    func remove(_ id: UUID) { try? FileManager.default.removeItem(at: directory.appending(component: id.uuidString)) }
    func clear() { try? FileManager.default.removeItem(at: directory) }
}
