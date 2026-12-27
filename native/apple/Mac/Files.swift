import AppKit
import CrosstalkKit
import QuickLookUI
import UniformTypeIdentifiers
import SwiftUI

struct MacPreview: View {
    let item: SharedResource
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack {
            HStack {
                Text(item.url.lastPathComponent).font(.headline).lineLimit(1)
                Spacer()
                Button("Done") { dismiss() }.keyboardShortcut(.defaultAction)
            }
            QuickLook(url: item.url).accessibilityLabel("Preview of " + item.url.lastPathComponent)
        }
        .padding()
        .onKeyPress(.space) { dismiss(); return .handled }
        .onExitCommand { dismiss() }
        .frame(minWidth: 520, idealWidth: 720, minHeight: 380, idealHeight: 540)
    }

    private struct QuickLook: NSViewRepresentable {
        let url: URL
        func makeNSView(context: Context) -> QLPreviewView {
            let preview = QLPreviewView(frame: .zero, style: .normal)!
            preview.shouldCloseWithWindow = true
            preview.previewItem = url as NSURL
            return preview
        }
        func updateNSView(_ view: QLPreviewView, context: Context) {}
    }
}

@MainActor final class MacFiles: NSObject, ObservableObject, @preconcurrency NSSharingServicePickerDelegate, NSSharingServiceDelegate {
    @Published var preview: SharedResource?
    private var pending: SharedResource?
    private var picker: NSSharingServicePicker?

    func present(_ item: SharedResource, in hub: Hub) {
        guard pending == nil, preview == nil, let window = hub.webView.window else { item.finish(); return }
        switch item.action {
        case .preview: preview = item
        case .share:
            pending = item
            let picker = NSSharingServicePicker(items: [item.url])
            self.picker = picker
            picker.delegate = self
            let source = hub.webView
            picker.show(relativeTo: NSRect(x: source.bounds.midX, y: source.bounds.midY, width: 1, height: 1),
                        of: source, preferredEdge: .minY)
        case .save:
            pending = item
            let panel = NSSavePanel()
            panel.nameFieldStringValue = item.url.lastPathComponent
            if item.isMacUpdate {
                panel.prompt = "Save and Open"
                panel.allowedContentTypes = [.zip]
                panel.allowsOtherFileTypes = false
            }
            panel.canCreateDirectories = true
            panel.beginSheetModal(for: window) { [weak self] result in
                defer { self?.finish() }
                guard result == .OK, let destination = panel.url, hub.paired, self?.pending === item else { return }
                do {
                    let manager = FileManager.default
                    let temporary = try manager.url(for: .itemReplacementDirectory, in: .userDomainMask,
                                                    appropriateFor: destination, create: true)
                    defer { try? manager.removeItem(at: temporary) }
                    let staged = temporary.appending(component: destination.lastPathComponent)
                    try manager.copyItem(at: item.url, to: staged)
                    if manager.fileExists(atPath: destination.path) {
                        // Preserve the downloaded file's quarantine metadata on replacement.
                        _ = try manager.replaceItemAt(destination, withItemAt: staged, options: .usingNewMetadataOnly)
                    } else {
                        try manager.moveItem(at: staged, to: destination)
                    }
                    if item.isMacUpdate {
                        let verified = item.matchesUpdate(destination)
                        if !verified || !NSWorkspace.shared.open(destination) {
                            let failure = NSAlert()
                            failure.messageText = verified ? "Update saved but couldn’t open" : "Saved update failed verification"
                            failure.informativeText = verified ? "Open the saved ZIP in Finder to unpack it." :
                                "Don’t open this copy. Download the update again."
                            failure.beginSheetModal(for: window)
                        }
                    }
                } catch {
                    let failure = NSAlert()
                    failure.messageText = "Couldn’t save this file"
                    failure.informativeText = "Choose a writable folder and try again."
                    failure.beginSheetModal(for: window)
                }
            }
        }
    }

    func finish() {
        pending?.finish()
        pending = nil
        picker = nil
        preview?.finish()
        preview = nil
    }

    func sharingServicePicker(_ sharingServicePicker: NSSharingServicePicker, didChoose service: NSSharingService?) {
        if service == nil { finish() }
    }
    func sharingServicePicker(_ sharingServicePicker: NSSharingServicePicker,
                              delegateFor sharingService: NSSharingService) -> (any NSSharingServiceDelegate)? { self }
    func sharingService(_ sharingService: NSSharingService, didShareItems items: [Any]) { finish() }
    func sharingService(_ sharingService: NSSharingService, didFailToShareItems items: [Any], error: any Error) { finish() }
}
