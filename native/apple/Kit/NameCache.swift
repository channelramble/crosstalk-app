import CryptoKit
import Foundation

/// Only chat names are retained. A machine’s origin and credentials never appear in the file.
@MainActor final class NameCache {
    private let file: URL?
    private var names: [String: [String]] = [:]

    init(persist: Bool) {
        guard persist, let bundle = Bundle.main.bundleIdentifier else { file = nil; return }
        let directory = URL.applicationSupportDirectory.appending(component: bundle)
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        let url = directory.appending(component: "Recent Chats.json")
        file = url
        if let data = try? Data(contentsOf: url), let values = try? JSONDecoder().decode([String: [String]].self, from: data) {
            names = values
        }
    }

    private func key(_ url: String) -> String { Data(SHA256.hash(data: Data(url.utf8))).base64EncodedString() }
    private func labelKey(_ url: String) -> String { "name:" + key(url) }

    func label(_ url: String) -> String {
        if let label = names[labelKey(url)]?.first { return label }
        // Don't turn a bare address, or the name of this phone, into a computer name.
        guard let host = Origin(url)?.host, !host.contains(":"), host != "localhost",
              let first = host.split(separator: ".").first, first.contains(where: { $0.isLetter })
        else { return "your computer" }
        return first.prefix(1).uppercased() + first.dropFirst()
    }

    func remember(_ name: String, for url: String) {
        let value = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
        guard !value.isEmpty, value != url, value != Origin(url)?.host,
              !value.contains("://"), names[labelKey(url)] != [value] else { return }
        names[labelKey(url)] = [value]
        persist()
    }

    func read(_ url: String) -> [String] { names[key(url)] ?? [] }
    func write(_ value: [String], for url: String) {
        names[key(url)] = value
        persist()
    }

    func retain(_ machines: [String]) {
        let keep = Set(machines.map(key) + machines.map(labelKey))
        names = names.filter { keep.contains($0.key) }
        persist()
    }

    func clear() {
        names.removeAll()
        if let file { try? FileManager.default.removeItem(at: file) }
    }

    private func persist() {
        guard var file, let data = try? JSONEncoder().encode(names) else { return }
        #if os(iOS)
        try? data.write(to: file, options: [.atomic, .completeFileProtectionUnlessOpen])
        #else
        try? data.write(to: file, options: [.atomic])
        #endif
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        var options = URLResourceValues()
        options.isExcludedFromBackup = true
        try? file.setResourceValues(options)
    }
}
