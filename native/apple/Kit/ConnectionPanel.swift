import SwiftUI

/// Keep the same page mounted, including its unsent draft, through a socket reconnect.
public struct ConnectionPanel: ViewModifier {
    @ObservedObject private var hub: Hub

    public init(_ hub: Hub) { self.hub = hub }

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
                            Button("Try again") { hub.reconnect() }.buttonStyle(.borderedProminent)
                            ForEach(hub.otherComputers, id: \.self) { computer in
                                Button("Open \(hub.computer(computer))") { hub.switchComputer(computer) }
                            }
                            Button("Pair again") { hub.repair(true) }
                            Button("Forget this computer", role: .destructive) { hub.requestForget() }
                        }
                        .frame(maxWidth: 420)
                        .padding(24)
                        .frame(maxWidth: .infinity)
                    }
                    .defaultScrollAnchor(.center, for: .alignment)
                    .background(.background)
                }
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                if hub.ready && !hub.repairing {
                    if let status = hub.downloadStatus { transfer(status, upload: false) }
                    if let status = hub.uploadStatus { transfer(status, upload: true) }
                    if let name = hub.offline {
                        HStack {
                            Text("Reconnecting to \(name)…").lineLimit(2)
                            Button("Retry") { hub.reconnect() }
                        }
                        .font(.callout)
                        .padding(6)
                        .frame(maxWidth: .infinity)
                        .background(.regularMaterial)
                    }
                    if hub.refreshNeeded {
                        HStack {
                            Text("Computer list changed. Reload when your work is saved.")
                            Button("Reload") { hub.retry() }
                        }
                        .font(.callout)
                        .padding(6)
                        .frame(maxWidth: .infinity)
                        .background(.regularMaterial)
                    }
                    if hub.showingAnother {
                        Button("Return to home computer") { hub.switchComputer() }
                            .padding(6)
                    }
                }
            }
    }

    private func transfer(_ status: String, upload: Bool) -> some View {
        HStack {
            ProgressView().controlSize(.small)
            Text(status)
            Button("Cancel") { hub.cancelTransfer(upload: upload) }
        }
        .font(.callout)
        .padding(6)
        .frame(maxWidth: .infinity)
        .background(.regularMaterial)
    }
}
