import AppKit
import CrosstalkKit
import SwiftUI

struct ActionControl: View {
    let item: Item
    let hub: Hub
    var shortcuts = false

    var body: some View {
        Group {
            if let children = item.items, !children.isEmpty {
                Menu {
                    AnyView(NativeActions(items: children, hub: hub, shortcuts: shortcuts))
                } label: { label }
            } else if let on = item.on, shortcuts {
                Toggle(isOn: Binding(get: { on }, set: { _ in hub.act(item.act) })) { label }
                    .keyboardShortcut(shortcuts ? item.shortcut : nil)
            } else {
                Button(role: item.role == "danger" ? .destructive : nil) { hub.act(item.act) } label: { label }
                    .keyboardShortcut(shortcuts ? item.shortcut : nil)
            }
        }
        .disabled(item.off == true)
        .help(item.hint ?? item.label)
    }

    private var label: some View {
        Label { Text(item.label) } icon: { ActionSymbol(item, size: 15) }
    }
}

struct NativeActions: View {
    let items: [Item]
    let hub: Hub
    var shortcuts = false

    var body: some View {
        ForEach(items) { item in
            ActionControl(item: item, hub: hub, shortcuts: shortcuts)
        }
    }
}

struct WorkspaceCommands: Commands {
    @FocusedObject private var hub: Hub?
    let desktop: MacDesktop

    private var groups: [CrosstalkKit.CommandGroup] {
        guard let hub, hub.look?.mode != "web", hub.error == nil, let chrome = hub.chrome, !chrome.screen.modal, chrome.screen.id != "terminal" else { return [] }
        return chrome.commands
    }

    @ViewBuilder private func items(_ id: String) -> some View {
        if let hub, let group = groups.first(where: { $0.id == id }) {
            NativeActions(items: group.items.filter { $0.act != "view.settings" }, hub: hub, shortcuts: true)
        }
    }

    var body: some Commands {
        SwiftUI.CommandGroup(replacing: .appSettings) {
            Button("Settings…") {
                if let hub, hub.ready, let settings = hub.list?.foot.first(where: { $0.act == "view.settings" }) {
                    hub.act(settings.act)
                } else { desktop.preferences.showSettings() }
            }
            .keyboardShortcut(",", modifiers: .command)
            .disabled(hub?.chrome?.screen.modal == true)
            if let hub, hub.paired {
                Button("Pair Again…") { hub.repair(true) }
                Button("Forget This Computer…", role: .destructive) { hub.requestForget() }
            }
            if MacDesktop.live {
                Button("Ask from Anywhere…") { desktop.preferences.configure("mac.shortcut") }
                Button("Open at Login…") { desktop.preferences.configure("mac.login") }
            }
        }
        SwiftUI.CommandGroup(replacing: .newItem) {
            items("file")
            if let hub, hub.canUseWebShortcuts {
                Button("New Chat") { hub.act("chat.new") }.keyboardShortcut("n", modifiers: .command)
            }
            Button("New Tab") { desktop.newWindow(tab: true) }
                .keyboardShortcut("t", modifiers: .command)
            Button("New Window") { desktop.newWindow() }
                .keyboardShortcut("n", modifiers: [.command, .shift])
        }
        SwiftUI.CommandGroup(after: .pasteboard) {
            items("edit")
            if let hub, hub.canUseWebShortcuts {
                Button("Search Chats…") { hub.act("focus.search") }.keyboardShortcut("k", modifiers: .command)
            }
        }
        SwiftUI.CommandGroup(after: .toolbar) { items("view") }
        CommandMenu("Chat") {
            if MacDesktop.live {
                Button("Ask Crosstalk…") { desktop.ask() }
                    .keyboardShortcut("k", modifiers: [.command, .shift])
            }
            items("chat")
            if let hub {
                ForEach(groups.filter { !["file", "edit", "view", "chat"].contains($0.id) }) { group in
                    Menu(group.label) { NativeActions(items: group.items.filter { $0.act != "view.settings" }, hub: hub, shortcuts: true) }
                }
            }
        }
        SidebarCommands()
    }
}

// At twice the default text size, AppKit's overflow glyph can fill the entire
// title bar. Keep one explicit menu so every action remains reachable.
struct LargeTextActions: ToolbarContent {
    @ObservedObject var hub: Hub
    let disabled: Bool

    var body: some ToolbarContent {
        ToolbarItem(placement: .primaryAction) {
            Menu {
                if let items = hub.list?.new, !items.isEmpty {
                    Menu("New Chat") { NativeActions(items: items, hub: hub) }
                }
                if let chrome = hub.chrome {
                    if let back = chrome.back, !chrome.screen.modal, chrome.screen.id != "room" {
                        ActionControl(item: back, hub: hub)
                    }
                    NativeActions(items: chrome.leading + chrome.segments + chrome.trailing + chrome.more, hub: hub)
                }
            } label: {
                Label("Chat actions", systemImage: "ellipsis").labelStyle(.iconOnly).font(.system(size: 16))
            }
            .menuIndicator(.hidden)
            .disabled(disabled)
            .help("Chat actions")
        }
    }
}

struct ConversationToolbar: ToolbarContent {
    @ObservedObject var hub: Hub
    let disabled: Bool
    let compact: Bool

