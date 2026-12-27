import CrosstalkKit
import SwiftUI

struct Conversation: View {
    @ObservedObject var hub: Hub
    @Binding var pageFrame: CGRect
    private var chrome: Chrome? { hub.chrome }
    @Environment(\.horizontalSizeClass) private var widthClass
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var menuScreen: String?
    private var modal: Bool { chrome?.screen.modal == true }
    // Older document versions moved the sheet's own controls into this bar.
    // In newer versions it belongs to the underlying screen and must stay inert.
    private var covered: Bool { modal && chrome?.screen.id != "dialog" }
    private var showsBack: Bool {
        covered ? (widthClass != .regular && chrome?.screen.id == "room") : customBack
    }
    private var customBack: Bool { modal || (chrome?.back != nil && chrome?.screen.id != "room") }

    private func choose(_ act: String) {
        guard !covered else { return }
        hub.act(act)
    }

    var body: some View {
        VStack(spacing: 0) {
            if let segments = chrome?.segments, !segments.isEmpty {
                selection(segments)
                    .allowsHitTesting(!covered)
                    .accessibilityHidden(covered)
                    .padding(.horizontal).padding(.vertical, 6)
            }
            Page(hub: hub, edgeToEdge: true)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { pageFrame = $0 }
        }
        .ignoresSafeArea(.keyboard, edges: .bottom)
        .background(hub.themeColor("page"))
        .background {
            if covered {
                // The page also extends *behind* the glass. Give the bar an
                // undimmed backdrop before applying the single native shade.
                Color.clear
                    .toolbarBackground(hub.themeColor("page") ?? Color(uiColor: .systemBackground), for: .navigationBar)
                    .toolbarBackground(.visible, for: .navigationBar)
            }
        }
        .navigationTitle(chrome?.screen.title ?? "Crosstalk")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(customBack)
        .toolbar {
            if let chrome {
                ToolbarItem(placement: .principal) {
                    // A covered screen intentionally has no action IDs. Preserve its
                    // title layout without retaining or dispatching the old action.
                    if chrome.screen.titleAct != nil || (covered && menuScreen == chrome.screen.id) {
                        Menu {
                            Button("Rename chat", systemImage: "pencil") {
                                guard !covered, let act = chrome.screen.titleAct, hub.chrome?.screen.titleAct == act else { return }
                                hub.act(act)
                            }
                        } label: {
                            HStack(spacing: 4) {
                                heading(chrome)
                                Image(systemName: "chevron.down.circle.fill")
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .allowsHitTesting(!covered)
                        .accessibilityHidden(covered)
                        .accessibilityShowsLargeContentViewer { expandedHeading(chrome) }
                    } else {
                        heading(chrome).accessibilityShowsLargeContentViewer { expandedHeading(chrome) }
                            .accessibilityHidden(covered)
                    }
                }
                if showsBack || !chrome.leading.isEmpty {
                    ToolbarItem(placement: .topBarLeading) {
                        HStack(spacing: 14) {
                            if covered && showsBack {
                                // Hiding the system back item also suppresses the interactive edge pop.
                                Image(systemName: "chevron.backward").font(.headline)
                                    .frame(minWidth: 30, minHeight: 40).accessibilityHidden(true)
                            } else if let back = chrome.back, !covered && customBack {
                                Button(back.label) { hub.act(back.act) }
                            }
                            Actions(items: chrome.leading, covered: covered, pick: choose)
                        }
                        .labelStyle(.iconOnly)
                        .allowsHitTesting(!covered)
                        .accessibilityHidden(covered)
                    }
                }
                if !chrome.trailing.isEmpty {
                    ToolbarItem(placement: .topBarTrailing) {
                        HStack(spacing: 14) {
                            Actions(items: chrome.trailing, covered: covered, pick: choose)
                        }
                        .labelStyle(.iconOnly)
                        .allowsHitTesting(!covered)
                        .accessibilityHidden(covered)
                    }
                }
                if !chrome.more.isEmpty {
                    ToolbarItem(placement: .topBarTrailing) {
                        Menu {
                            Actions(items: chrome.more, covered: covered, pick: choose)
                        } label: {
                            Label("More", systemImage: "ellipsis")
                        }
                        .allowsHitTesting(!covered)
                        .accessibilityHidden(covered)
                    }
                }
            }
        }
        .onChange(of: chrome?.rev, initial: true) { _, _ in
            guard !covered else { return }
            menuScreen = chrome?.screen.titleAct == nil ? nil : chrome?.screen.id
        }
        .modifier(ScreenSearch(hub: hub, search: covered || chrome?.search?.act == hub.list?.search?.act ? nil : chrome?.search))
    }

    private func heading(_ chrome: Chrome) -> some View {
        // Let the system scale the text. If both lines no longer fit in the
        // navigation bar, keep the title and expose the subtitle to VoiceOver.
        let subtitle = chrome.screen.subtitle ?? ""
        let title = Text(chrome.screen.title).font(.headline)
            .foregroundStyle(hub.themeColor("ink") ?? .primary)
        return ViewThatFits(in: .vertical) {
            if !subtitle.isEmpty {
                VStack(spacing: 0) {
                    title
                    Text(subtitle).font(.caption)
                        .foregroundStyle(hub.themeColor("ink2") ?? Color.primary.opacity(0.72))
                }
                .fixedSize(horizontal: false, vertical: true)
            }
            // Keep the bar's own size environment. Imposing the full device
            // setting here can put the title behind the Back button. Long
            // presses show both lines at the user's chosen accessibility size.
            title
        }
        .lineLimit(1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(chrome.screen.title))
        .accessibilityValue(Text(subtitle))
    }

    private func expandedHeading(_ chrome: Chrome) -> some View {
        VStack {
            Text(chrome.screen.title).font(.headline)
            if let subtitle = chrome.screen.subtitle, !subtitle.isEmpty {
                Text(subtitle).font(.subheadline)
            }
        }
        .multilineTextAlignment(.center)
        .lineLimit(nil)
        .dynamicTypeSize(textSize)
    }

    private func selection(_ items: [Item]) -> some View {
        Picker("Section", selection: Binding(get: { items.first { $0.on == true }?.act ?? "" }, set: choose)) {
            ForEach(items) { item in Text(item.label).tag(item.act) }
        }.pickerStyle(.segmented)
    }
}

private struct ScreenSearch: ViewModifier {
    let hub: Hub
    let search: Search?
    @State private var value = ""
    @FocusState private var editing: Bool
    func body(content: Content) -> some View {
        if let search {
            content.searchable(text: $value, prompt: search.label)
                .searchFocused($editing)
                .onChange(of: search.value, initial: true) { _, next in if !editing { value = next } }
                .onChange(of: value) { _, next in
                    if next != search.value { hub.act(search.act, value: next) }
                }
        } else { content }
    }
}
