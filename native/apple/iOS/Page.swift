import CrosstalkKit
import SwiftUI
import WebKit

/// The page stays inside one surface for the lifetime of the workspace. UIKit reports when a
/// navigation destination actually enters the window, including the result of an interactive pop.
struct Page: UIViewRepresentable {
    let hub: Hub
    let edgeToEdge: Bool
    var standby = false
    @EnvironmentObject private var owner: PageOwner
    @Environment(\.scenePhase) private var phase

    func makeUIView(context: Context) -> PageSlot {
        PageSlot(owner: owner, standby: standby)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: PageSlot, context: Context) -> CGSize? {
        guard let width = proposal.width, let height = proposal.height, width.isFinite, height.isFinite else { return nil }
        return CGSize(width: width, height: height)
    }

    func updateUIView(_ slot: PageSlot, context: Context) {
        slot.update(hub, active: phase == .active, edgeToEdge: edgeToEdge)
    }
}

@MainActor final class PageOwner: ObservableObject {
    let surface = BrowserFrame()
    weak var standby: PageSlot?
    weak var visible: PageSlot?

    func enter(_ slot: PageSlot) {
        if slot.standby { standby = slot } else { visible = slot }
        position()
    }

    func leave(_ slot: PageSlot) {
        if visible === slot { visible = nil }
        if standby === slot { standby = nil }
        position()
    }

    func position() {
        guard let destination = visible ?? standby, destination.window != nil, let hub = destination.hub else { return }
        if surface.superview !== destination {
            surface.frame = destination.bounds
            surface.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            destination.addSubview(surface)
        }
        // SwiftUI hides the standby slot, but WebKit exposes a separate accessibility
        // tree. Its controls must not be reachable behind the native chat list.
        surface.accessibilityElementsHidden = destination.standby
        hub.webView.accessibilityElementsHidden = destination.standby
        surface.present(hub, active: destination.active, edgeToEdge: destination.edgeToEdge)
    }
}

final class PageSlot: UIView {
    weak var owner: PageOwner?
    weak var hub: Hub?
    let standby: Bool
    var active = false
    var edgeToEdge = false

    init(owner: PageOwner, standby: Bool) {
        self.owner = owner
        self.standby = standby
        super.init(frame: .zero)
    }
    required init?(coder: NSCoder) { nil }
    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { owner?.leave(self) } else { owner?.enter(self) }
    }
    func update(_ hub: Hub, active: Bool, edgeToEdge: Bool) {
        self.hub = hub
        self.active = active
        self.edgeToEdge = edgeToEdge
        owner?.position()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if window != nil, !standby, owner?.visible == nil { owner?.enter(self) }
        if let surface = owner?.surface, surface.superview === self { surface.frame = bounds }
    }
}

final class BrowserFrame: UIView {
    private weak var hub: Hub?
    private var active = false
    private var underBars = false

    func present(_ hub: Hub, active: Bool, edgeToEdge: Bool) {
        self.hub = hub
        self.active = active
        underBars = edgeToEdge
        let webView = hub.webView
        if webView.superview !== self {
            backgroundColor = .systemBackground
            keyboardLayoutGuide.usesBottomSafeArea = false
            keyboardLayoutGuide.followsUndockedKeyboard = false
            webView.translatesAutoresizingMaskIntoConstraints = true
            webView.scrollView.contentInsetAdjustmentBehavior = .never
            webView.scrollView.isScrollEnabled = false
            webView.scrollView.bounces = false
            webView.inputAssistantItem.leadingBarButtonGroups = []
            webView.inputAssistantItem.trailingBarButtonGroups = []
            addSubview(webView)
            // Moving a view between navigation destinations can leave the keyboard guide
            // temporarily empty. Keep layout notifications without constraining WebKit to a
            // zero-height guide, which collapsed the entire chat on opening a sheet.
            let track = UIView()
            track.isHidden = true
            track.translatesAutoresizingMaskIntoConstraints = false
            addSubview(track)
            NSLayoutConstraint.activate([
                track.topAnchor.constraint(equalTo: keyboardLayoutGuide.topAnchor),
                track.leadingAnchor.constraint(equalTo: leadingAnchor),
                track.widthAnchor.constraint(equalToConstant: 0),
                track.heightAnchor.constraint(equalToConstant: 0)
            ])
        }
        setNeedsLayout()
    }

    override func safeAreaInsetsDidChange() {
        super.safeAreaInsetsDidChange()
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let hub, hub.webView.superview === self, let window else { return }
        let rect = convert(bounds, to: window)
        let keyboard = keyboardLayoutGuide.layoutFrame.intersection(bounds)
        let keyboardVisible = keyboard.height > 1 && keyboard.minY > 0 && keyboard.maxY >= bounds.maxY - 1
        let top = underBars ? max(0, rect.minY) : 0
        let bottom = underBars && !keyboardVisible ? max(0, window.bounds.maxY - rect.maxY) : 0
        let height = keyboardVisible ? keyboard.minY : bounds.height + bottom
        let frame = CGRect(x: 0, y: -top, width: bounds.width, height: height + top)
        if hub.webView.frame != frame { hub.webView.frame = frame }
        let safe = window.safeAreaInsets
        let screenTop = max(top, safeAreaInsets.top, safe.top - rect.minY + top)
        let screenBottom = max(bottom, safeAreaInsets.bottom, safe.bottom - (window.bounds.maxY - rect.maxY) + bottom)
        hub.state(active: active, width: bounds.width,
                  top: underBars ? screenTop : 0, bottom: underBars && !keyboardVisible ? screenBottom : 0,
                  left: underBars ? safeAreaInsets.left : 0, right: underBars ? safeAreaInsets.right : 0)
    }
}
