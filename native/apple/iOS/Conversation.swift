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

    /// How wide a button beside the title is: the rest of the bar is the title's.
    private static let button: CGFloat = 34
    /// What a phone's bar leaves its title: all but Back and the capsule around the chat's own buttons, a gap beside each
    /// and the margins. On its side the bar goes a little further out beside the camera than the page's words.
    private func titleRoom(_ chrome: Chrome) -> CGFloat {
        let camera = hub.webView.window?.safeAreaInsets.left ?? 0
        let margin = max(16, camera - 24) - camera
        let buttons = CGFloat(chrome.trailing.count + (chrome.more.isEmpty ? 0 : 1))
        return max(44, pageFrame.width - 2 * margin - 56 - (buttons == 0 ? 0 : buttons * Self.button + 44))
    }
    private static let phone = UIDevice.current.userInterfaceIdiom == .phone

    /// The bar's symbols are plain, as on the web: the accent is for what's on or asks for something.
    private var ink: Color { hub.themeColor("ink") ?? .primary }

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
                // A phone on its side: the page goes on beside the camera, and its bar with it. It keeps what's read and
                // pressed clear of there itself.
                .ignoresSafeArea(.container, edges: Self.phone ? .horizontal : [])
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { pageFrame = $0 }
                // Over the page, so nothing in it jumps when the connection comes and goes.
                .overlay(alignment: .top) { ConnectionNotes(hub).allowsHitTesting(!covered) }
        }
        .ignoresSafeArea(.keyboard, edges: .bottom)
        // Beside the camera too, when the phone lies on its side.
        .background(hub.themeColor("page") ?? Color(uiColor: .systemBackground), ignoresSafeAreaEdges: .all)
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
                    // title without retaining or dispatching the old action.
                    if chrome.screen.titleAct != nil || (covered && menuScreen == chrome.screen.id) {
                        Button {
                            guard !covered, let act = chrome.screen.titleAct, hub.chrome?.screen.titleAct == act else { return }
                            hub.act(act)
                        } label: { heading(chrome) }
                        .buttonStyle(.plain)
                        .allowsHitTesting(!covered)
                        .accessibilityHidden(covered)
                        .accessibilityHint("Renames the chat")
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
                                Button(back.label, systemImage: "chevron.backward") { hub.act(back.act) }.font(.headline)
                            }
                            Actions(items: chrome.leading, covered: covered, pick: choose)
                        }
                        .labelStyle(.iconOnly)
                        .tint(ink)
                        .allowsHitTesting(!covered)
                        .accessibilityHidden(covered)
                    }
                }
                if !chrome.trailing.isEmpty || !chrome.more.isEmpty {
                    ToolbarItem(placement: .topBarTrailing) {
                        HStack(spacing: 0) {
                            Actions(items: chrome.trailing, covered: covered, size: Self.button, pick: choose)
                            if !chrome.more.isEmpty {
                                Menu {
                                    Actions(items: chrome.more, covered: covered, pick: choose)
                                } label: {
                                    Label("More", systemImage: "ellipsis").frame(width: Self.button, height: 44).contentShape(Rectangle())
                                }
                            }
                        }
                        .labelStyle(.iconOnly)
                        .tint(ink)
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
        Heading(screen: chrome.screen, paint: hub.paint)
            // The bar asks its title for its size once, and again when a phone turns on its side. After a swipe back that's
            // let go halfway it takes that size as it is, so it has to be the room there really is.
            .frame(idealWidth: Self.phone && chrome.screen.id == "room" ? titleRoom(chrome) : nil)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(chrome.screen.title))
            .accessibilityValue(Text(chrome.screen.subtitle ?? ""))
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

/// What this screen is. A chat has its agent's picture with its state, its name and the line below it in one capsule of
/// glass. It fills the space between Back and the chat's own buttons and never goes under them: a long name ends in "…",
/// as on the web.
private struct Heading: View {
    let screen: CrosstalkKit.Screen
    let paint: Paint

    var body: some View {
        if screen.id == "room" {
            HStack(spacing: 9) {
                if let mark = screen.mark {
                    AgentAvatar(marks: [mark], size: 30, dot: paint.state(screen.state), ground: paint["page"])
                }
                VStack(alignment: .leading, spacing: 0) {
                    title.font(.system(size: 15, weight: .semibold))
                    if let words = screen.subtitle, !words.isEmpty {
                        Text(words).font(.system(size: 12)).foregroundStyle((paint["ink"] ?? .primary).opacity(0.78))
                    }
                }
                .lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.leading, 7).padding(.trailing, 14)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Capsule())
            .accessibilityShowsLargeContentViewer { title }
            // Behind it, not around it: glass tints what's drawn in it, and the picture keeps its own colours.
            .background { Color.clear.modifier(GlassCapsule()) }
        } else { title.font(.headline).lineLimit(1) }
    }
    private var title: Text { Text(screen.title).foregroundStyle(paint["ink"] ?? .primary) }
}

/// The system's glass, or the material its bars had before it.
struct GlassCapsule: ViewModifier {
    @ViewBuilder func body(content: Content) -> some View {
        if #available(iOS 26, *) { content.glassEffect(.regular.interactive(), in: .capsule) }
        else { content.background(.thinMaterial, in: Capsule()) }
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
