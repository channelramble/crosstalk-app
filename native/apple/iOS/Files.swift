import CrosstalkKit
import QuickLook
import SwiftUI
import UIKit

struct ResourceSheet: UIViewControllerRepresentable {
    let item: SharedResource

    @MainActor final class Source: NSObject, QLPreviewControllerDataSource {
        let url: URL
        init(url: URL) { self.url = url }
        @objc func close(_ sender: UIBarButtonItem) { dismiss?() }
        var dismiss: (() -> Void)?
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { url as NSURL }
    }

    func makeCoordinator() -> Source { Source(url: item.url) }
    func makeUIViewController(context: Context) -> UIViewController {
        switch item.action {
        case .save: return UIDocumentPickerViewController(forExporting: [item.url], asCopy: true)
        case .share: return UIActivityViewController(activityItems: [item.url], applicationActivities: nil)
        case .preview:
            let preview = QLPreviewController()
            preview.dataSource = context.coordinator
            let navigation = UINavigationController(rootViewController: preview)
            context.coordinator.dismiss = { [weak navigation] in navigation?.dismiss(animated: true) }
            preview.navigationItem.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem: .done,
                                                                       target: context.coordinator,
                                                                       action: #selector(Source.close(_:)))
            return navigation
        }
    }

    func updateUIViewController(_ view: UIViewController, context: Context) {}
}
