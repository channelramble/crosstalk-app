#if CT_PREVIEW
import CrosstalkKit
import Foundation
import SwiftUI
import WebKit
#if os(iOS)
import UIKit
#else
import AppKit
#endif

/// Scope simulated accessibility preferences to this instance, never the user's desktop.
struct PreviewAccessibility: ViewModifier {
    func body(content: Content) -> some View {
        if ProcessInfo.processInfo.environment["CT_STAGE"] == "audit-large" {
            content
                .environment(\.layoutDirection, .rightToLeft)
                .dynamicTypeSize(.accessibility5)
                .transaction { $0.disablesAnimations = true }
        } else {
            content
        }
    }
}

/// Only compiled by preview and audit builds. No account, Keychain or real device participates.
@MainActor enum Preview {
    private static let env = ProcessInfo.processInfo.environment
    private static var running = false
    private static var directory: URL {
        #if os(iOS)
        URL.documentsDirectory
        #else
        URL(fileURLWithPath: env["CT_OUTPUT"]!)
        #endif
    }
    static func makeHub() -> Hub {
        // Measure cold starts with the same isolated, empty WebKit store in both modes.
        // Only the separate restart test needs a profile that survives app exit.
        Hub(previewProfile: UUID(uuidString: env["CT_PROFILE"]!)!,
            transient: env["CT_STAGE"] == "browser" || env["CT_MEASURE"] == "1")
    }

    enum Failure: Error { case pair, storage, scene, privacy, capture, timeout }
    static func run(_ hub: Hub) async {
        guard !running else { return }
        running = true
        var step = "pair"
        do {
            if env["CT_STAGE"] == "browser" {
                step = "browser"
                let measuring = env["CT_MEASURE"] == "1"
                let times = try await hub.browserTiming(code: env["CT_CODE"] ?? "", reloads: !measuring)
                try signal("browser-" + times.map(String.init).joined(separator: "-"))
                if measuring {
                    try await measure(hub, firstList: times[0], action: nil)
                }
                try signal("compared")
                #if os(macOS)
                NSApp.terminate(nil)
                #endif
                return
            }
            await hub.pair(address: "http://127.0.0.1:18451", code: env["CT_CODE"] ?? "")
            guard hub.paired else { throw Failure.pair }
            // XCTest can hold the first WebKit process at launch on a fresh simulator.
            // Keep the swipe observer alive until the same visible list that XCTest waits for.
            try await wait(seconds: env["CT_STAGE"] == "audit" ? 120 : 30) {
                hub.ready && hub.firstListMS != nil && hub.webView.window != nil
            }
            guard try await check(hub, """
                !("crosstalkNativeSession" in window) &&
                !localStorage.getItem("crosstalk.machines.v1") && !localStorage.getItem("crosstalk.conn.v1")
                """) else { throw Failure.privacy }
            let stage = env["CT_STAGE"]
            if stage == "scale" {
                step = "scale"
                try await compareType(hub)
                #if os(macOS)
                NSApp.terminate(nil)
                #endif
                return
            }
            if stage == "audit" || stage == "audit-large" {
                step = "audit"
                try await audit(hub, large: stage == "audit-large")
                // XCUITest owns the lifetime of this app and takes the measurements.
                return
            }
            if stage == "recovery" {
                step = "notice"
                try await render(hub, scene: "settings", dark: false)
                // Only the version probe gets a different bundle name. Let the page render its real notice.
                guard try await check(hub, """
                    (() => {
                        const fetch = window.fetch;
                        window.fetch = (url, init) => String(url) === location.origin + '/' && init?.cache === 'no-store'
                          ? Promise.resolve(new Response('assets/index-Review.js')) : fetch(url, init);
                        document.dispatchEvent(new Event("visibilitychange"));
                        return true;
                    })()
                """) else { throw Failure.scene }
                try await wait { try await check(hub, """
                    (() => {
                        const banner = document.querySelector('.update-banner');
                        const top = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--native-top'));
                        return !!banner?.offsetHeight && top > 0 && banner.getBoundingClientRect().top >= top - 1 &&
                            banner.textContent.includes('Crosstalk was updated');
                    })()
                """) }
                try await photograph("notice-light")
                step = "ended"
                try await render(hub, scene: "chat", dark: false)
                try await saveDraft(hub)
                try await endSession(hub, photos: true)
                try signal("recovered")
            } else if stage == "performance" {
                step = "measure"
                try await wait { hub.list?.sections.flatMap(\.rows).count == 300 }
                guard let row = hub.list?.sections.flatMap(\.rows).first(where: { $0.title == "Garden planner" }),
                      let first = hub.firstListMS else { throw Failure.scene }
                try await measure(hub, firstList: first, action: row.act)
                hub.disconnect()
                guard await hub.clearedPreview() else { throw Failure.privacy }
            } else if stage == "restore" {
                step = "restore"
                try await wait {
                    try await check(hub, """
                    (() => {
                        if (!window.ctGarden) return false;
                        location.hash = '#/room/' + window.ctGarden;
                        return (localStorage.getItem('crosstalk.theme.v1') || '').includes('ocean')
                          && document.querySelector('textarea[aria-label="Message"]')?.value === 'Plant basil by the kitchen window';
                    })()
                    """)
                }
                guard hub.look?.mode == "theme" else { throw Failure.storage }
                step = "clear"
                try await endSession(hub, photos: false)
                try signal("restored")
            } else {
                step = "benchmark"
                var times = [hub.firstListMS ?? -1]
                for _ in 0..<2 {
                    hub.retry()
                    for _ in 0..<750 {
                        try await Task.sleep(for: .milliseconds(20))
                        if let ms = hub.firstListMS { times.append(ms); break }
                    }
                }
                guard times.count == 3 else { throw Failure.timeout }
                try signal("native-" + times.map(String.init).joined(separator: "-"))
                if stage == "capture" {
                    for scheme in ["light", "dark"] {
                        for scene in ["list", "chat", "sheet", "settings", "custom", "console"] {
                            step = scene + "-" + scheme
                            try await render(hub, scene: scene, dark: scheme == "dark")
                            #if os(iOS)
                            try signal(step)
                            try await wait { FileManager.default.fileExists(atPath: directory.appendingPathComponent(step + ".done").path) }
                            #else
                            step = "capture-" + step
                            let output = step.dropFirst("capture-".count)
                            try await WindowPicture.capture(hub, to: directory.appendingPathComponent("a-mac-" + output + ".png"))
                            #endif
                        }
                    }
                }
                step = "change-theme"
                try await render(hub, scene: "custom", dark: true)
                step = "write-draft"
                try await saveDraft(hub)
                guard try await check(hub, "(localStorage.getItem('crosstalk.theme.v1') || '').includes('ocean')") else {
                    throw Failure.storage
                }
                try await Task.sleep(for: .seconds(1))
                try signal("stored")
            }
            #if os(macOS)
            NSApp.terminate(nil)
            #endif
        } catch {
            // Never print a WebKit error, a page body or an injected script.
            let reason = (error as? Failure).map { String(describing: $0) } ?? "system"
            #if os(macOS)
            let label = (error as? WindowPicture.Failure).map { String(describing: $0) } ?? reason
            #else
            let label = reason
            #endif
            try? signal("failed-" + step + "-" + label)
            #if os(macOS)
            exit(1)
            #endif
        }
    }

