import UserNotifications

/// Walnero's notifications (money received, a payment confirmed or failed, a new collectible). The wallet page works them out
/// on this iPhone and hands them here; nothing about the wallet goes to any server. iPhone asks the person once before the
/// first one, and banners show even while Walnero is open, like Phantom's.
final class Notifier: NSObject, UNUserNotificationCenterDelegate {
    static let shared = Notifier()

    func attach() { UNUserNotificationCenter.current().delegate = self }

    /// Asks once (iPhone remembers the answer). Calls back with whether notifications are allowed.
    func ask(_ done: @escaping (Bool) -> Void) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { allowed, _ in
            DispatchQueue.main.async { done(allowed) }
        }
    }

    func show(id: String, title: String, body: String, done: @escaping (Bool) -> Void) {
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in
            let post = {
                let content = UNMutableNotificationContent()
                content.title = title
                content.body = body
                content.sound = .default
                center.add(UNNotificationRequest(identifier: id, content: content, trigger: nil)) { error in
                    DispatchQueue.main.async { done(error == nil) }
                }
            }
            switch settings.authorizationStatus {
            case .authorized, .provisional, .ephemeral: post()
            case .notDetermined: self.ask { allowed in if allowed { post() } else { done(false) } }
            default: DispatchQueue.main.async { done(false) }
            }
        }
    }

    // Show the banner even when Walnero is the app on screen.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }
}
