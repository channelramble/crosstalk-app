@preconcurrency import AppKit
import UniformTypeIdentifiers

/// The extension can stage a draft but only the main app has access to a paired computer.
@MainActor final class ShareController: NSViewController {
    private let status = NSTextField(wrappingLabelWithString: "")
    private let button = NSButton(title: "Add to Crosstalk", target: nil, action: nil)
    private var finished = false
    private var cancelled = false

    override func loadView() {
        let title = NSTextField(labelWithString: "Share with Crosstalk")
        title.font = .preferredFont(forTextStyle: .headline)
        status.stringValue = "Choose a chat and review your draft in Crosstalk before sending."
        button.target = self
        button.action = #selector(add)
        button.keyEquivalent = "\r"
        let cancel = NSButton(title: "Cancel", target: self, action: #selector(close))
        cancel.keyEquivalent = "\u{1b}"
        let row = NSStackView(views: [cancel, button])
        let content = NSStackView(views: [title, status, row])
        content.orientation = .vertical
        content.alignment = .leading
        content.spacing = 14
        content.edgeInsets = .init(top: 20, left: 20, bottom: 20, right: 20)
        status.preferredMaxLayoutWidth = 340
        view = content
        preferredContentSize = NSSize(width: 390, height: 166)
        if SharedInbox.configured == nil {
            status.stringValue = "Sharing isn’t available in this version. Use Services → Add to Crosstalk, or drag the file onto the Dock icon."
            button.isEnabled = false
        }
    }

    @objc private func close() {
        if finished { extensionContext?.completeRequest(returningItems: nil) }
        else {
            cancelled = true
            extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
        }
    }

    @objc private func add() {
        guard !finished else { close(); return }
        guard let inbox = SharedInbox.configured else { return }
        button.isEnabled = false
        status.stringValue = "Preparing the draft…"
        Task {
            do {
                let id = try inbox.begin()
                do {
                    var words = [String]()
                    var files = [String]()
                    for item in extensionContext?.inputItems as? [NSExtensionItem] ?? [] {
                        if let title = item.attributedContentText?.string, !title.isEmpty { words.append(title) }
                        for provider in item.attachments ?? [] {
                            if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                               !provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                                if let url = try await object(provider, type: NSURL.self), let link = url.absoluteString { words.append(link) }
                            } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                                      !provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier),
                                      let text = try await object(provider, type: NSString.self) {
                                if !words.contains(text as String) { words.append(text as String) }
                            } else {
                                files.append(try await stage(provider, in: inbox, id: id, index: files.count))
                            }
                        }
                    }
                    guard !cancelled else { inbox.discard(id); return }
                    try inbox.publish(id, text: words.joined(separator: "\n"), names: files)
                } catch { inbox.discard(id); throw error }
                DistributedNotificationCenter.default().postNotificationName(SharedInbox.signal, object: nil, userInfo: nil, deliverImmediately: true)
                finished = true
                status.stringValue = "Draft ready. Open Crosstalk to choose a chat."
                button.title = "Done"
                if let url = URL(string: "crosstalk://inbox") { _ = await extensionContext?.open(url) }
            } catch {
                status.stringValue = "Couldn’t prepare this draft. Try a smaller selection or drag the files onto Crosstalk."
            }
            button.isEnabled = true
        }
    }

    private func object<T: NSObject & NSItemProviderReading>(_ provider: NSItemProvider, type: T.Type) async throws -> T? {
        try await withCheckedThrowingContinuation { done in
            provider.loadObject(ofClass: type) { item, error in
                if let error { done.resume(throwing: error) }
                else { done.resume(returning: item as? T) }
            }
        }
    }

    private func stage(_ provider: NSItemProvider, in inbox: SharedInbox, id: UUID, index: Int) async throws -> String {
        let type = provider.registeredTypeIdentifiers.first { $0 != UTType.fileURL.identifier && UTType($0)?.conforms(to: .data) == true }
        let name = provider.suggestedName
        return try await withCheckedThrowingContinuation { done in
            let copy: @Sendable (URL?, Error?) -> Void = { source, error in
                do {
                    guard let source else { throw error ?? CocoaError(.fileNoSuchFile) }
                    let access = source.startAccessingSecurityScopedResource()
                    defer { if access { source.stopAccessingSecurityScopedResource() } }
                    try done.resume(returning: inbox.stage(source, name: name ?? source.lastPathComponent, id: id, index: index))
                } catch { done.resume(throwing: error) }
            }
            if let type {
                provider.loadFileRepresentation(forTypeIdentifier: type, completionHandler: copy)
            } else {
                provider.loadObject(ofClass: NSURL.self) { value, error in copy(value as? URL, error) }
            }
        }
    }
}
