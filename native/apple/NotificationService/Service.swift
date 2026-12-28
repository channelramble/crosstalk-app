import Foundation
import UserNotifications
#if os(watchOS)
import WidgetKit
#endif

/// Authentication and decryption are entirely local. A failure retains the hub's generic alert.
final class Service: UNNotificationServiceExtension {
    override func didReceive(_ request: UNNotificationRequest,
                             withContentHandler completion: @escaping (UNNotificationContent) -> Void) {
        guard let encrypted = request.content.userInfo["encrypted"] as? String,
              let (machine, packet) = AppleKeys.open(encrypted),
              let note = try? JSONDecoder().decode(Note.self, from: packet),
              let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
            completion(request.content)
            return
        }
        do {
            try note.route(machine: machine).apply(note, to: content)
            #if os(watchOS)
            // What it says is on the watch face too.
            WidgetCenter.shared.reloadAllTimelines()
            #endif
            completion(content)
        } catch {
            completion(request.content)
        }
    }
}
