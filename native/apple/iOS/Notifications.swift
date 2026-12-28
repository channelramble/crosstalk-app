import BackgroundTasks
import CrosstalkKit
import UIKit

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        #if !CT_PREVIEW
        Notifications.start()
        WatchLink.shared.start()
        BGTaskScheduler.shared.register(forTaskWithIdentifier: "app.crosstalk.ios.refresh", using: .main) { task in
            let worker = Task { @MainActor in
                await Notifications.refresh()
                await WorkStatus.shared.refresh()
                task.setTaskCompleted(success: !Task.isCancelled)
            }
            task.expirationHandler = { worker.cancel() }
        }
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
