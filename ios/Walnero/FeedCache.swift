import BackgroundTasks
import Foundation
import Network
import UIKit
import WebKit

/// Background catch-up for the fast-open feed.
///
/// The wallet page reads its feed at walnero://app/feed/<network>/<file>, so those requests land here instead of going straight
/// to the internet. A file already on this iPhone is served from disk; anything else is fetched from Walnero's feed server and
/// kept. While Walnero is closed, iOS wakes it now and then and the newest feed files are downloaded ahead of time, so opening
/// the wallet only has to scan, not download.
///
/// Privacy: every phone downloads the same public files, in the same order, whatever wallet it holds, so the feed server learns
/// nothing about whose wallet this is. With Tor on, everything here goes through Tor, and background downloads are skipped
/// (Tor only runs while Walnero is open, and with Tor on nothing may leave the phone outside it).
final class FeedCache {
    static let shared = FeedCache()
    /// Also listed under BGTaskSchedulerPermittedIdentifiers in the app's Info.plist (project.yml).
    static let refreshTask = "org.walnero.feed-refresh"

    private static let servers = ["mainnet": "https://feed.walnero.org", "stagenet": "https://stagenet-feed.walnero.org"]
    private static let day = 720, hour = 30
    private static let names = try! NSRegularExpression(pattern: "^(manifest\\.json|[dhb]-[0-9]{1,9}\\.bin)$")

    private let root: URL
    /// Scheme tasks WebKit hasn't stopped yet. Main thread only.
    private var open = Set<ObjectIdentifier>()
    private lazy var direct = URLSession(configuration: Self.config(tor: false))
    private lazy var viaTor = URLSession(configuration: Self.config(tor: true))

    private init() {
        var url = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("feed", isDirectory: true)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        // Public data anyone can download again, so it stays out of iCloud backups.
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? url.setResourceValues(values)
        root = url
    }

