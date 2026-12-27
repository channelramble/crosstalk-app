/// Tabs are selected by the page after its unsaved-changes check. A completed native pop
/// is the one navigation the stack initiates itself.
public struct PhoneNavigation: Equatable {
    public static let chats = "view.rooms"
    public private(set) var tab = Self.chats
    public private(set) var pushed = false
    private var back: String?
    private var covered = false

    public init() {}

    public mutating func sync(screen: String, modal: Bool, selected: String?, back: String?) {
        covered = modal
        self.back = modal ? nil : back
        if modal {
            if tab == Self.chats { pushed = true }
        } else if screen == "home" || screen == "rooms" {
            tab = Self.chats
            pushed = false
        } else if screen == "room" {
            tab = Self.chats
            pushed = true
        } else {
            if let selected { tab = selected }
            pushed = tab == Self.chats
        }
    }

    public mutating func finishPop(cancelled: Bool) -> String? {
        guard !cancelled, !covered, pushed else { return nil }
        pushed = false
        defer { back = nil }
        return back ?? Self.chats
    }
}
