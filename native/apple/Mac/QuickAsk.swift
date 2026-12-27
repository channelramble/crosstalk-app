import AppKit
import CrosstalkKit
import SwiftUI

extension Row {
    var target: ChatTarget? {
        guard let room else { return nil }
        return ChatTarget(room: room, machine: machine ?? "")
    }
}

extension Hub {
    var destinations: [Row] {
        var seen = Set<ChatTarget>()
        return (list?.sections.flatMap(\.rows) ?? []).filter {
            guard let target = $0.target else { return false }
            return seen.insert(target).inserted
        }
    }
}

@MainActor struct MacDraft {
    var text = ""
    var files: [URL] = []
    var handoff: UUID?
    var delivery = DraftHandoff()
}

@MainActor final class AskPanel: NSPanel {
    init(hub: Hub, draft: MacDraft) {
        super.init(contentRect: NSRect(x: 0, y: 0, width: 460, height: 280),
                   styleMask: [.titled, .closable, .resizable, .utilityWindow], backing: .buffered, defer: false)
        title = "Ask Crosstalk"
        level = .floating
        hidesOnDeactivate = true
        collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
        isReleasedWhenClosed = false
        contentViewController = NSHostingController(rootView: DraftView(hub: hub, text: draft.text, files: draft.files) { [weak self] in
            self?.close()
        })
        center()
    }

    override func cancelOperation(_ sender: Any?) { close() }
}

private struct DraftView: View {
    @ObservedObject var hub: Hub
    @State var text: String
    let files: [URL]
    let cancel: () -> Void
    @FocusState private var focused: Bool
    @State private var target: ChatTarget?
    @State private var creating = false
    @State private var existing = Set<ChatTarget>()

    private var selected: ChatTarget? {
        hub.selectedRoom.map { ChatTarget(room: $0, machine: hub.selectedMachine) }
    }

    private func create(_ action: String) {
        existing = Set(hub.destinations.compactMap(\.target))
        if let selected { existing.insert(selected) }
        target = nil
        creating = true
        hub.act(action)
    }

    var body: some View {
        let rows = hub.destinations
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                if !hub.supportsDrafts {
                    Text("Update Crosstalk on your computer to add this draft. You can still copy the text.")
                } else if hub.look?.mode == "web" {
                    Text(hub.selectedRoom == nil ? "Open a chat in Crosstalk" : "Current chat")
                    Spacer()
                    Button("New Chat") { create("chat.new") }
                        .disabled(creating || !hub.canUseWebShortcuts || hub.offline != nil)
                } else {
                    Picker("Chat", selection: $target) {
                        Text("Choose a chat").tag(Optional<ChatTarget>.none)
                        ForEach(rows) { row in
                            Text(row.title + ((row.machine ?? "").isEmpty ? "" : " · " + hub.computer(row.machine ?? ""))).tag(row.target)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .disabled(creating)
                    if let items = hub.list?.new, !items.isEmpty {
                        Menu("New Chat") {
                            ForEach(items) { item in
                                if let choices = item.items, !choices.isEmpty {
                                    Menu(item.label) {
                                        ForEach(choices) { choice in
                                            Button(choice.label) { create(choice.act) }.disabled(choice.off == true)
                                        }
                                    }
                                } else {
                                    Button(item.label) { create(item.act) }.disabled(item.off == true)
                                }
                            }
                        }
                            .fixedSize()
                            .disabled(creating || !hub.supportsDrafts || hub.offline != nil || hub.chrome?.screen.modal == true)
                    }
                }
            }
            if creating {
                HStack {
                    ProgressView().controlSize(.small)
                    Text("Waiting for the new chat…")
                    Button("Choose another chat") { creating = false; target = nil }
                }
            }
            TextEditor(text: $text)
                .accessibilityLabel("Message draft")
                .font(.body)
                .focused($focused)
                .padding(6)
                .background(.background, in: RoundedRectangle(cornerRadius: 6))
                .overlay(RoundedRectangle(cornerRadius: 6).stroke(.separator))
                .frame(minHeight: 92)
            if !files.isEmpty {
                ScrollView {
                    VStack(alignment: .leading) {
                        ForEach(files.indices, id: \.self) { i in
                            Label(files[i].lastPathComponent, systemImage: "paperclip").lineLimit(1).truncationMode(.middle)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(height: min(70, CGFloat(files.count) * 24))
            }
            Text(rows.isEmpty && hub.selectedRoom == nil ? "Open a chat in Crosstalk to add a draft." : "Review the draft in your chat before sending.")
                .font(.callout)
                .foregroundStyle(.secondary)
            HStack {
                Spacer()
                if !hub.supportsDrafts && !text.isEmpty {
                    Button("Copy Text") {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(text, forType: .string)
                    }
                }
                Button("Cancel", role: .cancel, action: cancel).keyboardShortcut(.cancelAction)
                Button("Add to Chat") {
                    guard !creating, hub.supportsDrafts else { return }
                    if hub.look?.mode == "web", let room = hub.selectedRoom {
                        MacDesktop.current?.addDraft(to: hub, text: text, target: ChatTarget(room: room, machine: hub.selectedMachine))
                    } else if let target { MacDesktop.current?.addDraft(to: hub, text: text, target: target) }
                }
                .buttonStyle(.borderedProminent)
                .keyboardShortcut(.return, modifiers: .command)
                .disabled(creating || !hub.supportsDrafts || hub.offline != nil || hub.chrome?.screen.modal == true ||
                          (hub.look?.mode == "web" ? hub.selectedRoom == nil : !rows.contains(where: { $0.target == target })) || (text.isEmpty && files.isEmpty) || text.utf16.count > 100_000)
            }
        }
        .padding(18)
        .frame(minWidth: 360, idealWidth: 460, minHeight: 252)
        .onChange(of: selected) { _, chosen in
            guard let chosen, target == nil, !creating || !existing.contains(chosen) else { return }
            target = chosen
            creating = false
        }
        .onAppear {
            target = selected
            focused = true
        }
    }
}
