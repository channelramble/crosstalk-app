import Foundation
import os

struct FileFailure: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
    static let missing = Self("This file isn’t on the computer any more, or can’t be opened.")

    static func refused(status: Int, data: Data, upload: Bool) -> Self {
        if let message = Pairing.message(in: data) { return Self(message) }
        if [502, 503].contains(status) { return Self(Pairing.responseError(status: status).localizedDescription) }
        guard upload else { return .missing }
        switch status {
        case 413: return Self("This computer rejected the file size. Choose a smaller file.")
        case 507: return Self("There isn’t enough free space on the computer for this upload.")
        default: return Self("The computer didn’t accept this file. Check the chat and try again.")
        }
    }

    static func describe(_ error: Error) -> String {
        if let failure = error as? Self { return failure.localizedDescription }
        if let network = error as? URLError {
            switch network.code {
            case .badServerResponse, .badURL, .fileIsDirectory, .fileDoesNotExist, .noPermissionsToReadFile:
                return missing.localizedDescription
            case .cancelled: return "The transfer stopped. Check the chat before trying again."
            default: return Pairing.error(for: network).localizedDescription
            }
        }
        if error is DecodingError { return "The computer didn’t confirm the upload. Check the chat and try again." }
        return error.localizedDescription
    }

    static let size = Self("This file exceeds the 512 MB limit. Choose a smaller file or open it on your computer.")
    static let preview = Self("This kind of file can’t be previewed. Choose Save or Share instead.")
}

typealias ProgressCallback = @MainActor @Sendable (Int64, Int64) -> Void

/// An authenticated transfer may exceed the usual request lifetime, but can never follow a redirect.
final class FileTransfer: NSObject, URLSessionDownloadDelegate {
    static let maximum: Int64 = 512 * 1024 * 1024
    private let oversized = OSAllocatedUnfairLock(initialState: false)
    private let callback: ProgressCallback?
    var exceeded: Bool { oversized.withLock { $0 } }
    init(_ callback: ProgressCallback?) { self.callback = callback }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {}
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                    totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        if totalBytesExpectedToWrite > Self.maximum || totalBytesWritten > Self.maximum {
            oversized.withLock { $0 = true }
            downloadTask.cancel()
        } else if let callback {
            Task { @MainActor in callback(totalBytesWritten, totalBytesExpectedToWrite) }
        }
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64,
                    totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        if let callback { Task { @MainActor in callback(totalBytesSent, totalBytesExpectedToSend) } }
    }
}
