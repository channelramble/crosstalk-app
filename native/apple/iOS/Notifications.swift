import BackgroundTasks
import CrosstalkKit
import UIKit

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        #if !CT_PREVIEW
        // First of all: with notifications on, starting them asks for the next look in the background, and iOS ends an
        // app that asks for one before it has said what to run.
        Notifications.canRefresh = BGTaskScheduler.shared.register(forTaskWithIdentifier: Notifications.refreshTask, using: .main) { task in
            let worker = Task { @MainActor in
                await Notifications.refresh()
                await WorkStatus.shared.refresh()
                task.setTaskCompleted(success: !Task.isCancelled)
            }
            // Called wherever iOS happens to be, not on the main thread.
            task.expirationHandler = { @Sendable in worker.cancel() }
        }
        Notifications.start()
        WatchLink.shared.start()
        #endif
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        #if !CT_PREVIEW
        Notifications.register(deviceToken)
        #endif
    }

    func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any])
        async -> UIBackgroundFetchResult {
        #if CT_PREVIEW
        return .noData
        #else
        return await Notifications.background(userInfo)
        #endif
    }
}
