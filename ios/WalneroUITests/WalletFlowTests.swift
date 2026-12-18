import XCTest

// Runs on a cloud Mac's iPhone simulator: makes a brand new, empty real-Monero wallet (nothing is ever sent), waits until it's
// up to date, opens Receive, then closes the app and reopens it to prove the wallet comes back from the app's own files.
// Each step leaves a screenshot.
final class WalletFlowTests: XCTestCase {
    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func type(_ field: XCUIElement, _ text: String) {
        XCTAssertTrue(field.waitForExistence(timeout: 20), "missing field \(field)")
        field.tap()
        sleep(1) // let the keyboard finish opening
        field.typeText(text)
    }

    // The privacy cover, what the app switcher shows instead of the wallet: the opening screen (art, W, name). The switcher
    // itself can't be photographed, so the app is started with the cover forced on.
    func testPrivacyCoverIsTheOpeningScreen() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-ShowPrivacyCover"]
        app.launch()
        let cover = app.descendants(matching: .any)["privacy-cover"]
        XCTAssertTrue(cover.waitForExistence(timeout: 20), "the privacy cover never showed")
        // The cover must cover the whole screen, so nothing of the wallet shows around it. On a screen shaped like the art
        // (every iPhone) it fits exactly; on a wider one (the folding iPhone Duo opened, 466 x 678) the art is scaled to
        // fill and its top and bottom are cropped off, so the cover reaches past the screen's edges.
        let screen = XCUIScreen.main.screenshot().image
        print("SCREEN app \(app.frame) cover \(cover.frame) device screen \(screen.size) at \(screen.scale)x")
        XCTAssertTrue(cover.frame.insetBy(dx: -0.5, dy: -0.5).contains(app.frame), "the privacy cover doesn't cover the whole screen")
        sleep(2)
        shot(app, "0-privacy-cover")
        app.terminate()
    }

    func testMakeCloseAndReopenAWallet() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()

        let create = app.webViews.buttons["Create a wallet"]
        XCTAssertTrue(create.waitForExistence(timeout: 40), "the welcome screen never showed")
        sleep(1)
        shot(app, "1-welcome")
        create.tap()

        // The password is two pages now: pick it, then type it again. The keyboard covers the bottom of the screen while it's
        // open, so each page finishes with Return, the way a person would.
        type(app.webViews.secureTextFields["Password"], "phone-test-password\n")
        let again = app.webViews.secureTextFields["Same password again"]
        XCTAssertTrue(again.waitForExistence(timeout: 10), "the type-it-again page never showed")
        type(again, "phone-test-password\n")

        // A cold simulator on a shared cloud Mac can take minutes to make the keys; print how long it took.
        let made = Date()
        let wrote = app.webViews.buttons["I wrote them down"]
        XCTAssertTrue(wrote.waitForExistence(timeout: 300), "the recovery words never showed")
        print("SCREEN words after \(Int(Date().timeIntervalSince(made))) s")
        sleep(1)
        shot(app, "2-words")
        wrote.tap()

        XCTAssertTrue(app.webViews.staticTexts["Up to date"].waitForExistence(timeout: 300), "never got up to date")
        sleep(2)
        shot(app, "3-home")
        // The fast path: the scanner read the feed through FeedCache (kept on the phone), so the slow-sync notes never show.
        XCTAssertFalse(app.webViews.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Catching up the long way'")).firstMatch.exists, "the feed didn't reach the scanner, so it fell back to the slow sync")
        XCTAssertFalse(app.webViews.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'The quick check didn'")).firstMatch.exists, "the feed didn't match the chain")

        app.webViews.buttons["Receive"].tap()
        XCTAssertTrue(app.webViews.buttons["Copy"].waitForExistence(timeout: 60), "Receive never showed")
        sleep(2)
        shot(app, "4-receive")

        // Close it for real and open it again: the wallet has to come back from its saved files, locked.
        app.terminate()
        app.launch()
        XCTAssertTrue(app.webViews.staticTexts["Welcome back."].waitForExistence(timeout: 40), "the saved wallet didn't come back")
        sleep(1)
        shot(app, "5-reopened")
        type(app.webViews.secureTextFields["Password"], "phone-test-password\n")
        XCTAssertTrue(app.webViews.staticTexts["Up to date"].waitForExistence(timeout: 180), "never got up to date after reopening")
        sleep(2)
        shot(app, "6-unlocked")
        // The fast path: the scanner read the feed through FeedCache (kept on the phone), so the slow-sync notes never show.
        XCTAssertFalse(app.webViews.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Catching up the long way'")).firstMatch.exists, "the feed didn't reach the scanner, so it fell back to the slow sync after reopening")
        XCTAssertFalse(app.webViews.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'The quick check didn'")).firstMatch.exists, "the feed didn't match the chain after reopening")

        // Tap the balance: every amount turns to stars. Tap again to bring it back.
        let hide = app.webViews.buttons["Hide balance"].firstMatch // the new Home has two: the eye and the balance
        XCTAssertTrue(hide.waitForExistence(timeout: 10), "the balance isn't tappable")
        hide.tap()
        let show = app.webViews.buttons["Show balance"].firstMatch
        XCTAssertTrue(show.waitForExistence(timeout: 10), "tapping didn't hide the balance")
        sleep(1)
        shot(app, "7-hidden")
        show.tap()
        XCTAssertTrue(hide.waitForExistence(timeout: 10), "tapping again didn't show it")

        // Tap Monero: its own screen with the price chart, Info and activity. Then the three lines next to Tokens.
        app.webViews.buttons["Monero"].tap()
        XCTAssertTrue(app.webViews.staticTexts["You hold"].waitForExistence(timeout: 15), "the Monero screen didn't open")
        XCTAssertTrue(app.webViews.staticTexts["Past day"].waitForExistence(timeout: 20), "the Monero screen has no price")
        sleep(3)
        shot(app, "8-monero")
        // Hold a finger on the chart and slide it, then let go: the header goes back to now and the touch line goes away.
        // (The chart used to keep both until the next tap.)
        let header = app.webViews.staticTexts["Past day"].frame
        let origin = app.coordinate(withNormalizedOffset: .zero)
        let width = app.frame.width
        origin.withOffset(CGVector(dx: width * 0.65, dy: header.maxY + 120))
            .press(forDuration: 1.0, thenDragTo: origin.withOffset(CGVector(dx: width * 0.35, dy: header.maxY + 120)))
        XCTAssertTrue(app.webViews.staticTexts["Past day"].waitForExistence(timeout: 5), "letting go of the chart left an old price behind")
        sleep(1)
        shot(app, "8b-chart-let-go")
        // Swipe in from the left edge, across the chart, to go back like any iPhone app. A short slow pull slides back into
        // place and stays; a full swipe goes back to Home.
        let edge = origin.withOffset(CGVector(dx: 3, dy: header.maxY + 120))
        edge.press(forDuration: 0.1, thenDragTo: origin.withOffset(CGVector(dx: width * 0.25, dy: header.maxY + 120)),
                   withVelocity: XCUIGestureVelocity(rawValue: 80), thenHoldForDuration: 0.3)
        sleep(1)
        XCTAssertTrue(app.webViews.staticTexts["You hold"].exists, "a short pull from the edge went back instead of sliding back into place")
        edge.press(forDuration: 0.1, thenDragTo: origin.withOffset(CGVector(dx: width * 0.85, dy: header.maxY + 120)))
        XCTAssertTrue(hide.waitForExistence(timeout: 10), "swiping in from the left edge didn't go back to Home from Monero")
        sleep(1) // Home finishes its entrance before the next tap
        let manage = app.webViews.buttons["Manage tokens"]
        manage.tap()
        if !app.webViews.staticTexts["Manage tokens"].waitForExistence(timeout: 5) { manage.tap() }
        XCTAssertTrue(app.webViews.staticTexts["Manage tokens"].waitForExistence(timeout: 10), "Manage tokens didn't open")
        sleep(1)
        shot(app, "9-manage-tokens")
        app.webViews.buttons["Back"].tap()
        XCTAssertTrue(hide.waitForExistence(timeout: 10), "didn't come back to Home")

        // Bitcoin, from the same 12 words: its own screen and a bc1 address, read from mempool.space inside the app.
        let bitcoin = app.webViews.buttons["Bitcoin"]
        XCTAssertTrue(bitcoin.waitForExistence(timeout: 30), "no Bitcoin on Home")
        bitcoin.tap()
        XCTAssertTrue(app.webViews.staticTexts["You hold"].waitForExistence(timeout: 20), "the Bitcoin screen didn't open")
        sleep(3)
        shot(app, "9a-bitcoin")
        app.webViews.buttons["Receive"].tap()
        let bc1 = app.webViews.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'bc1q'")).firstMatch
        XCTAssertTrue(bc1.waitForExistence(timeout: 60), "no Bitcoin address to receive on")
        sleep(1)
        shot(app, "9b-bitcoin-receive")
        app.webViews.buttons["Back"].tap()

        // Send Bitcoin to a name (OpenAlias): it's looked up over encrypted DNS and shows who it is. The wallet is empty, so
        // nothing can be sent.
        XCTAssertTrue(app.webViews.buttons["Send"].waitForExistence(timeout: 10), "didn't come back to the Bitcoin screen")
        app.webViews.buttons["Send"].tap()
        type(app.webViews.textFields.firstMatch, "0.0001")
        type(app.webViews.textViews.firstMatch, "donate.getmonero.org")
        app.webViews.staticTexts["Speed"].tap() // closes the keyboard so Review can be reached
        sleep(1)
        app.webViews.buttons["Review"].tap()
        XCTAssertTrue(app.webViews.staticTexts["Monero Development"].waitForExistence(timeout: 40), "the name wasn't looked up")
        sleep(2)
        shot(app, "9c-bitcoin-send-name")
        app.webViews.buttons["Back"].tap()
        XCTAssertTrue(app.webViews.buttons["Back"].waitForExistence(timeout: 10), "didn't come back to the Bitcoin screen")
        app.webViews.buttons["Back"].tap()
        XCTAssertTrue(hide.waitForExistence(timeout: 10), "didn't come back to Home from Bitcoin")

        // Ethereum and Solana from the same words: each shows its own receive address, read inside the app.
        for (name, prefix, shotName) in [("Ethereum", "0x", "9d-ethereum-receive"), ("Solana", "", "9e-solana-receive"), ("Tron", "T", "9f-tron-receive")] {
            let row = app.webViews.buttons[name]
            XCTAssertTrue(row.waitForExistence(timeout: 30), "no \(name) on Home")
            row.tap()
            XCTAssertTrue(app.webViews.staticTexts["You hold"].waitForExistence(timeout: 20), "the \(name) screen didn't open")
            app.webViews.buttons["Receive"].tap()
            // The address shows as bold first 6, plain middle, bold last 6, so the page reads it as three pieces. For Solana
            // (no prefix) look for the middle piece: 20 to 32 of its letters.
            let shown = prefix.isEmpty
                ? app.webViews.staticTexts.matching(NSPredicate(format: "label MATCHES '[1-9A-HJ-NP-Za-km-z]{20,44}'")).firstMatch
                : app.webViews.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
            XCTAssertTrue(shown.waitForExistence(timeout: 60), "no \(name) address to receive on")
            sleep(1)
            shot(app, shotName)
            app.webViews.buttons["Back"].tap()
            XCTAssertTrue(app.webViews.buttons["Back"].waitForExistence(timeout: 10), "didn't come back to the \(name) screen")
            app.webViews.buttons["Back"].tap()
            XCTAssertTrue(hide.waitForExistence(timeout: 10), "didn't come back to Home from \(name)")
        }

        // Settings, Network, Node: every node listed with Automatic on top, like Cake Wallet's Manage nodes.
        app.webViews.buttons["Settings"].tap()
        let network = app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Network'")).firstMatch
        XCTAssertTrue(network.waitForExistence(timeout: 10), "no Network row")
        network.tap()
        let node = app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Node'")).firstMatch
        XCTAssertTrue(node.waitForExistence(timeout: 10), "no Node row")
        node.tap()
        XCTAssertTrue(app.webViews.staticTexts["Automatic"].waitForExistence(timeout: 10), "the Node screen didn't open")
        sleep(4)
        shot(app, "10-node")
        app.webViews.buttons["Back"].tap()
        app.webViews.buttons["Back"].tap()

        // New in 0.16: Settings, Notifications (worked out on the phone) opens; Language and Currency are there.
        let notifyRow = app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Notifications'")).firstMatch
        XCTAssertTrue(notifyRow.waitForExistence(timeout: 10), "no Notifications row")
        notifyRow.tap()
        XCTAssertTrue(app.webViews.staticTexts["Show on this iPhone"].waitForExistence(timeout: 10), "the Notifications screen didn't open")
        shot(app, "10b-notifications")
        app.webViews.buttons["Back"].tap()
        XCTAssertTrue(app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Language'")).firstMatch.waitForExistence(timeout: 10), "no Language row")
        XCTAssertTrue(app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Currency'")).firstMatch.waitForExistence(timeout: 10), "no Currency row")

        // New in 0.17: post-quantum connections. From iOS 26 the iPhone's network stack (the one WebKit uses too) picks the
        // X25519MLKEM768 key exchange; Cloudflare's trace page says which one it got.
        var kex = "none"
        let traced = expectation(description: "Cloudflare trace")
        URLSession.shared.dataTask(with: URL(string: "https://www.cloudflare.com/cdn-cgi/trace")!) { data, _, _ in
            let text = String(data: data ?? Data(), encoding: .utf8) ?? ""
            kex = text.split(separator: "\n").first { $0.hasPrefix("kex=") }.map(String.init) ?? "none"
            traced.fulfill()
        }.resume()
        wait(for: [traced], timeout: 30)
        let pq = XCTAttachment(string: "\(ProcessInfo.processInfo.operatingSystemVersionString): \(kex)")
        pq.name = "pq-kex"
        pq.lifetime = .keepAlways
        add(pq)
        XCTAssertEqual(kex, "kex=X25519MLKEM768", "this iPhone's connections don't use the post-quantum key exchange")

        // Settings, Quantum safety: the saved wallet and the connections are safe (the app told the page it's on iOS 26+).
        let quantumRow = app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Quantum safety'")).firstMatch
        XCTAssertTrue(quantumRow.waitForExistence(timeout: 10), "no Quantum safety row")
        quantumRow.tap()
        XCTAssertTrue(app.webViews.staticTexts["Your coins"].waitForExistence(timeout: 10), "the Quantum safety screen didn't open")
        XCTAssertTrue(app.webViews.staticTexts["Your wallet's lookups use ML-KEM post-quantum encryption with Walnero's servers and most coin servers."].waitForExistence(timeout: 10), "Connections doesn't say post-quantum on iOS 26")
        sleep(4)
        shot(app, "10c-quantum")
        app.webViews.buttons["Back"].tap()

        // Settings, Wallets: the wallet list with Add a wallet, like Phantom's accounts.
        let walletsRow = app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Wallets'")).firstMatch
        XCTAssertTrue(walletsRow.waitForExistence(timeout: 10), "no Wallets row")
        walletsRow.tap()
        // The row reads "Add a wallet, New, restore or view-only", so match its start.
        let addWallet = app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Add a wallet'")).firstMatch
        XCTAssertTrue(addWallet.waitForExistence(timeout: 10), "the Wallets screen didn't open")
        sleep(1)
        shot(app, "10a-wallets")

        // Add a wallet, Import from keys: address, view key, and the spend key only for a wallet that can send.
        addWallet.tap()
        let importKeys = app.webViews.buttons["Import from keys"]
        XCTAssertTrue(importKeys.waitForExistence(timeout: 10), "no Import from keys")
        importKeys.tap()
        XCTAssertTrue(app.webViews.buttons["Import view-only wallet"].waitForExistence(timeout: 10), "the Import from keys page didn't open")
        sleep(1)
        shot(app, "10a2-import-keys")
        app.webViews.buttons["Back"].tap()
        app.webViews.buttons["Back"].tap()
        XCTAssertTrue(addWallet.waitForExistence(timeout: 10), "didn't come back to Wallets")
        app.webViews.buttons["Back"].tap()

        // Settings, Developer settings: switch to the test network. The app restarts on it, on its own fresh wallet.
        let developer = app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Developer settings'")).firstMatch
        XCTAssertTrue(developer.waitForExistence(timeout: 10), "no Developer settings row")
        sleep(1)
        shot(app, "10b-settings")
        developer.tap()
        var toggle = app.webViews.switches["Test network"]
        if !toggle.waitForExistence(timeout: 5) { toggle = app.webViews.buttons["Test network"] }
        XCTAssertTrue(toggle.waitForExistence(timeout: 10), "no Test network switch")
        sleep(1)
        shot(app, "11-developer")
        toggle.tap()
        XCTAssertTrue(app.webViews.staticTexts["Test network. These coins have no value."].waitForExistence(timeout: 30), "the test network didn't start")
        XCTAssertTrue(app.webViews.buttons["Create a wallet"].waitForExistence(timeout: 30), "the test network didn't start on a fresh wallet")
        sleep(1)
        shot(app, "12-test-network")

        // Switch back: the real wallet is right where it was, locked.
        app.webViews.buttons["Switch back"].tap()
        XCTAssertTrue(app.webViews.staticTexts["Welcome back."].waitForExistence(timeout: 30), "didn't come back to the real wallet")
        sleep(1)
        shot(app, "13-back-to-real")

        // Built-in Tor: switch it on in Settings. The page reloads (locked), Tor connects, and the page's own connection must
        // come out of one of Tor's exits (checked against the Tor Project's exit list), not just "Tor is running".
        type(app.webViews.secureTextFields["Password"], "phone-test-password\n")
        XCTAssertTrue(hide.waitForExistence(timeout: 120), "didn't unlock before Tor")
        app.webViews.buttons["Settings"].tap()
        let security = app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Security'")).firstMatch
        // Right after unlocking, the first tap can land while Home is still swapping in live numbers: tap once more if so.
        if !security.waitForExistence(timeout: 5) { app.webViews.buttons["Settings"].tap() }
        XCTAssertTrue(security.waitForExistence(timeout: 10), "no Security & Privacy row")
        security.tap()
        var torSwitch = app.webViews.switches["Connect through Tor"]
        if !torSwitch.waitForExistence(timeout: 5) { torSwitch = app.webViews.buttons["Connect through Tor"] }
        XCTAssertTrue(torSwitch.waitForExistence(timeout: 10), "no Tor switch")
        sleep(1)
        shot(app, "14-tor-off")
        print("TOR switch before tap: enabled \(torSwitch.isEnabled) hittable \(torSwitch.isHittable) frame \(torSwitch.frame) value \(String(describing: torSwitch.value)) screen \(app.frame)")
        torSwitch.tap()
        // The app reloads the page itself straight away; if that reload gets lost, the page reloads on its own 2.5 s later.
        // The time printed says which one did it.
        let tapped = Date()
        var locked = app.webViews.staticTexts["Welcome back."].waitForExistence(timeout: 30)
        print("TOR page reloaded \(locked) after \(Int(Date().timeIntervalSince(tapped) * 1000)) ms")
        var reloadMissed = false
        if !locked {
            // Say what the screen shows instead, so the log explains the failure without the screenshots.
            let texts = app.webViews.staticTexts.allElementsBoundByIndex.prefix(40).map { $0.label }.joined(separator: " | ")
            print("TOR after tap: enabled \(torSwitch.isEnabled) value \(String(describing: torSwitch.value)); screen says: \(texts)")
            shot(app, "14b-tor-no-reload")
            // Did the tap reach the app at all? If it did, Tor is switched on and starts with the next launch.
            reloadMissed = true
            app.terminate()
            app.launch()
            locked = app.webViews.staticTexts["Welcome back."].waitForExistence(timeout: 40)
            print("TOR relaunched: locked screen \(locked)")
        }
        XCTAssertTrue(locked, "no locked screen after switching Tor on")
        type(app.webViews.secureTextFields["Password"], "phone-test-password\n")
        XCTAssertTrue(hide.waitForExistence(timeout: 120), "didn't unlock with Tor on")
        app.webViews.buttons["Settings"].tap()
        XCTAssertTrue(security.waitForExistence(timeout: 10), "no Security & Privacy row with Tor on")
        security.tap()
        if reloadMissed {
            let on = app.webViews.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Connecting to Tor' OR label BEGINSWITH 'On. Every'")).firstMatch.waitForExistence(timeout: 10)
            print("TOR after relaunch: switched on \(on)")
            XCTAssertTrue(on, "the tap on the Tor switch never reached the app")
        }
        XCTAssertTrue(app.webViews.staticTexts["On. Every connection goes through Tor"].waitForExistence(timeout: 240), "Tor never connected")
        sleep(1)
        shot(app, "15-tor-on")
        app.webViews.buttons["Check my connection"].tap()
        let through = app.webViews.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Through Tor'")).firstMatch
        XCTAssertTrue(through.waitForExistence(timeout: 120), "the page's connection doesn't come out of Tor")
        sleep(1)
        shot(app, "16-tor-checked")
        XCTAssertFalse(reloadMissed, "Tor turned on, but the page didn't reload when the switch was tapped")
    }
}
