#if os(iOS) && !CT_PREVIEW
import XCTest

/// The app people get, not its preview: Scripts/opening.py.
final class Opening: XCTestCase {
    @MainActor func testNotifications() throws {
        let link = try XCTUnwrap(ProcessInfo.processInfo.environment["CT_OPENING_LINK"])
        let app = XCUIApplication(), system = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        app.launch()
        let address = app.descendants(matching: .any)["Computer address or pairing link"].firstMatch
        XCTAssert(address.waitForExistence(timeout: 30), "The app didn't ask for a computer.")
        address.tap()
        app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 60) + link + "\n")
        let connect = app.buttons["Connect"].firstMatch
        if connect.waitForExistence(timeout: 3), connect.isHittable { connect.tap() }
        let list = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Garden planner'")).firstMatch
        XCTAssert(list.waitForExistence(timeout: 30), "The chats didn't come.")

        app.tabBars.buttons["Settings"].tap()
        let device = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'This device'")).firstMatch
        XCTAssert(device.waitForExistence(timeout: 10))
        device.tap()
        let notifications = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Notifications on this device'")).firstMatch
        XCTAssert(notifications.waitForExistence(timeout: 10))
        let allow = system.buttons["Allow"].firstMatch
        // The first tap can come while the page still slides in.
        for _ in 0..<3 where !allow.exists {
            notifications.tap()
            _ = allow.waitForExistence(timeout: 10)
        }
        XCTAssert(allow.exists, "iOS wasn't asked for notifications.")
        allow.tap()

        for time in 1...2 {
            app.terminate()
            app.launch()
            stays(app, "opening it again, time \(time)")
            tapNotification(in: system)
            stays(app, "a notification was tapped while it's open, time \(time)")
            XCUIDevice.shared.press(.home)
            tapNotification(in: system)
            stays(app, "a notification was tapped while it's in the background, time \(time)")
            app.terminate()
            tapNotification(in: system)
            stays(app, "a notification opened it, time \(time)")
        }
    }

    /// The script sends one every few seconds. A banner that's on its way out can't be tapped: then it's the next one.
    @MainActor private func tapNotification(in system: XCUIApplication) {
        let banner = system.descendants(matching: .any)["NotificationShortLookView"].firstMatch
        for _ in 0..<5 {
            guard banner.waitForExistence(timeout: 20) else { continue }
            if banner.isHittable { return banner.tap() }
        }
        XCTFail("No notification came.")
    }

    @MainActor private func stays(_ app: XCUIApplication, _ after: String) {
        XCTAssert(app.wait(for: .runningForeground, timeout: 10), "The app wasn't there after \(after).")
        XCTAssertFalse(app.wait(for: .notRunning, timeout: 4), "The app closed after \(after).")
    }
}
#endif
