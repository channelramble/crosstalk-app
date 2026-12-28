import SwiftUI

/// Keep the same page mounted, including its unsent draft, through a socket reconnect.
public struct ConnectionPanel: ViewModifier {
    @ObservedObject private var hub: Hub
    private let notes: Bool
    /// It takes longer than usual: now there's something to do about it.
    @State private var slow = false

    /// `notes`: the lines about the connection come with it, on top. False where the screens show them (ConnectionNotes).
    public init(_ hub: Hub, notes: Bool = true) { self.hub = hub; self.notes = notes }

    public func body(content: Content) -> some View {
        let covered = hub.paired && !hub.ready && !hub.repairing
        content
            .allowsHitTesting(!covered)
            .accessibilityHidden(covered)
            .overlay {
                if covered {
                    ScrollView {
                        VStack(spacing: 18) {
                            if !hub.cachedNames.isEmpty {
                                VStack(alignment: .leading, spacing: 10) {
                                    ForEach(hub.cachedNames.indices.prefix(4), id: \.self) { i in
                                        Label(hub.cachedNames[i], systemImage: "bubble.left").lineLimit(1)
                                    }
                                }
                                .foregroundStyle(.secondary)
                                .opacity(0.65)
                                .accessibilityHidden(true)
                            }
                            if let name = hub.offline {
                                Label("Can’t reach \(name)", systemImage: "wifi.slash")
                                    .font(.title2.bold()).accessibilityAddTraits(.isHeader)
                                Text(hub.error ?? "The computer may be asleep or away. Crosstalk will keep trying. Check Local Network access in Settings.")
                                    .multilineTextAlignment(.center)
                            } else {
                                ProgressView("Connecting to \(hub.computerName)…")
                            }
                            // Most of the time the chats are there in a moment, without a row of buttons in between.
                            Group {
                                Button("Try again") { hub.reconnect() }.buttonStyle(.borderedProminent)
                                ForEach(hub.otherComputers, id: \.self) { computer in
                                    Button("Open \(hub.computer(computer))") { hub.switchComputer(computer) }
                                }
                                Button("Pair again") { hub.repair(true) }
                                Button("Forget this computer", role: .destructive) { hub.requestForget() }
                            }
                            .opacity(slow || hub.offline != nil ? 1 : 0)
                            .disabled(!slow && hub.offline == nil)
                            .accessibilityHidden(!slow && hub.offline == nil)
                        }
                        .animation(.default, value: slow)
                        .frame(maxWidth: 420)
                        .padding(24)
                        .frame(maxWidth: .infinity)
                    }
                    .defaultScrollAnchor(.center, for: .alignment)
                    .background(page)
                }
            }
            .task(id: covered) {
                slow = false
                guard covered else { return }
                do { try await Task.sleep(for: .seconds(4)) } catch { return }
                slow = true
            }
            .safeAreaInset(edge: .top, spacing: 0) { if notes { ConnectionNotes(hub) } }
    }

    private var page: AnyShapeStyle {
        guard let look = hub.look, look.mode == "theme", let color = look.colors["page"].flatMap(Color.init(crosstalk:)) else { return AnyShapeStyle(.background) }
        return AnyShapeStyle(color)
    }
}

/// What's going on with the connection, in a line under the bar: reconnecting, a file on its way, another computer's chats
/// open. Bars with their own navigation don't make room for an inset put on from outside, it would lie over their
/// buttons: there each screen shows this itself, and ConnectionPanel gets `notes: false`.
public struct ConnectionNotes: View {
    @ObservedObject private var hub: Hub

    public init(_ hub: Hub) { self.hub = hub }

    public var body: some View {
        if hub.ready && !hub.repairing && any {
            VStack(spacing: 6) {
                if let status = hub.downloadStatus { transfer(status, upload: false) }
                if let status = hub.uploadStatus { transfer(status, upload: true) }
                if let name = hub.offline {
                    note {
                        ProgressView().controlSize(.small).accessibilityHidden(true)
                        Text("Reconnecting to \(name)…").lineLimit(2)
                        Button("Retry") { hub.reconnect() }
                    }
                }
                if hub.refreshNeeded {
                    note {
                        Text("Computer list changed. Reload when your work is saved.")
                        Button("Reload") { hub.retry() }
                    }
                }
                if hub.showingAnother {
                    note { Button("Return to home computer") { hub.switchComputer() } }
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .frame(maxWidth: .infinity)
        }
    }

    private var any: Bool {
        hub.downloadStatus != nil || hub.uploadStatus != nil || hub.offline != nil || hub.refreshNeeded || hub.showingAnother
    }

    private func transfer(_ status: String, upload: Bool) -> some View {
        note {
            ProgressView().controlSize(.small)
            Text(status)
            Button("Cancel") { hub.cancelTransfer(upload: upload) }
        }
    }

    private func note<Words: View>(@ViewBuilder _ words: () -> Words) -> some View {
        HStack(spacing: 10) { words() }
            .font(.callout)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .background(.regularMaterial, in: .rect(cornerRadius: 20))
            .overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(.primary.opacity(0.08), lineWidth: 0.5) }
    }
}
