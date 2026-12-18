import UIKit
import UniformTypeIdentifiers
import WebKit

/// The few things the wallet page asks of the app itself:
/// - which network it's on (real Monero or the free test network). The choice is kept here and handed to the page before any
///   of its scripts run; switching saves it and reloads the page, so the wallet engine starts fresh on the other network.
/// - free test coins from CypherFaucet's keyless API (built for testing), which doesn't let web pages call it directly.
/// - copying a secret (like the recovery words) to the clipboard. It stays off other devices and iOS clears it after 60 seconds.
/// - built-in Tor: switching it on or off, and how far along it is (TorService).
/// - notifications worked out by the wallet page (Notifier), and the camera QR scanner for paying (QRScanner).
final class AppBridge: NSObject, WKScriptMessageHandlerWithReply {
    static let networkKey = "walneroNet"
    weak var webView: WKWebView?

    /// "mainnet" or "stagenet".
    static var network: String {
        UserDefaults.standard.string(forKey: networkKey) == "stagenet" ? "stagenet" : "mainnet"
    }

    /// Runs before the page's own scripts on every load. Also hands over the iOS version: from iOS 26 every connection the app
    /// makes uses post-quantum encryption (X25519MLKEM768), and iOS 26 stopped putting its real version in the user agent.
    static func networkScript() -> WKUserScript {
        let os = ProcessInfo.processInfo.operatingSystemVersion.majorVersion
        return WKUserScript(source: "window.__walneroNet = '\(network)'; window.__walneroOS = \(os);", injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.securityOrigin.protocol == "walnero",
              let body = message.body as? [String: Any],
              let op = body["op"] as? String
        else { replyHandler(nil, "Not allowed"); return }

        switch op {
        case "setNet":
            let net = body["net"] as? String == "stagenet" ? "stagenet" : "mainnet"
            UserDefaults.standard.set(net, forKey: Self.networkKey)
            replyHandler(nil, nil)
            DispatchQueue.main.async {
                guard let web = self.webView else { return }
                web.configuration.userContentController.removeAllUserScripts()
                web.configuration.userContentController.addUserScript(Self.networkScript())
                web.load(URLRequest(url: URL(string: "walnero://app/index.html")!))
            }
        case "faucet":
            guard Self.network == "stagenet", let address = body["address"] as? String, !address.isEmpty else {
                replyHandler(["ok": false, "message": "Test coins only go to the test network."], nil)
                return
            }
            claim(address, replyHandler)
        case "copySecret":
            guard let text = body["text"] as? String, !text.isEmpty else {
                replyHandler(["ok": false], nil)
                return
            }
            DispatchQueue.main.async {
                // localOnly keeps it off Universal Clipboard. The expiry date makes iOS wipe it after a minute.
                UIPasteboard.general.setItems([[UTType.plainText.identifier: text]],
                                              options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(60)])
                replyHandler(["ok": true], nil)
            }
        case "torStatus":
            replyHandler(TorService.shared.status, nil)
        case "torCheck":
            guard let ip = body["ip"] as? String, !ip.isEmpty else { replyHandler(["ok": false], nil); return }
            TorService.shared.isExit(ip) { isTor in replyHandler(["ok": true, "isTor": isTor], nil) }
        case "tor":
            let on = body["on"] as? Bool == true
            guard !on || TorService.supported else { replyHandler(["ok": false, "message": "Tor needs iOS 17 or later."], nil); return }
            UserDefaults.standard.set(on, forKey: TorService.prefKey)
            if on { TorService.shared.start() }
            replyHandler(["ok": true], nil)
            // Every connection from here on goes through Tor (or straight out again). The page reloads so none stay open.
            DispatchQueue.main.async {
                guard let web = self.webView else { return }
                TorService.apply(to: web, on: on)
                web.load(URLRequest(url: URL(string: "walnero://app/index.html")!))
            }
        case "notify":
            guard let title = body["title"] as? String, !title.isEmpty else { replyHandler(["ok": false], nil); return }
            let id = body["id"] as? String ?? UUID().uuidString
            Notifier.shared.show(id: id, title: title, body: body["body"] as? String ?? "") { shown in replyHandler(["ok": shown], nil) }
        case "notifyAsk":
            Notifier.shared.ask { allowed in replyHandler(["ok": allowed], nil) }
        case "scanQR":
            DispatchQueue.main.async {
                guard let top = self.webView?.window?.rootViewController else { replyHandler(["ok": false], nil); return }
                var shown = top
                while let next = shown.presentedViewController { shown = next }
                QRScanner.present(from: shown) { text in replyHandler(text.map { ["ok": true, "text": $0] } ?? ["ok": false], nil) }
            }
        default:
            replyHandler(nil, "Unknown call")
        }
    }

    private func claim(_ address: String, _ reply: @escaping (Any?, String?) -> Void) {
        var request = URLRequest(url: URL(string: "https://cypherfaucet.com/api/v1/claim")!, timeoutInterval: 30)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["network": "xmr-stagenet", "address": address])
        URLSession.shared.dataTask(with: request) { data, _, error in
            var result: [String: Any] = ["ok": false, "message": "The faucet didn't answer. Try again in a bit."]
            if let data, let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                if json["ok"] as? Bool == true {
                    result = ["ok": true, "amount": json["amount"] as? String ?? "0.01", "txid": json["txid"] as? String ?? ""]
                } else {
                    result = ["ok": false, "message": json["error"] as? String ?? json["message"] as? String ?? "The faucet said no. It gives once an hour."]
                }
            } else if let error {
                result["message"] = error.localizedDescription
            }
            DispatchQueue.main.async { reply(result, nil) }
        }.resume()
    }
}