    private static func config(tor: Bool) -> URLSessionConfiguration {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 30
        config.httpMaximumConnectionsPerHost = 16
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        if tor, #available(iOS 17.0, *) {
            let endpoint = NWEndpoint.hostPort(host: .ipv4(.loopback), port: NWEndpoint.Port(rawValue: TorService.socksPort)!)
            config.proxyConfigurations = [ProxyConfiguration(socksv5Proxy: endpoint)]
        }
        return config
    }

    private var session: URLSession { TorService.wanted && TorService.supported ? viaTor : direct }

    private func folder(_ net: String) -> URL {
        let url = root.appendingPathComponent(net, isDirectory: true)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    private static func valid(_ name: String) -> Bool {
        names.firstMatch(in: name, range: NSRange(name.startIndex..., in: name)) != nil
    }

    private func fetch(_ address: String, done: @escaping (Data?, Int) -> Void) {
        guard let url = URL(string: address) else { done(nil, 0); return }
        session.dataTask(with: url) { data, response, _ in done(data, (response as? HTTPURLResponse)?.statusCode ?? 0) }.resume()
    }

    private func save(_ data: Data, to file: URL) { try? data.write(to: file, options: .atomic) }

    // MARK: The wallet page's requests

    /// Answers walnero://app/feed/<network>/<file>. Called on the main thread by the app's scheme handler.
    func start(_ task: WKURLSchemeTask, path: String) {
        open.insert(ObjectIdentifier(task))
        let parts = path.split(separator: "/").map(String.init)
        guard parts.count == 3, parts[0] == "feed", let base = Self.servers[parts[1]], Self.valid(parts[2]) else {
            reply(task, status: 404, data: nil)
            return
        }
        let name = parts[2]
        let file = folder(parts[1]).appendingPathComponent(name)
        // Feed files never change once written (the server only adds new ones), so a saved copy is always good.
        if name != "manifest.json", let data = try? Data(contentsOf: file) {
            reply(task, status: 200, data: data)
            return
        }
        fetch("\(base)/\(name)") { data, status in
            if status == 200, let data {
                self.save(data, to: file)
                self.reply(task, status: 200, data: data)
            } else if name == "manifest.json", let saved = try? Data(contentsOf: file) {
                // Offline: the last tip this phone saw. The wallet checks everything against the chain before it counts.
                self.reply(task, status: 200, data: saved)
            } else {
                self.reply(task, status: status == 0 ? 502 : status, data: nil)
            }
        }
    }

    func stop(_ task: WKURLSchemeTask) { open.remove(ObjectIdentifier(task)) }

    private func reply(_ task: WKURLSchemeTask, status: Int, data: Data?) {
        DispatchQueue.main.async {
            // WebKit throws if a task it already stopped gets an answer.
            guard self.open.remove(ObjectIdentifier(task)) != nil, let url = task.request.url else { return }
            let body = data ?? Data()
            let headers = [
                "Content-Type": url.pathExtension == "json" ? "application/json" : "application/octet-stream",
                "Content-Length": String(body.count),
                "Cache-Control": "no-store",
            ]
            task.didReceive(HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!)
            if !body.isEmpty { task.didReceive(body) }
            task.didFinish()
        }
    }

    // MARK: Downloading ahead of time

    /// Whether this iPhone holds a wallet on the network now chosen (the test network's files carry a "test-" prefix).
    private var hasWallet: Bool {
        let wallet = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("wallet", isDirectory: true)
        let vault = (AppBridge.network == "stagenet" ? "test-" : "") + "vault.json"
        return FileManager.default.fileExists(atPath: wallet.appendingPathComponent(vault).path)
    }

    /// Downloads the feed files a wallet would ask for next, newest first, until done or out of time. The same list for every
    /// phone: the last two days in hours, then every day in the server's month, minus what's already here.
    func prefetch(budget: TimeInterval, done: @escaping (Bool) -> Void) {
        if TorService.wanted || !hasWallet { done(true); return }
        let net = AppBridge.network
        guard let base = Self.servers[net] else { done(true); return }
        let dir = folder(net)
        let deadline = Date().addingTimeInterval(budget)
        fetch("\(base)/manifest.json") { data, status in
            guard status == 200, let data,
                  let manifest = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let from = manifest["from"] as? Int, let tip = manifest["tip"] as? Int
            else { done(false); return }
            self.save(data, to: dir.appendingPathComponent("manifest.json"))

            let firstHour = ((max(from, tip - 2 * Self.day - Self.hour) + Self.hour - 1) / Self.hour) * Self.hour
            let firstDay = ((from + Self.day - 1) / Self.day) * Self.day
            let hours = stride(from: firstHour, through: tip + 1 - Self.hour, by: Self.hour).reversed().map { "h-\($0).bin" }
            let days = stride(from: firstDay, through: tip + 1 - Self.day, by: Self.day).reversed().map { "d-\($0).bin" }
            let queue = (hours + days).filter { !FileManager.default.fileExists(atPath: dir.appendingPathComponent($0).path) }

            let lock = NSLock()
            var next = 0, running = 0, finished = false
            func pump() {
                lock.lock()
                while running < 4, next < queue.count, Date() < deadline {
                    let name = queue[next]
                    next += 1
                    running += 1
                    self.fetch("\(base)/\(name)") { data, status in
                        if status == 200, let data { self.save(data, to: dir.appendingPathComponent(name)) }
                        lock.lock()
                        running -= 1
                        lock.unlock()
                        pump()
                    }
                }
                let over = running == 0 && (next >= queue.count || Date() >= deadline) && !finished
                if over { finished = true }
                let complete = next >= queue.count
                lock.unlock()
                if over {
                    self.prune(dir, from: from, firstHour: firstHour, tip: tip)
                    done(complete)
                }
            }
            pump()
        }
    }

    /// Drops files the wallet can no longer ask for: days that left the server's month, old hours and old single blocks.
    private func prune(_ dir: URL, from: Int, firstHour: Int, tip: Int) {
        guard let files = try? FileManager.default.contentsOfDirectory(atPath: dir.path) else { return }
        for name in files where name.hasSuffix(".bin") {
            guard let start = Int(name.dropFirst(2).dropLast(4)) else { continue }
            let stale = name.hasPrefix("d-") ? start + Self.day <= from
                : name.hasPrefix("h-") ? start < firstHour
                : start < tip - 2 * Self.hour
            if stale { try? FileManager.default.removeItem(at: dir.appendingPathComponent(name)) }
        }
    }

    // MARK: Background

    /// Call from the app's init, before launch finishes (iOS requires it then).
    static func registerBackground() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: refreshTask, using: nil) { task in
            scheduleBackground()
            var completed = false
            let finish = { (ok: Bool) in
                DispatchQueue.main.async {
                    guard !completed else { return }
                    completed = true
                    task.setTaskCompleted(success: ok)
                }
            }
            task.expirationHandler = { finish(false) }
            shared.prefetch(budget: 25, done: finish)
        }
    }

    /// Asks iOS for the next wake-up. iOS decides when, based on how often Walnero gets opened.
    static func scheduleBackground() {
        let request = BGAppRefreshTaskRequest(identifier: refreshTask)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 2 * 60 * 60)
        try? BGTaskScheduler.shared.submit(request)
    }

    /// When Walnero leaves the screen: book the next wake-up, and use the few seconds iOS still gives to start downloading.
    static func appWentToBackground() {
        scheduleBackground()
        var id = UIBackgroundTaskIdentifier.invalid
        let end = {
            DispatchQueue.main.async {
                guard id != .invalid else { return }
                UIApplication.shared.endBackgroundTask(id)
                id = .invalid
            }
        }
        id = UIApplication.shared.beginBackgroundTask(withName: "walnero-feed") { end() }
        shared.prefetch(budget: 20) { _ in end() }
    }

    /// For Developer settings and tests: how many days of feed are saved on this iPhone for the chosen network.
    var savedDays: Int {
        let files = (try? FileManager.default.contentsOfDirectory(atPath: folder(AppBridge.network).path)) ?? []
        return files.filter { $0.hasPrefix("d-") }.count
    }
}
