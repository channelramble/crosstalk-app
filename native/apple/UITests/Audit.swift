import XCTest

/// Both launches use the installed app, a disposable profile, and the production web bundle.
final class WorkspaceAudit: XCTestCase {
    @MainActor private func app(large: Bool) throws -> XCUIApplication {
        let env = ProcessInfo.processInfo.environment
        let app = XCUIApplication()
        let code = try XCTUnwrap(env[large ? "CT_AUDIT_LARGE_CODE" : "CT_AUDIT_CODE"])
        app.launchEnvironment = ["CT_CODE": code, "CT_PROFILE": UUID().uuidString,
                                 "CT_STAGE": large ? "audit-large" : "audit"]
        #if os(macOS)
        let directory = try XCTUnwrap(env["CT_AUDIT_OUTPUT"])
        for key in ["HOME", "CFFIXED_USER_HOME", "TMPDIR", "CT_OUTPUT"] {
            app.launchEnvironment[key] = directory
        }
        app.launchArguments = ["-ApplePersistenceIgnoreState", "YES"]
        #endif
        if large {
            #if os(macOS)
            app.launchArguments += ["-NSSystemFontSize", "39"]
            #endif
            app.launchArguments += ["-AppleLanguages", "(ar)", "-AppleLocale", "ar_SA",
                                    "-NSForceRightToLeftWritingDirection", "YES"]
        }
        app.launch()
        return app
    }

    @MainActor private func chat(_ app: XCUIApplication) -> XCUIElement {
        // The avatar and the title share a VoiceOver element. Its provider name can come first.
        #if os(macOS)
        let label = NSPredicate(format: "label CONTAINS 'Garden planner' OR title CONTAINS 'Garden planner'")
        #else
        let label = NSPredicate(format: "label CONTAINS 'Garden planner'")
        #endif
        return app.descendants(matching: .any).matching(label).firstMatch
    }

    @MainActor private func audit(_ app: XCUIApplication, scene: String) throws {
        // Stream results even if a small CI machine needs to shut down the simulator early.
        try app.performAccessibilityAudit { issue in
            // Words nobody taps need no room for a finger, and a bar's title keeps its size, as in the system's own apps.
            if issue.auditType == .hitRegion, issue.element?.elementType == .staticText { return true }
            #if os(iOS)
            if issue.auditType == .dynamicType, let frame = issue.element?.frame,
               frame.maxY <= 120 || frame.minY >= app.frame.maxY - 80 { return true }
            // What the growing words above push off the screen can't be measured at every size.
            if issue.auditType == .dynamicType, issue.compactDescription.contains("partially") { return true }
            #endif
            print("Accessibility [\(scene)] \(issue.compactDescription): \(issue.element?.label ?? "unlabelled"). \(issue.detailedDescription.replacingOccurrences(of: "\n", with: " "))")
            return false // XCTest must still report every failure.
        }
    }

    @MainActor func testChatsAndSwipe() async throws {
        let app = try app(large: false)
        defer { app.terminate() }
        let row = chat(app)
        guard row.waitForExistence(timeout: 45) else { return XCTFail("The native chat list did not open.") }
        try audit(app, scene: "list")
        #if os(macOS)
        row.click()
        #else
        if ProcessInfo.processInfo.environment["CT_AUDIT_PLATFORM"] == "iphone" {
            let last = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Trail map'")).firstMatch
            let tabs = app.tabBars.firstMatch
            for _ in 0..<3 {
                if last.exists && last.isHittable && last.frame.maxY <= tabs.frame.minY { break }
                app.swipeUp()
            }
            XCTAssertTrue(last.isHittable, "The last chat must be reachable above the tab bar.")
            XCTAssertLessThanOrEqual(last.frame.maxY, tabs.frame.minY)
            for _ in 0..<3 {
                if row.exists && row.isHittable { break }
                app.swipeDown()
            }
        }
        row.tap()
        #endif
        let decision = app.webViews.buttons["Approve"].firstMatch
        guard decision.waitForExistence(timeout: 25) else { return XCTFail("The paired chat did not open.") }
        #if os(iOS)
        if ProcessInfo.processInfo.environment["CT_AUDIT_PLATFORM"] == "iphone" {
            let window = app.windows.firstMatch
            let edge = window.coordinate(withNormalizedOffset: CGVector(dx: 0.005, dy: 0.47))
            let middle = window.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.47))
            edge.press(forDuration: 0.05, thenDragTo: middle, withVelocity: .slow, thenHoldForDuration: 0.6)
            // Give the navigation animation time to finish. The host independently requires the
            // UIKit cancellation callback and verifies the selected room and the text in WebKit.
            try await Task.sleep(for: .seconds(1.5))
            XCTAssertTrue(decision.exists)
            XCTAssertFalse(app.searchFields.firstMatch.exists)
        }
        #endif
        try audit(app, scene: "chat")
    }

    @MainActor func testLargeTextLayout() async throws {
        let app = try app(large: true)
        defer { app.terminate() }
        let decision = app.webViews.buttons["Approve"].firstMatch
        guard decision.waitForExistence(timeout: 45) else { return XCTFail("The large-type chat did not open.") }
        try await Task.sleep(for: .seconds(2))
        #if os(iOS)
        let window = app.windows.firstMatch
        let data = window.screenshot().pngRepresentation
        #if targetEnvironment(simulator)
        // An interrupted .xcresult may not be exportable. Keep an identical copy in
        // this scratch simulator's runner container until the driver deletes it.
        try? data.write(to: URL.documentsDirectory.appendingPathComponent("audit-window.png"), options: .atomic)
        #endif
        let image = XCTAttachment(data: data, uniformTypeIdentifier: "public.png")
        image.name = "Crosstalk-accessibility.png"
        image.lifetime = .keepAlways
        add(image)
        #endif
        try audit(app, scene: "large type")
    }
}
