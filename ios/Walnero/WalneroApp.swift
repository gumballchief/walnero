import SwiftUI

// Walnero for iPhone. The wallet itself (Monero's wallet engine, the instant-open scanner and the screens) is the same code as
// the Chrome extension, bundled in web/ and run in a web view. Swift supplies the window, the files and the storage.
@main
struct WalneroApp: App {
    @Environment(\.scenePhase) private var scenePhase
    @ObservedObject private var privacy = PrivacyCover.shared
    // The phone tests start the app with this to photograph the cover (the app switcher itself can't be photographed).
    private static let showCoverForTest = CommandLine.arguments.contains("-ShowPrivacyCover")

    init() {
        Notifier.shared.attach()
        FeedCache.registerBackground()
    }

    var body: some Scene {
        WindowGroup {
            WalletView()
                .ignoresSafeArea()
                .background(Color.black)
                .preferredColorScheme(.dark)
                // Hides the wallet in the app switcher and when the app is in the background behind the opening screen
                // (art, W, name). Not shown during Face ID.
                .overlay {
                    if (scenePhase != .active && !privacy.authenticating) || Self.showCoverForTest {
                        PrivacyCoverView()
                    }
                }
        }
        // Background catch-up: while Walnero is closed, the newest feed files download ahead of time.
        .onChange(of: scenePhase) { phase in
            if phase == .background { FeedCache.appWentToBackground() }
        }
    }
}
