import AppKit
import Carbon.HIToolbox
import ServiceManagement

/// Register only an opted-in key combination. No global monitor or Accessibility permission.
@MainActor final class MacPreferences {
    private let shortcutKey = "quick-ask-shortcut"
    private var registration: EventHotKeyRef?
    private var handler: EventHandlerRef?
    private var activeIndex = 0
    private static let hotkeyID = EventHotKeyID(signature: 0x43544C4B, id: 1)
    private static let modifiers = [
        ("Off", 0), ("Control–Option", controlKey | optionKey), ("Control–Shift", controlKey | shiftKey),
        ("Control–Command", controlKey | cmdKey), ("Control–Option–Shift", controlKey | optionKey | shiftKey)
    ]
    private static let keys = [
        ("Space", kVK_Space),
        ("A", kVK_ANSI_A), ("B", kVK_ANSI_B), ("C", kVK_ANSI_C), ("D", kVK_ANSI_D), ("E", kVK_ANSI_E),
        ("F", kVK_ANSI_F), ("G", kVK_ANSI_G), ("H", kVK_ANSI_H), ("I", kVK_ANSI_I), ("J", kVK_ANSI_J),
        ("K", kVK_ANSI_K), ("L", kVK_ANSI_L), ("M", kVK_ANSI_M), ("N", kVK_ANSI_N), ("O", kVK_ANSI_O),
        ("P", kVK_ANSI_P), ("Q", kVK_ANSI_Q), ("R", kVK_ANSI_R), ("S", kVK_ANSI_S), ("T", kVK_ANSI_T),
        ("U", kVK_ANSI_U), ("V", kVK_ANSI_V), ("W", kVK_ANSI_W), ("X", kVK_ANSI_X), ("Y", kVK_ANSI_Y),
        ("Z", kVK_ANSI_Z)
    ]
    // Preserve the saved indices from the original four choices.
    private static let choices: [(Int, Int)] = {
        var values = [(0, 0), (1, 0), (2, 0), (1, 3), (1, 11)]
        for modifier in modifiers.indices.dropFirst() {
            for key in keys.indices where !values.contains(where: { $0.0 == modifier && $0.1 == key }) {
                values.append((modifier, key))
            }
        }
        return values
    }()
    static let items: [[String: Any]] = [
        ["act": "mac.shortcut", "label": "Ask from anywhere…"],
        ["act": "mac.login", "label": "Open at login…"]
    ]

    func restore() {
        let index = UserDefaults.standard.integer(forKey: shortcutKey)
        if index != 0 { select(index) }
    }

    func stop() {
        if let registration { UnregisterEventHotKey(registration) }
        if let handler { RemoveEventHandler(handler) }
        registration = nil
        handler = nil
        activeIndex = 0
    }

    private func select(_ index: Int) {
        guard Self.choices.indices.contains(index), index != activeIndex else { return }
        if index == 0 { stop() }
        else {
            var event = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
            if handler == nil {
                InstallEventHandler(GetApplicationEventTarget(), { _, event, _ in
                    guard let event else { return OSStatus(eventNotHandledErr) }
                    var hotkey = EventHotKeyID()
                    let status = GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
                                                   nil, MemoryLayout<EventHotKeyID>.size, nil, &hotkey)
                    guard status == noErr, hotkey.signature == 0x43544C4B, hotkey.id == 1 else { return OSStatus(eventNotHandledErr) }
                    Task { @MainActor in MacDesktop.current?.ask() }
                    return noErr
                }, 1, &event, nil, &handler)
            }
            let (modifierIndex, keyIndex) = Self.choices[index]
            let key = Self.keys[keyIndex].1
            let modifiers = Self.modifiers[modifierIndex].1
            var next: EventHotKeyRef?
            let status = RegisterEventHotKey(UInt32(key), UInt32(modifiers), Self.hotkeyID, GetApplicationEventTarget(), 0, &next)
            guard handler != nil, status == noErr, next != nil else {
                if let next { UnregisterEventHotKey(next) }
                show("This shortcut isn’t available", "Choose a different shortcut in Crosstalk settings.")
                return
            }
            if let registration { UnregisterEventHotKey(registration) }
            registration = next
            activeIndex = index
        }
        UserDefaults.standard.set(index, forKey: shortcutKey)
    }

    func showSettings() {
        guard MacDesktop.live else { return }
        let dialog = NSAlert()
        dialog.messageText = "Crosstalk Settings"
        dialog.informativeText = "These settings apply to this Mac. Open a connected workspace for chat and computer settings."
        dialog.addButton(withTitle: "Done")
        dialog.addButton(withTitle: "Ask from Anywhere…")
        dialog.addButton(withTitle: "Open at Login…")
        let result = dialog.runModal()
        if result == .alertSecondButtonReturn { configure("mac.shortcut") }
        if result == .alertThirdButtonReturn { configure("mac.login") }
    }

    func configure(_ action: String) {
        guard MacDesktop.live else { return }
        switch action {
        case "mac.shortcut":
            let picker = NSPopUpButton()
            let key = NSPopUpButton()
            picker.addItems(withTitles: Self.modifiers.map(\.0))
            key.addItems(withTitles: Self.keys.map(\.0))
            picker.selectItem(at: Self.choices[activeIndex].0)
            key.selectItem(at: Self.choices[activeIndex].1)
            picker.setAccessibilityLabel("Shortcut modifiers")
            key.setAccessibilityLabel("Shortcut key")
            let row = NSStackView(views: [picker, key])
            row.frame = NSRect(x: 0, y: 0, width: 324, height: 30)
            let alert = NSAlert()
            alert.messageText = "Ask from anywhere"
            alert.informativeText = "Open a small draft window while Crosstalk is running, even when you’re in another app."
            alert.accessoryView = row
            alert.addButton(withTitle: "Save")
            alert.addButton(withTitle: "Cancel")
            if alert.runModal() == .alertFirstButtonReturn {
                let chosen = picker.indexOfSelectedItem
                if chosen == 0 { select(0) }
                else if let index = Self.choices.firstIndex(where: { $0.0 == chosen && $0.1 == key.indexOfSelectedItem }) { select(index) }
            }
        case "mac.login":
            let app = SMAppService.mainApp
            let enabled = app.status == .enabled || app.status == .requiresApproval
            let alert = NSAlert()
            alert.messageText = "Open at login"
            alert.informativeText = enabled ? "Crosstalk is set to start when you sign in." : "Open Crosstalk automatically when you sign in to this Mac?"
            alert.addButton(withTitle: enabled ? "Turn Off" : "Turn On")
            alert.addButton(withTitle: "Cancel")
            if app.status == .requiresApproval {
                alert.informativeText = "Allow Crosstalk under Login Items in System Settings to finish turning this on."
                alert.addButton(withTitle: "Open System Settings")
            }
            let result = alert.runModal()
            if result == .alertThirdButtonReturn { SMAppService.openSystemSettingsLoginItems(); return }
            guard result == .alertFirstButtonReturn else { return }
            Task {
                do {
                    if enabled { try await app.unregister() }
                    else {
                        try app.register()
                        if app.status == .requiresApproval {
                            show("Allow Crosstalk in System Settings", "Open General → Login Items & Extensions to finish turning this on.")
                        }
                    }
                } catch {
                    show("Couldn’t change Open at Login", "Install Crosstalk in Applications and check Login Items in System Settings.")
                }
            }
        default: break
        }
    }

    private func show(_ title: String, _ body: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = body
        alert.runModal()
    }
}
