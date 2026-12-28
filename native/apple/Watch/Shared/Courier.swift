import Foundation

/// Why something didn't work, in words for the person.
enum Trouble: Error, Equatable {
    /// Neither the internet nor the iPhone led to the computer.
    case away
    /// The computer doesn't know this watch: it was signed out, or it's a different Crosstalk now.
    case stranger
    case said(String, code: String?)
}

/// Brings a sealed request to a computer and its answer back: straight to the computer's entrance for this watch, where
/// there is one, or through the iPhone. Whoever carries it can't read it.
actor Courier {
    static let shared = Courier()

    enum Way: String, Sendable { case alone, phone }
    struct Reply<T: Sendable>: Sendable {
        /// Nil: nothing changed while it was waited for.
        let value: T?
        let rev: String?
        let door: URL?
        let way: Way
    }
    private struct Common: Decodable { let error, code, rev, door: String?; let now: Double?; let same: Bool? }

    /// The iPhone, near this watch. Set by the app: its complications and notifications are on their own.
    private var phone: (@Sendable (_ box: Data, _ url: String, _ limit: TimeInterval) async throws -> Data)?
    func use(phone: @escaping @Sendable (Data, String, TimeInterval) async throws -> Data) { self.phone = phone }

    /// How far this watch's clock is from the computer's, once that has said so.
    private var ahead: TimeInterval = 0

    private let web: URLSession = {
        let settings = URLSessionConfiguration.ephemeral
        settings.requestCachePolicy = .reloadIgnoringLocalCacheData
        settings.httpAdditionalHeaders = ["User-Agent": "Crosstalk"]
        settings.httpShouldSetCookies = false
        return URLSession(configuration: settings, delegate: Straight(), delegateQueue: nil)
    }()
    /// The request goes where it was sent and nowhere else.
    private final class Straight: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) { completionHandler(nil) }
    }

    func ask<T: Decodable & Sendable>(_ what: Asked, _ computer: Computer, _ type: T.Type = T.self, limit: TimeInterval = 20) async throws -> Reply<T> {
        guard let kept = Shelf.kept, let key = try? WatchKey(kept.key),
              let seal = try? Seal(id: computer.id, secret: key, computer: computer.key) else { throw Trouble.stranger }
        do { return try await once(what, computer, seal, limit) }
        catch Trouble.said(_, code: "clock") { return try await once(what, computer, seal, limit) }
    }

    private func once<T: Decodable & Sendable>(_ what: Asked, _ computer: Computer, _ seal: Seal, _ limit: TimeInterval) async throws -> Reply<T> {
        let (data, way) = try await carry(what, computer, seal, limit)
        let common = try JSONDecoder().decode(Common.self, from: data)
        if let now = common.now, common.code == "clock" { ahead = now / 1000 - Date().timeIntervalSince1970 }
        if let error = common.error { throw Trouble.said(error, code: common.code) }
        return Reply(value: common.same == true ? nil : try JSONDecoder().decode(T.self, from: data), rev: common.rev,
                     door: common.door.flatMap(URL.init(string:)), way: way)
    }

    /// Where the entrance didn't answer a moment ago: the iPhone goes first for a while.
    private var shut: [String: Date] = [:]

    /// The entrance first: it's the same with and without the iPhone. If it's slow or closed and the iPhone is near, the
    /// iPhone passes on the same question, sealed anew (a computer takes each only once).
    private func carry(_ what: Asked, _ computer: Computer, _ seal: Seal, _ limit: TimeInterval) async throws -> (Data, Way) {
        guard let door = computer.door else { return try await beside(what, computer, seal) }
        if phone != nil, let since = shut[computer.url], since.timeIntervalSinceNow > -90, let answer = try? await beside(what, computer, seal) { return answer }
        try Task.checkCancellation()
        do {
            let answer = try await alone(what, door, seal, phone == nil ? limit : min(limit, 8))
            shut[computer.url] = nil
            return answer
        } catch {
            try Task.checkCancellation()
            guard phone != nil, let answer = try? await beside(what, computer, seal) else { throw error is Trouble ? error : Trouble.away }
            shut[computer.url] = Date()
            return answer
        }
    }

    private func sealed(_ what: Asked, _ seal: Seal) throws -> (Seal.Envelope, Data) {
        let e = try seal.seal(JSONEncoder().encode(what), at: Date().addingTimeInterval(ahead))
        return (e, try JSONEncoder().encode(e))
    }

    private func alone(_ what: Asked, _ door: URL, _ seal: Seal, _ limit: TimeInterval) async throws -> (Data, Way) {
        let (asked, body) = try sealed(what, seal)
        var request = URLRequest(url: door, timeoutInterval: (what.wait ?? 0) + limit)
        request.httpMethod = "POST"
        request.httpBody = body
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let (data, response) = try await web.data(for: request)
        let code = (response as? HTTPURLResponse)?.statusCode
        if code == 404 { throw Trouble.stranger }
        guard code == 200, let answer = try? JSONDecoder().decode(Seal.Answer.self, from: data) else { throw Trouble.away }
        return (try seal.open(answer, to: asked), .alone)
    }

    private func beside(_ what: Asked, _ computer: Computer, _ seal: Seal) async throws -> (Data, Way) {
        guard let phone else { throw Trouble.away }
        // The iPhone is woken for this, and may not stay awake for long.
        var what = what
        what.wait = what.wait.map { min($0, 8) }
        let (asked, body) = try sealed(what, seal)
        let answer = try JSONDecoder().decode(Seal.Answer.self, from: try await phone(body, computer.url, (what.wait ?? 0) + 15))
        return (try seal.open(answer, to: asked), .phone)
    }
}