    var body: some ToolbarContent {
        if #available(macOS 26.0, *) {
            ToolbarSpacer(.flexible, placement: .primaryAction)
        } else {
            ToolbarItem(placement: .primaryAction) { Spacer(minLength: 1) }
        }
        if compact {
            if hub.list != nil || hub.chrome != nil {
                LargeTextActions(hub: hub, disabled: disabled)
            }
        } else if let items = hub.list?.new, let first = items.first {
            ToolbarItem(id: "new-chat", placement: .primaryAction) {
                if items.count == 1, first.items?.isEmpty != false {
                    Button { hub.act(first.act) } label: { Label(first.label, systemImage: "square.and.pencil") }
                        .help(first.label)
                        .disabled(disabled || first.off == true)
                } else {
                    Menu {
                        NativeActions(items: items, hub: hub)
                    } label: { Label("New chat", systemImage: "square.and.pencil") }
                    .menuIndicator(.hidden)
                    .disabled(disabled)
                    .help("New chat")
                }
            }
        }
        if !compact, let chrome = hub.chrome, !chrome.screen.modal || chrome.screen.id != "dialog" {
            ToolbarItemGroup(placement: .navigation) {
                if let back = chrome.back, !chrome.screen.modal, chrome.screen.id != "room" {
                    ActionControl(item: back, hub: hub).disabled(disabled)
                }
                NativeActions(items: chrome.leading, hub: hub).disabled(disabled)
            }
            if !chrome.segments.isEmpty {
                ToolbarItem(placement: .principal) {
                    Picker("View", selection: Binding(
                        get: { chrome.segments.first { $0.on == true }?.act ?? "" },
                        set: { hub.act($0) }
                    )) {
                        ForEach(chrome.segments) { segment in
                            Text(segment.label).tag(segment.act).disabled(segment.off == true)
                        }
                    }
                    .pickerStyle(.segmented).labelsHidden().disabled(disabled)
                }
            }
            ToolbarItemGroup(placement: .primaryAction) {
                NativeActions(items: chrome.trailing, hub: hub).disabled(disabled)
                if !chrome.more.isEmpty {
                    Menu {
                        NativeActions(items: chrome.more, hub: hub)
                    } label: { Label("More", systemImage: "ellipsis") }
                    .menuIndicator(.hidden).disabled(disabled)
                }
            }
        }
    }
}

// Menu tracking is synchronous. Keep the delegate alive until AppKit returns the chosen item or cancels.
@MainActor
final class MenuPopup: NSObject {
    private var choice: String?
    @objc private func choose(_ item: NSMenuItem) { choice = item.representedObject as? String }

    private func menu(_ items: [Item]) -> NSMenu {
        let result = NSMenu()
        result.autoenablesItems = false
        for item in items {
            let option = NSMenuItem(title: item.label, action: #selector(choose), keyEquivalent: "")
            option.target = self
            option.representedObject = item.act
            option.isEnabled = item.off != true
            option.state = item.on == true ? .on : .off
            if item.symbolName == "circle.dashed", item.icon?.path != nil {
                option.image = ImageRenderer(content: ActionSymbol(item, size: 16)).nsImage
                option.image?.isTemplate = true
            } else {
                option.image = NSImage(systemSymbolName: item.symbolName, accessibilityDescription: nil)
            }
            if let children = item.items, !children.isEmpty { option.submenu = menu(children) }
            result.addItem(option)
        }
        return result
    }

    static func show(_ request: MenuRequest, in hub: Hub) {
        guard let view = hub.webView.superview, view.window != nil else { hub.reply(request.id, value: nil); return }
        let popup = MenuPopup()
        let x = min(max(request.at.x, 0), hub.webView.bounds.width)
        let y = min(max(request.at.y + request.at.h, 0), hub.webView.bounds.height)
        let point = NSPoint(x: x, y: hub.webView.isFlipped ? y : hub.webView.bounds.height - y)
        popup.menu(request.items).popUp(positioning: nil, at: point, in: hub.webView)
        hub.reply(request.id, value: popup.choice)
    }
}

@MainActor
func showAlert(_ request: AlertRequest, in hub: Hub, fallback: NSWindow?) {
    guard let window = hub.webView.window ?? fallback, !request.buttons.isEmpty, window.attachedSheet == nil else {
        hub.reply(request.id, value: nil)
        return
    }
    let alert = NSAlert()
    alert.messageText = request.title
    alert.informativeText = request.body
    let buttons = request.buttons.sorted { ($0.role != "cancel") && ($1.role == "cancel") }
    for option in buttons {
        let button = alert.addButton(withTitle: option.label)
        if option.role == "cancel" { button.keyEquivalent = "\u{1b}" }
        button.hasDestructiveAction = option.role == "danger"
    }
    let text = NSTextField(string: request.field?.value ?? "")
    if let field = request.field {
        text.frame.size = NSSize(width: 280, height: 24)
        text.placeholderString = field.placeholder ?? field.label
        text.setAccessibilityLabel(field.label)
        alert.accessoryView = text
        alert.window.initialFirstResponder = text
    }
    alert.beginSheetModal(for: window) { [weak hub] response in
        let index = response.rawValue - NSApplication.ModalResponse.alertFirstButtonReturn.rawValue
        guard buttons.indices.contains(index) else { hub?.reply(request.id, value: nil); return }
        var result = ["button": buttons[index].id]
        if request.field != nil && buttons[index].role != "cancel" { result["text"] = text.stringValue }
        hub?.reply(request.id, value: result)
    }
}
