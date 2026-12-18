import Foundation
import Network
import WebKit
import CTor
import TorCore

/// Built-in Tor (like Cake Wallet's), from the Tor Project's own code via iCepa's Tor.framework. When it's on, every
/// connection the wallet page makes (Monero nodes, Bitcoin and other coins' servers, prices) goes through Tor's local
/// SOCKS proxy, so those servers see a Tor exit instead of this phone's IP address.
///
/// Tor can only run once per app launch, so switching it off removes the proxy and the next launch doesn't start it.
final class TorService {
    static let shared = TorService()
    static let prefKey = "walneroTor"
    static let socksPort: UInt16 = 39050

    /// "off", "starting" or "ready".
    private(set) var state = "off"
    /// Tor's own bootstrap percentage while starting.
    private(set) var progress = 0
    private var thread: TorThread?
    private var controller: TorController?

    static var wanted: Bool { UserDefaults.standard.bool(forKey: prefKey) }
    static var supported: Bool { if #available(iOS 17.0, *) { return true } else { return false } }

    func start() {
        guard thread == nil else { return }
        state = "starting"
        progress = 0
        let conf = TorConfiguration()
        conf.ignoreMissingTorrc = true
        conf.avoidDiskWrites = true
        conf.clientOnly = true
        conf.cookieAuthentication = true
        conf.autoControlPort = true
        conf.socksPort = UInt(Self.socksPort)
        conf.dataDirectory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("tor", isDirectory: true)
        let thread = TorThread(configuration: conf)
        self.thread = thread
        thread.start()
        // Tor writes its control port file a moment after it starts.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { self.connect(conf, tries: 20) }
    }

    private func connect(_ conf: TorConfiguration, tries: Int) {
        guard let file = conf.controlPortFile, let cookie = conf.cookie else {
            if tries > 0 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self.connect(conf, tries: tries - 1) } }
            return
        }
        let controller = TorController(controlPortFile: file)
        self.controller = controller
        controller.authenticate(with: cookie) { success, _ in
            guard success else {
                if tries > 0 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self.connect(conf, tries: tries - 1) } }
                return
            }
            _ = controller.addObserver(forStatusEvents: { _, _, action, arguments in
                if action == "BOOTSTRAP", let p = arguments?["PROGRESS"], let n = Int(p) { self.progress = n }
                return false
            })
            _ = controller.addObserver(forCircuitEstablished: { established in
                if established { self.state = "ready"; self.progress = 100 }
            })
        }
    }

    /// Points the web view's connections at Tor (or straight out again). Applies to connections made from now on.
    static func apply(to web: WKWebView?, on: Bool) {
        guard let web else { return }
        if #available(iOS 17.0, *) {
            let store = web.configuration.websiteDataStore
            store.proxyConfigurations.removeAll()
            if on {
                let endpoint = NWEndpoint.hostPort(host: .ipv4(.loopback), port: NWEndpoint.Port(rawValue: socksPort)!)
                store.proxyConfigurations.append(ProxyConfiguration(socksv5Proxy: endpoint))
            }
        }
    }

    /// Whether an IP address is one of Tor's exit relays, from the Tor Project's own list (fetched through Tor when it's on).
    /// Settings uses it to prove the wallet's own connections come out of Tor, not just that Tor is running.
    func isExit(_ ip: String, done: @escaping (Bool) -> Void) {
        let conf = URLSessionConfiguration.ephemeral
        conf.timeoutIntervalForRequest = 30
        if state != "off" {
            conf.connectionProxyDictionary = [kCFStreamPropertySOCKSProxyHost as String: "127.0.0.1", kCFStreamPropertySOCKSProxyPort as String: Int(Self.socksPort)]
        }
        URLSession(configuration: conf).dataTask(with: URL(string: "https://check.torproject.org/torbulkexitlist")!) { data, _, _ in
            let list = String(data: data ?? Data(), encoding: .utf8)?.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) } ?? []
            DispatchQueue.main.async { done(list.contains(ip)) }
        }.resume()
    }

    /// For Settings: whether it's on, how far along, and whether this iPhone can do it (iOS 17 or later).
    var status: [String: Any] {
        ["on": Self.wanted && state != "off", "wanted": Self.wanted, "state": state, "progress": progress, "supported": Self.supported]
    }
}
