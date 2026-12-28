import CrosstalkKit
import SwiftUI

struct PhoneWorkspace: View {
    private enum Destination: Hashable { case conversation }
    private struct RootTab: Identifiable, Equatable {
        let id, label, symbol: String
        init(_ item: Item) { id = item.act; label = item.label; symbol = item.symbolName }
    }

    @ObservedObject var hub: Hub
    let list: ChatList
    @Binding var pageFrame: CGRect
    @State private var route = PhoneNavigation()
    @State private var path: [Destination] = []
    @State private var other: [RootTab] = []
    private var chats: String { PhoneNavigation.chats }
    private var modal: Bool { hub.chrome?.screen.modal == true }

    private var tab: Binding<String> {
        Binding(get: { route.tab }, set: { next in
            guard !modal, next != route.tab else { return }
            // The page can still cancel navigation for an unsaved edit.
            hub.act(next)
        })
    }

    private func follow(_ screen: String, modal: Bool, selected: String?, back: String?) {
        var next = route
        next.sync(screen: screen, modal: modal, selected: selected, back: back)
        if next != route { route = next }
        let expected: [Destination] = next.pushed ? [.conversation] : []
        if path != expected { path = expected }
    }

    private func synchronize() {
        guard let chrome = hub.chrome else { return }
        if !chrome.screen.modal {
            let tabs = chrome.tabs.isEmpty ? list.foot : chrome.tabs
            let next = tabs.filter { $0.act != chats }.map(RootTab.init)
            if next != other { other = next }
        }
        let selected = chrome.tabs.first(where: { $0.on == true })?.act
        follow(chrome.screen.id, modal: chrome.screen.modal, selected: selected, back: chrome.back?.act)
    }

    var body: some View {
        TabView(selection: tab) {
            Tab("Chats", systemImage: "bubble.left.and.bubble.right", value: chats) {
                NavigationStack(path: $path) {
                    Chats(hub: hub, list: list, sidebar: false)
                    .background { Tabs(gone: false).accessibilityHidden(true) }
                    .navigationDestination(for: Destination.self) { _ in
                        Conversation(hub: hub, pageFrame: $pageFrame).toolbar(.hidden, for: .tabBar)
                            .background { Tabs(gone: true).accessibilityHidden(true) }
                    }
                }
                // Also for a chat that's open as the app comes up: what's pushed before the tabs are drawn isn't asked.
                .toolbar(path.isEmpty ? .automatic : .hidden, for: .tabBar)
            }
            ForEach(other) { item in
                Tab(item.label, systemImage: item.symbol, value: item.id) {
                    NavigationStack {
                        if route.tab == item.id {
                            Conversation(hub: hub, pageFrame: $pageFrame)
                                .toolbar(modal ? .hidden : .automatic, for: .tabBar)
                        }
                    }
                }
            }
        }
        .onChange(of: path) { old, new in
            // A cancelled interactive swipe leaves the typed path unchanged. Page-initiated
            // navigation has already updated route and must never send its own action back.
            guard !old.isEmpty, new.isEmpty, route.pushed else { return }
            // A sheet can arrive during a swipe. Restore its underlying room
            // even if the in-flight transition finishes after it appeared.
            if modal { path = [.conversation]; return }
            if let act = route.finishPop(cancelled: false) { hub.act(act) }
        }
        .onChange(of: hub.chrome?.rev, initial: true) { _, _ in synchronize() }
    }
}

/// Sees to it that the tabs are there under the list and away under a chat. SwiftUI's own request is lost when a chat
/// opens while the tabs are still coming up: a slow start from a notification or a widget left them standing under it.
private struct Tabs: UIViewControllerRepresentable {
    let gone: Bool

    final class Probe: UIViewController {
        private let gone: Bool
        init(gone: Bool) { self.gone = gone; super.init(nibName: nil, bundle: nil) }
        required init?(coder: NSCoder) { nil }

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            look()
        }
        // Tabs that come or go change the room at the bottom.
        override func viewSafeAreaInsetsDidChange() {
            super.viewSafeAreaInsetsDidChange()
            look()
        }
        /// Now, and again once the screens stand still: a move may be on its way, and SwiftUI may have its say after this.
        private func look() {
            Task { @MainActor [weak self] in
                for wait in [0, 250, 500, 1000] {
                    try? await Task.sleep(for: .milliseconds(wait))
                    self?.settle()
                }
            }
        }
        private func settle() {
            // Not while one screen moves over the other: the swipe back may still be let go.
            guard viewIfLoaded?.window != nil, let stack = navigationController, stack.transitionCoordinator == nil,
                  (stack.viewControllers.count > 1) == gone, let tabs = tabBarController, tabs.isTabBarHidden != gone else { return }
            tabs.setTabBarHidden(gone, animated: !gone)
        }
    }
    func makeUIViewController(context: Context) -> Probe { Probe(gone: gone) }
    func updateUIViewController(_ probe: Probe, context: Context) {}
}
