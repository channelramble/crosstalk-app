#if CT_PREVIEW
import AppKit
import CrosstalkKit
import ScreenCaptureKit

/// ScreenCaptureKit can select only this process's window. Other windows and displays are out of scope.
@MainActor enum WindowPicture {
    enum Failure: Error { case unavailable, empty }

    static func capture(_ hub: Hub, to file: URL) async throws {
        guard let window = hub.webView.window else { throw Failure.unavailable }
        window.orderFrontRegardless()
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
        window.makeMain()
        for _ in 0..<8 {
            if NSApp.isActive && window.isKeyWindow { break }
            try await Task.sleep(for: .milliseconds(100))
            NSApp.activate()
            window.makeKeyAndOrderFront(nil)
        }
        guard window.isVisible else { throw Failure.unavailable }
        #if CT_PREVIEW
        if !NSApp.isActive || !window.isKeyWindow {
            try Data().write(to: file.deletingLastPathComponent().appendingPathComponent("inactive"))
        }
        #endif
        try await Task.sleep(for: .milliseconds(300))
        let own = try await SCShareableContent.currentProcess
        guard let source = own.windows.first(where: {
            $0.windowID == CGWindowID(window.windowNumber) && $0.owningApplication?.processID == ProcessInfo.processInfo.processIdentifier
        }) else { throw Failure.unavailable }
        let filter = SCContentFilter(desktopIndependentWindow: source)
        let config = SCStreamConfiguration()
        config.width = Int(source.frame.width * CGFloat(filter.pointPixelScale))
        config.height = Int(source.frame.height * CGFloat(filter.pointPixelScale))
        config.showsCursor = false
        config.ignoreShadowsSingleWindow = true
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        let bitmap = NSBitmapImageRep(cgImage: image)
        guard let data = bitmap.representation(using: .png, properties: [:]) else { throw Failure.empty }
        try data.write(to: file, options: .atomic)
    }
}
#endif
