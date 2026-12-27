import UIKit
import UniformTypeIdentifiers

/// Copy only data explicitly selected in the share sheet. The full app asks which chat should receive it.
final class ShareController: UIViewController {
    private let label = UILabel()
    private let finish = UIButton(type: .system)
    private var draft: SharedInbox.Draft?

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let title = UILabel()
        title.text = "Share to Crosstalk"
        title.font = .preferredFont(forTextStyle: .title2)
        title.adjustsFontForContentSizeCategory = true
        label.text = "Preparing your draft…"
        label.font = .preferredFont(forTextStyle: .body)
        label.adjustsFontForContentSizeCategory = true
        label.numberOfLines = 0
        finish.configuration = .filled()
        finish.setTitle("Save Draft", for: .normal)
        finish.isEnabled = false
        finish.addAction(UIAction { [weak self] _ in self?.save() }, for: .touchUpInside)
        let cancel = UIButton(type: .system)
        cancel.setTitle("Cancel", for: .normal)
        cancel.addAction(UIAction { [weak self] _ in
            self?.draft?.remove()
            self?.extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
        }, for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [title, label, finish, cancel])
        stack.axis = .vertical
        stack.spacing = 18
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor),
            stack.centerYAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerYAnchor)
        ])
        Task { await load() }
    }

    private func load() async {
        guard SharedInbox.group != nil else {
            label.text = "Sharing isn’t available in this version. Open Crosstalk and attach the items there."
            return
        }
        let items = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
        do {
            var draft = try SharedInbox.Draft()
            self.draft = draft
            for item in items {
                if item.hasItemConformingToTypeIdentifier(UTType.url.identifier) && !item.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier),
                   let url = await readURL(item), !url.isFileURL {
                    draft.text += url.absoluteString + "\n"
                } else if item.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                          !item.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier),
                          let text = await readText(item) {
                    draft.text += text + "\n"
                } else if let type = item.registeredTypeIdentifiers.first {
                    let staged = draft
                    draft = try await withCheckedThrowingContinuation { continuation in
                        item.loadFileRepresentation(forTypeIdentifier: type) { url, _ in
                            do {
                                guard let url else { throw CocoaError(.fileReadUnknown) }
                                var result = staged
                                try result.attach(url)
                                continuation.resume(returning: result)
                            } catch { continuation.resume(throwing: error) }
                        }
                    }
                } else { throw CocoaError(.fileReadUnknown) }
            }
            self.draft = draft
            label.text = "After saving, open Crosstalk to choose a conversation. Nothing is sent until you tap Send."
            finish.isEnabled = !draft.text.isEmpty || !draft.names.isEmpty
        } catch {
            draft?.remove()
            label.text = "One of these items couldn’t be copied. Try sharing it from Files."
        }
    }

    private func readURL(_ item: NSItemProvider) async -> URL? {
        await withCheckedContinuation { continuation in
            _ = item.loadObject(ofClass: URL.self) { value, _ in continuation.resume(returning: value) }
        }
    }

    private func readText(_ item: NSItemProvider) async -> String? {
        await withCheckedContinuation { continuation in
            _ = item.loadObject(ofClass: String.self) { value, _ in continuation.resume(returning: value) }
        }
    }

    private func save() {
        do {
            try draft?.finish()
            extensionContext?.completeRequest(returningItems: nil)
        } catch { label.text = "Couldn’t save your draft. Check the available storage and try again." }
    }
}