    private static func compareType(_ hub: Hub) async throws {
        guard let row = hub.list?.sections.flatMap(\.rows).first(where: { $0.title == "Garden planner" }) else { throw Failure.scene }
        hub.act(row.act)
        try await wait { try await check(hub, """
            !!document.querySelector('.msg.agent .md p') && !!document.querySelector('.approval .a-head') &&
            !!document.querySelector('.approval .a-actions button') && !!document.querySelector('.composer textarea')
            """) }
        try await Task.sleep(for: .milliseconds(400))
        // Measure laid-out glyphs, including page zoom and WebKit's text size
        // adjustment. CSS fontSize alone omits part of the rendered scale.
        guard var result = try await hub.webView.evaluateJavaScript("""
            (() => {
                const root = document.documentElement.style, prior = root.cssText;
                const box = document.querySelector('.composer textarea');
                const elements = {
                    message: document.querySelector('.msg.agent .md p'),
                    approval: document.querySelector('.approval .a-head > span'),
                    button: document.querySelector('.approval .a-actions button'),
                    placeholder: box
                };
                const values = { placeholderSpace: box.clientHeight - box.scrollHeight };
                // A fixed-pitch sample avoids optical font-size substitutions and line wrapping.
                // Inherit the real text size and the text adjustment of the control under test.
                const width = node => {
                    const field = node === box;
                    const probe = field ? box.cloneNode(false) : document.createElement('i');
                    const text = 'M'.repeat(48);
                    probe.style.cssText = 'position:absolute;visibility:hidden;left:0;top:0;margin:0;padding:0;' +
                        'border:none;font-family:Menlo,monospace;font-style:normal;font-weight:400;' +
                        'letter-spacing:0;white-space:pre;overflow-wrap:normal;pointer-events:none';
                    if (field) {
                        // A placeholder shares the field's font size. Use a duplicate
                        // input for native text layout, leaving the actual draft alone.
                        if (getComputedStyle(box, '::placeholder').fontSize !== getComputedStyle(box).fontSize)
                            throw Error('Unexpected placeholder font');
                        probe.wrap = 'off';
                        probe.value = text;
                        probe.style.cssText += ';width:100px;field-sizing:fixed;overflow:hidden';
                        box.parentNode.append(probe);
                    } else {
                        probe.style.fontSize = 'inherit';
                        probe.textContent = text;
                        node.append(probe);
                    }
                    try {
                        if (field) return probe.scrollWidth * probe.getBoundingClientRect().width / probe.clientWidth;
                        const range = document.createRange();
                        range.selectNodeContents(probe);
                        return range.getBoundingClientRect().width;
                    } finally { probe.remove(); }
                };
                const drawn = Object.fromEntries(Object.entries(elements).map(([key, node]) => [key, width(node)]));
                try {
                    root.setProperty('--zoom', '1');
                    root.setProperty('--native-scale', '1');
                    root.setProperty('-webkit-text-size-adjust', '100%');
                    for (const [key, node] of Object.entries(elements)) {
                        const base = parseFloat(getComputedStyle(node).fontSize);
                        values[key + 'Base'] = base;
                        values[key + 'Web'] = base * drawn[key] / width(node);
                    }
                } finally { root.cssText = prior; }
                return values;
            })()
            """) as? [String: Double] else { throw Failure.scene }
        for key in ["message", "approval", "button", "placeholder"] {
            guard let nominal = result[key + "Base"], nominal > 0 else { throw Failure.scene }
            #if os(iOS)
            let label = UILabel()
            label.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: nominal),
                                                                         compatibleWith: hub.webView.traitCollection)
            result[key + "Native"] = Double(label.font.pointSize)
            #else
            let label = NSTextField(labelWithString: "Sample")
            guard let pointSize = label.font?.pointSize else { throw Failure.scene }
            // Read an untouched AppKit label. Normalize only controls whose nominal
            // size differs from the standard 13-point system label.
            result[key + "Native"] = Double(pointSize) * nominal / 13
            #endif
        }
        try JSONEncoder().encode(result).write(to: directory.appending(component: "scale.json"), options: .atomic)
    }

    private static func audit(_ hub: Hub, large: Bool) async throws {
        if large {
            #if os(iOS)
            guard let window = hub.webView.window else { throw Failure.scene }
            window.traitOverrides.accessibilityContrast = .high
            window.traitOverrides.preferredContentSizeCategory = .accessibilityExtraExtraExtraLarge
            UIView.setAnimationsEnabled(false)
            #else
            NSApp.appearance = NSAppearance(named: .aqua)
            #endif
            // Wait for SwiftUI to deliver the window’s trait change before sending WebKit's settings.
            try await Task.sleep(for: .milliseconds(500))
            _ = try await check(hub, "document.documentElement.dir = 'rtl'; true")
            // Send the same appearance packet used on an accessibility settings change.
            #if os(iOS)
            let scale = UIFontMetrics(forTextStyle: .body).scaledValue(for: 14, compatibleWith: window.traitCollection) / 14
            #else
            let scale = NSFont.systemFontSize / 13
            #endif
            guard scale >= 2.75 else { throw Failure.scene }
            hub.updateAppearance(dark: false, highContrast: true, reduceMotion: true,
                                 reduceTransparency: true, textScale: Double(scale))
            guard let row = hub.list?.sections.flatMap(\.rows).first(where: { $0.title == "Garden planner" }) else {
                throw Failure.scene
            }
            hub.act(row.act)
            try await wait { try await check(hub, """
                document.documentElement.matches('[dir=rtl][data-native-contrast][data-native-still][data-native-solid]') &&
                !!document.querySelector('.composer textarea') && !!document.querySelector('.approval')
                """) }
            try await Task.sleep(for: .milliseconds(500))
            #if os(macOS)
            try await WindowPicture.capture(hub, to: directory.appendingPathComponent("a-mac-accessibility.png"))
            #endif
            try signal("audit-large-ready")
            return
        }

        #if os(iOS)
        guard UIDevice.current.userInterfaceIdiom == .phone else { return }
        // The test first audits the list, taps a real row and audits its chat.
        try signal("swipe-awaiting-chat")
        for _ in 0..<1200 {
            if hub.selectedRoom != nil && hub.chrome?.screen.id == "room" { break }
            try await Task.sleep(for: .milliseconds(100))
        }
        guard let selected = hub.selectedRoom else { throw Failure.scene }
        try await wait { try await check(hub, """
            (() => {
                const box = document.querySelector('.composer textarea');
                if (!box) return false;
                Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, 'Keep the basil indoors');
                box.dispatchEvent(new Event('input', { bubbles: true }));
                window.ctBeforeSwipe = true;
                return true;
            })()
            """) }
        // A no-op drag would also leave the chat visible. Require UIKit to have
        // begun an interactive pop and reported its actual cancellation.
        try signal("swipe-ready")
        for _ in 0..<6000 {
            var responder: UIResponder? = hub.webView
            while let item = responder {
                if let view = item as? UIViewController, let transition = view.transitionCoordinator,
                   transition.isInteractive {
                    try signal("swipe-began")
                    transition.notifyWhenInteractionChanges { context in
                        guard context.isCancelled else {
                            try? signal("swipe-completed")
                            return
                        }
                        Task { @MainActor in
                            do {
                                try await Task.sleep(for: .milliseconds(650))
                                guard hub.selectedRoom == selected, hub.chrome?.screen.id == "room",
                                      try await check(hub, """
                                        window.ctBeforeSwipe === true &&
                                        document.querySelector('.composer textarea')?.value === 'Keep the basil indoors'
                                        """) else { throw Failure.scene }
                                try signal("swipe-cancelled")
                            } catch {
                                try? signal("failed-swipe-state")
                            }
                        }
                    }
                    return
                }
                responder = item.next
            }
            try await Task.sleep(for: .milliseconds(20))
        }
        throw Failure.timeout
        #endif
    }

    private static func measure(_ hub: Hub, firstList: Int, action: String?) async throws {
        let encoded = String(decoding: try JSONEncoder().encode(action), as: UTF8.self)
        guard try await check(hub, """
            (() => {
                window.ctMeasure(\(encoded)).then(result => {
                    window.ctLength = document.querySelector('.messages').textContent.length;
                    window.ctResult = result;
                });
                return true;
            })()
            """) else { throw Failure.scene }
        try await wait { try await check(hub, "!!window.ctResult") }
        guard let timing = try await hub.webView.evaluateJavaScript("window.ctResult") as? [String: Any],
              let chat = timing["chatMs"] as? NSNumber, let p95 = timing["inputP95Ms"] as? NSNumber
        else { throw Failure.scene }
        var result = ["firstListMs": firstList as NSNumber, "chatMs": chat, "inputP95Ms": p95]
        for (key, value) in hub.startupMilestones { result[key] = value as NSNumber }
        try JSONSerialization.data(withJSONObject: result).write(to: directory.appendingPathComponent("sample"), options: .atomic)
        for _ in 0..<3700 {
            if FileManager.default.fileExists(atPath: directory.appendingPathComponent("finish").path) {
                try await wait { try await check(hub, """
                    document.querySelector('.composer textarea')?.value.length === 80 &&
                    document.querySelector('.messages')?.textContent.length > window.ctLength
                    """) }
                return
            }
            try await Task.sleep(for: .seconds(1))
        }
        throw Failure.timeout
    }

    #if os(macOS)
    static var simulatesMacContrast: Bool { env["CT_STAGE"] == "audit-large" }

    static func reportContrast(environment: Bool, appearance: Bool, rendered: Bool) {
        guard simulatesMacContrast else { return }
        let values = ["swiftUI": environment, "appKit": appearance, "simulated": rendered]
        try? JSONEncoder().encode(values).write(to: directory.appending(component: "contrast.json"), options: .atomic)
    }
    #endif

    private static func photograph(_ step: String) async throws {
        try await Task.sleep(for: .milliseconds(600))
        try signal(step)
        try await wait { FileManager.default.fileExists(atPath: directory.appendingPathComponent(step + ".done").path) }
    }

    private static func endSession(_ hub: Hub, photos: Bool) async throws {
        guard try hub.previewHomeEnded(env["CT_ENDED"] ?? "") else { throw Failure.privacy }
        if photos { try await photograph("ended-light") }
        guard try await check(hub, """
            Object.keys(localStorage).some(k => k.startsWith('crosstalk.draft.') &&
                localStorage.getItem(k) === 'Plant basil by the kitchen window')
            """), try await hub.previewSignOut(env["CT_SIGNED_OUT"] ?? "") else { throw Failure.privacy }
    }

    private static func saveDraft(_ hub: Hub) async throws {
        guard try await check(hub, """
            (() => {
                const box = document.querySelector('textarea[aria-label="Message"]');
                if (!box) return false;
                Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, 'Plant basil by the kitchen window');
                box.dispatchEvent(new Event('input', { bubbles: true }));
                return true;
            })()
            """) else { throw Failure.storage }
        try await wait { try await check(hub, """
            Object.keys(localStorage).some(k => k.startsWith('crosstalk.draft.') &&
                localStorage.getItem(k) === 'Plant basil by the kitchen window')
            """) }
    }

    private static func trace(_ stage: String) {
        try? Data(stage.utf8).write(to: directory.appendingPathComponent("trace"), options: .atomic)
    }

    private static func signal(_ name: String) throws {
        trace(name)
        try Data().write(to: directory.appendingPathComponent(name), options: .atomic)
    }

    private static func check(_ hub: Hub, _ js: String) async throws -> Bool {
        guard hub.webView.url?.host == "127.0.0.1", hub.webView.url?.port == 18451 else { throw Failure.scene }
        return try await hub.webView.evaluateJavaScript(js) as? Bool == true
    }

    private static func wait(seconds: Int = 20, _ test: () async throws -> Bool) async throws {
        for _ in 0..<(seconds * 5) {
            if try await test() { return }
            try await Task.sleep(for: .milliseconds(200))
        }
        throw Failure.timeout
    }

    private static func render(_ hub: Hub, scene: String, dark: Bool) async throws {
        #if os(iOS)
        hub.webView.window?.overrideUserInterfaceStyle = dark ? .dark : .light
        #else
        NSApp.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        #endif
        hub.updateAppearance(dark: dark, highContrast: false, reduceMotion: false, reduceTransparency: false, textScale: 1)
        let scheme = dark ? "dark" : "light"
        trace(scene + "-route")
        try await wait { try await check(hub, "window.ctPreview?.('\(scene)','\(scheme)') === true") }
        try await Task.sleep(for: .milliseconds(750))
        let expected = scene == "console" ? "web" : (scene == "custom" ? "theme" : "platform")
        try await wait {
            guard hub.look?.mode == expected, hub.look?.scheme == scheme, let window = hub.webView.window else { return false }
            #if os(iOS)
            return window.traitCollection.userInterfaceStyle == (dark ? .dark : .light)
            #else
            return window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == (dark ? .darkAqua : .aqua)
            #endif
        }
        trace(scene + "-mount")
        try await wait { hub.webView.window != nil && hub.webView.bounds.height > 100 }
        trace(scene + "-visible")
        if scene == "console" {
            try await wait { hub.list == nil && hub.chrome == nil && hub.selectedRoom != nil && hub.selectedMachine.isEmpty }
            guard try await check(hub, "location.hash === '#/room/' + window.ctGarden || location.hash === '#/room/' + window.ctGarden + '/home'") else {
                throw Failure.scene
            }
        }
        if scene == "sheet" {
            try await wait {
                guard let bar = hub.chrome else { return false }
                return bar.screen.modal && bar.screen.id == "room" && bar.screen.title == "Garden planner" &&
                    bar.back?.icon?.name == "close" && (bar.leading + bar.trailing + bar.more).allSatisfy { $0.off == true }
            }
            try await wait { try await check(hub, """
                (() => {
                    const dialog = document.querySelector('.dialog');
                    if (!dialog || dialog.offsetHeight < 100 ||
                        !dialog.querySelector('.dialog-head')?.getBoundingClientRect().height) return false;
                    const rect = dialog.getBoundingClientRect();
                    return rect.top < innerHeight - 100 && rect.bottom > 100 &&
                        dialog.contains(document.elementFromPoint(innerWidth / 2, (Math.max(0, rect.top) + Math.min(innerHeight, rect.bottom)) / 2));
                })()
                """) }
            try await Task.sleep(for: .milliseconds(750))
        }
    }
}
#endif
