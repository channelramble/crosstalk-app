import AVFoundation
import SwiftUI
import VisionKit

struct PairCode: View {
    let receive: (URL) -> Void
    @State private var scanning = false
    @State private var unavailable = false
    @State private var scanned: URL?

    var body: some View {
        Button {
            Task {
                let allowed = await AVCaptureDevice.requestAccess(for: .video)
                if allowed && DataScannerViewController.isSupported && DataScannerViewController.isAvailable {
                    scanning = true
                } else { unavailable = true }
            }
        } label: { Label("Scan pairing code", systemImage: "qrcode.viewfinder") }
        .sheet(isPresented: $scanning, onDismiss: {
            if let scanned { receive(scanned); self.scanned = nil }
        }) {
            NavigationStack {
                Scanner { url in scanned = url; scanning = false }
                    unavailable: { unavailable = true; scanning = false }
                    .navigationTitle("Scan pairing code")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { scanning = false } }
                    }
            }
        }
        .alert("Camera unavailable", isPresented: $unavailable) {
            Button("OK", role: .cancel) {}
        } message: {
            Text("Allow camera access in Settings or paste the pairing link from your computer.")
        }
    }

    private struct Scanner: UIViewControllerRepresentable {
        let receive: (URL) -> Void
        let unavailable: () -> Void

        final class Delegate: NSObject, DataScannerViewControllerDelegate {
            let parent: Scanner
            var finished = false
            init(_ parent: Scanner) { self.parent = parent }

            func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem],
                             allItems: [RecognizedItem]) {
                guard !finished else { return }
                for item in addedItems {
                    guard case .barcode(let code) = item else { continue }
                    finished = true
                    dataScanner.stopScanning()
                    if let value = code.payloadStringValue, value.contains("#pair="), let url = URL(string: value) {
                        parent.receive(url)
                    }
                    else { parent.receive(URL(string: "crosstalk://pair")!) }
                    return
                }
            }
        }

        func makeCoordinator() -> Delegate { Delegate(self) }
        func makeUIViewController(context: Context) -> DataScannerViewController {
            let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])],
                                                    qualityLevel: .balanced, recognizesMultipleItems: false)
            scanner.delegate = context.coordinator
            Task { @MainActor in
                do { try scanner.startScanning() } catch { unavailable() }
            }
            return scanner
        }
        func updateUIViewController(_ controller: DataScannerViewController, context: Context) {}
        static func dismantleUIViewController(_ controller: DataScannerViewController, coordinator: Delegate) {
            controller.stopScanning()
        }
    }
}
