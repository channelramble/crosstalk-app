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
@MainActor @Test func openingSavedUpdateRequiresVerifiedBytesAndNativeIntent() throws {
    let dir = URL.temporaryDirectory.appending(component: UUID().uuidString)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: dir) }
    let copy = dir.appending(component: AppUpdate.name)
    let bytes = Data("sample archive".utf8)
    try bytes.write(to: copy)
    let plain = SharedResource(copy, action: .save)
    #expect(!plain.isMacUpdate)
    #expect(!plain.matchesUpdate(copy))
    let update = SharedResource(copy, action: .save, verifiedHash: AppUpdate.digest(SHA256.hash(data: bytes)))
    #expect(update.matchesUpdate(copy))
    let custom = dir.appending(component: "new name.zip")
    try bytes.write(to: custom)
    #expect(update.matchesUpdate(custom))
    let renamed = dir.appending(component: "untrusted.command")
    try bytes.write(to: renamed)
    #expect(!update.matchesUpdate(renamed))
    try Data("changed bytes".utf8).write(to: copy)
    #expect(!update.matchesUpdate(copy))
}
#endif
