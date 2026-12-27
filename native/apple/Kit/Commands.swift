import SwiftUI

public extension Item {
    /// The page supplies action identifiers and cross-platform key names. Keep global shortcuts
    /// from overriding unmodified editor input or the system's Quit and Hide commands.
    var shortcut: KeyboardShortcut? {
        guard var key = key?.lowercased() else { return nil }
        if key.hasSuffix("++") { key = String(key.dropLast()) + "plus" }
        let names = key.components(separatedBy: "+")
        guard let last = names.last else { return nil }
        var mods: EventModifiers = []
        for modifier in names.dropLast() {
            switch modifier {
            case "mod", "cmd", "command": mods.insert(.command)
            case "shift": mods.insert(.shift)
            case "ctrl", "control": mods.insert(.control)
            case "alt", "option": mods.insert(.option)
            default: return nil
            }
        }
        let value: KeyEquivalent
        switch last {
        case "plus": value = "+"
        case "minus": value = "-"
        case "enter", "return": value = .return
        case "backspace", "delete": value = .delete
        case "tab": value = .tab
        case "arrowup", "up": value = .upArrow
        case "arrowdown", "down": value = .downArrow
        case "arrowleft", "left": value = .leftArrow
        case "arrowright", "right": value = .rightArrow
        default:
            guard last.count == 1, let character = last.first else { return nil }
            value = KeyEquivalent(character)
        }
        guard !mods.intersection([.command, .control, .option]).isEmpty,
              !(mods.contains(.command) && ["q", "h", "w", "m", "t", ",", "tab"].contains(last)) else { return nil }
        return KeyboardShortcut(value, modifiers: mods)
    }
}
