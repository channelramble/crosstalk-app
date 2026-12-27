#if CT_PREVIEW
import Foundation
import WebKit

/// All milestones use the host's monotonic clock, from just before WKWebView.load.
/// Both paths finish in a script message callback, independent of the test's polling rate.
struct StartupTiming {
    private let start = ProcessInfo.processInfo.systemUptime
    private(set) var firstListMS: Int?
    private(set) var milestones: [String: Int] = [:]
    var elapsed: Int { Int((ProcessInfo.processInfo.systemUptime - start) * 1000) }

    mutating func mark(_ key: String) {
        if firstListMS == nil, milestones[key] == nil { milestones[key] = elapsed }
    }

    mutating func finish(arrival: Int? = nil) {
        guard firstListMS == nil else { return }
        let now = elapsed
        firstListMS = now
        if let arrival {
            milestones["listReceivedMs"] = arrival
            milestones["decodeMs"] = now - arrival
        }
    }
}

@MainActor private final class BrowserListObserver: NSObject, WKScriptMessageHandler {
    weak var hub: Hub?
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let hub, hub.validSource(message.webView, frame: message.frameInfo),
              message.body as? String == "populated" else { return }
        hub.timing.finish()
    }
}

extension Hub {
    /// Time the production site's normal browser path against the same synthetic session.
    /// The paired keys are supplied only to this page's in-memory storage facade.
    public func browserTiming(code: String, reloads: Bool) async throws -> [Int] {
        let address = "http://127.0.0.1:18451"
        let pairing = try Pairing(address: address, code: code)
        let session = try await pairing.connect(device: "Browser")
        guard let home = session.home, home.url == address, !webView.configuration.websiteDataStore.isPersistent,
              let url = URL(string: address + "/") else { throw Pairing.Failure.address }
        prepareBrowser(pairing.origin)
        let machines: [String: Any] = [
            "active": "", "list": [["baseUrl":"", "token":home.token, "deviceName":home.name]]
        ]
        let data = try JSONSerialization.data(withJSONObject: machines)
        let config = webView.configuration
        let source = """
        (() => {
          if (window !== top || location.origin !== "http://127.0.0.1:18451" || location.pathname !== "/") return;
          const memory = new Map([["crosstalk.machines.v1", JSON.stringify(\(String(decoding: data, as: UTF8.self)))],
                                  ["crosstalk.conn.v1", null]]);
          const { getItem, setItem } = Storage.prototype;
          Storage.prototype.getItem = function(key) {
            return memory.has(key) ? memory.get(key) : getItem.call(this, key);
          };
          Storage.prototype.setItem = function(key, value) {
            if (memory.has(key)) memory.set(key, value);
            else setItem.call(this, key, value);
          };
          const observer = new MutationObserver(() => {
            if (document.querySelector('.csb-chat, [aria-label="Recent chats"] .list-row')) {
              observer.disconnect();
              if (!window.crosstalkNative) window.webkit.messageHandlers.ctBrowserList.postMessage("populated");
            }
          });
          observer.observe(document, {childList:true, subtree:true});
        })()
        """
        let observer = BrowserListObserver()
        observer.hub = self
        config.userContentController.add(observer, name: "ctBrowserList")
        defer { config.userContentController.removeScriptMessageHandler(forName: "ctBrowserList") }
        config.userContentController.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart,
                                                                 forMainFrameOnly: true))
        var times: [Int] = []
        for _ in 0..<(reloads ? 3 : 1) {
            timing = StartupTiming()
            webView.load(URLRequest(url: url))
            for _ in 0..<750 {
                if firstListMS != nil { break }
                try await Task.sleep(for: .milliseconds(20))
            }
            guard let firstListMS else { throw Pairing.Failure.unavailable }
            times.append(firstListMS)
        }
        return times
    }
}
#endif
