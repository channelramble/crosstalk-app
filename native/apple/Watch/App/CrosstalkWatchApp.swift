import SwiftUI
import WatchKit

@main
struct CrosstalkWatchApp: App {
    @WKApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var model = Model.shared

    var body: some Scene {
        WindowGroup {
            ChatsView()
                .environment(model)
                .onOpenURL { url in
                    // crosstalk-watch://chat/<computer>/<chat>, from a complication.
                    let parts = url.pathComponents.filter { $0 != "/" }
                    if url.host() == "chat", parts.count == 2, model.computer(parts[0]) != nil { model.open(parts[1], parts[0]) }
                    else { model.path = [] }
                }
        }
    }
}

final class AppDelegate: NSObject, WKApplicationDelegate {
    func applicationDidFinishLaunching() {
        Notices.shared.start()
        Model.shared.start()
    }
    func didRegisterForRemoteNotifications(withDeviceToken deviceToken: Data) { Notices.shared.registered(deviceToken) }
    func didReceiveRemoteNotification(_ userInfo: [AnyHashable: Any]) async -> WKBackgroundFetchResult { await Notices.shared.background(userInfo) }
}
