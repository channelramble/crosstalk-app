import CryptoKit
import Foundation
import Testing
@testable import CrosstalkKit

@Test func appUpdatesVerifyManifestAndArchiveTogether() throws {
    let signing = Curve25519.Signing.PrivateKey()
    var spki = Data(base64Encoded: "MCowBQYDK2VwAyEA")!
    spki.append(signing.publicKey.rawRepresentation)
    let key = spki.base64EncodedString()
    let hash = AppUpdate.digest(SHA256.hash(data: Data("fixture".utf8)))
    let json = Data("""
        {"version":"1.1.0","files":{"\(AppUpdate.target)":{"name":"\(AppUpdate.name)","size":7,"sha256":"\(hash)"}}}
        """.utf8)
    let list = Data("""
        \(AppUpdate.digest(SHA256.hash(data: json)))  apps.json
        \(hash)  \(AppUpdate.name)

        """.utf8)
    let sig = try signing.signature(for: list).base64EncodedData()
    let result = try AppUpdate.verify(list: list, signature: sig, json: json, current: "1.0.0", keys: [key])
    #expect(result.name == AppUpdate.name && result.size == 7)
    #expect(throws: (any Error).self) {
        try AppUpdate.verify(list: list, signature: sig, json: json, current: "1.1.0", keys: [key])
    }
    #expect(throws: (any Error).self) {
        try AppUpdate.verify(list: list, signature: sig, json: json + Data(" ".utf8), current: "1.0.0", keys: [key])
    }
    #expect(throws: (any Error).self) {
        try AppUpdate.verify(list: list, signature: sig, json: json, current: "1.0.0")
    }
    #expect(AppUpdate("v1.0.2") != nil)
    #expect(AppUpdate("v1.0.2/other") == nil)
    #expect(!AppUpdate.allowed(URL(string: "https://github.com.invalid/")))
    #expect(!AppUpdate.allowed(URL(string: "http://github.com/")))
    #expect(AppUpdate.allowed(URL(string: "https://release-assets.githubusercontent.com/")))
}

@Test func portableAttachmentDisplayNames() {
    let origin = "https://example.invalid"
    let session = Session(machines: [.init(key: "", name: "Garden", url: origin, token: "fixture", home: true)])
    for label in ["garden.command", "link.LNK", "launch.desktop", "NUL.txt", "garden\u{202e}txt"] {
        let file = FileRequest(url: origin + "/api/chats/a/export.md", name: label)
        #expect(file.resolve(.save, session: session) != nil)
        #expect(file.resolve(.share, session: session) != nil)
        #expect(file.resolve(.preview, session: session) == nil)
        #expect(FileRequest.safeName(FileRequest.cleanName(label)))
    }
}

#if os(macOS)
/// A small app of its own, signed the way a release without a certificate is.
private func sampleApp(_ name: String, version: String, in folder: URL) throws -> URL {
    let app = folder.appending(component: name, directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: app.appending(path: "Contents/MacOS"), withIntermediateDirectories: true)
    try FileManager.default.copyItem(at: URL(filePath: "/usr/bin/true"), to: app.appending(path: "Contents/MacOS/Sample"))
    let info: NSDictionary = ["CFBundleIdentifier": "app.crosstalk.sample", "CFBundleExecutable": "Sample",
                              "CFBundlePackageType": "APPL", "CFBundleShortVersionString": version, "LSMinimumSystemVersion": "15.0"]
    try info.write(to: app.appending(path: "Contents/Info.plist"))
    try sh("/usr/bin/codesign", "--force", "--sign", "-", app.path)
    return app
}

private func sh(_ program: String, _ arguments: String...) throws {
    let process = Process()
    process.executableURL = URL(filePath: program)
    process.arguments = arguments
    process.standardError = FileHandle.nullDevice
    try process.run()
    process.waitUntilExit()
    #expect(process.terminationStatus == 0)
}

private func version(of app: URL) -> String? {
    NSDictionary(contentsOf: app.appending(path: "Contents/Info.plist"))?["CFBundleShortVersionString"] as? String
}

@Test func aFetchedAppIsUnpackedCheckedAndSwappedIn() async throws {
    let folder = URL.temporaryDirectory.appending(component: UUID().uuidString)
    let applications = folder.appending(component: "Applications"), work = folder.appending(component: "Updates")
    for part in [applications, work] { try FileManager.default.createDirectory(at: part, withIntermediateDirectories: true) }
    defer { try? FileManager.default.removeItem(at: folder) }
    let installed = try sampleApp("Crosstalk.app", version: "1.0.0", in: applications)
    let release = try sampleApp("Crosstalk.app", version: "1.1.0", in: folder)
    let zip = work.appending(component: AppUpdate.name)
    try sh("/usr/bin/ditto", "-c", "-k", "--keepParent", release.path, zip.path)

    let new = try await SelfUpdate.unpack(zip, in: work, as: "app.crosstalk.sample", version: "1.1.0")
    #expect(version(of: new) == "1.1.0")
    #expect(!FileManager.default.fileExists(atPath: zip.path))
    #expect(getxattr(new.path, "com.apple.quarantine", nil, 0, 0, 0) == -1)
    // Another app, another version, or one that was changed after it was signed.
    #expect(throws: SelfUpdate.Problem.self) { try SelfUpdate.check(new, as: "app.crosstalk.other", version: "1.1.0") }
    #expect(throws: SelfUpdate.Problem.self) { try SelfUpdate.check(new, as: "app.crosstalk.sample", version: "1.2.0") }

    let place = try SelfUpdate.replaceable(installed)
    let old = try SelfUpdate.swap(new, place)
    #expect(version(of: installed) == "1.1.0" && version(of: old) == "1.0.0")
    // And back, as when the new one doesn't start.
    _ = try SelfUpdate.swap(old, place)
    #expect(version(of: installed) == "1.0.0")
    try Data("changed".utf8).write(to: new.appending(path: "Contents/extra"))
    #expect(throws: SelfUpdate.Problem.self) { try SelfUpdate.check(new, as: "app.crosstalk.sample", version: "1.1.0") }
}

@Test func anAppThatCantBeReplacedSaysWhy() throws {
    for path in ["/private/var/folders/x/AppTranslocation/ABC/d/Crosstalk.app", "/Volumes/Crosstalk/Crosstalk.app", "/usr/bin/true"] {
        #expect(throws: SelfUpdate.Problem.self) { try SelfUpdate.replaceable(URL(filePath: path)) }
    }
    #expect(throws: SelfUpdate.Problem.self) { try SelfUpdate.replaceable(URL(filePath: "/System/Applications/Calculator.app")) }
}

@MainActor @Test func anUpdateThatDidntStartIsSaidOnceAndNotTriedAgain() throws {
    let name = "crosstalk-test-" + UUID().uuidString
    let settings = try #require(UserDefaults(suiteName: name))
    defer { settings.removePersistentDomain(forName: name) }
    let folder = URL.temporaryDirectory.appending(component: name)
    let updates = SelfUpdate(place: URL(filePath: "/usr/bin/true"), folder: folder, settings: settings)
    #expect(updates.automatic && updates.message["step"] as? String == "none")
    settings.set("9.9.9 v9.9.9", forKey: "update-tried")
    updates.launched()
    #expect(updates.message["step"] as? String == "failed" && updates.message["version"] as? String == "9.9.9")
    let release = try #require(AppUpdate("v9.9.9"))
    updates.offered(release, now: false)
    #expect(updates.message["step"] as? String == "failed")
    updates.automatic = false
    #expect(updates.message["auto"] as? Bool == false)
}
#endif
