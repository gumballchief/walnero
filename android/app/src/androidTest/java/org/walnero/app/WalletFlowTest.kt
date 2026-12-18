package org.walnero.app

import android.content.Intent
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.espresso.web.model.Atoms
import androidx.test.espresso.web.sugar.Web.onWebView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * The whole first-run path on a real Android emulator, against real Monero: make a wallet (12 words), get up to date through
 * the fast-open feed (never the slow fallback), show a receive address, check Settings speaks Android, then close the app and
 * open it again: the wallet comes back from its saved files, locked, and unlocks with the password. Nothing is sent.
 * Screenshots land in the app's files/shots for the cloud run to collect.
 */
@RunWith(AndroidJUnit4::class)
class WalletFlowTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val device = UiDevice.getInstance(instrumentation)
    private val shots = File(instrumentation.targetContext.getExternalFilesDir(null), "shots").apply { mkdirs() }
    private val password = "android-test-password"

    private fun launch(): ActivityScenario<MainActivity> = ActivityScenario.launch(
        Intent(ApplicationProvider.getApplicationContext(), MainActivity::class.java).putExtra(MainActivity.EXTRA_TEST_SHOTS, true),
    )

    /** Runs JavaScript in the wallet page; the body must return a string. */
    private fun js(body: String): String =
        onWebView().perform(Atoms.script("return String((function(){ $body })());", Atoms.castOrDie(String::class.java))).get()

    private fun sel(id: String) = "document.querySelector('[data-testid=\"$id\"]')"
    private fun exists(id: String) = runCatching { js("return !!${sel(id)};") == "true" }.getOrDefault(false)
    private fun text(id: String) = runCatching { js("const e = ${sel(id)}; return e ? e.innerText.trim() : '';") }.getOrDefault("")
    private fun bodyHas(words: String) = runCatching { js("return document.body.innerText.includes(${quote(words)});") == "true" }.getOrDefault(false)
    private fun quote(s: String) = "'" + s.replace("\\", "\\\\").replace("'", "\\'") + "'"

    private fun click(id: String) {
        assertEquals("tapping $id", "ok", js("const e = ${sel(id)}; if (!e) return 'missing'; e.click(); return 'ok';"))
    }

    /** Sets a text field the way typing does, so the screen sees the change. */
    private fun fill(id: String, value: String) {
        assertEquals(
            "typing into $id", "ok",
            js(
                "const e = ${sel(id)}; if (!e) return 'missing'; " +
                    "Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, ${quote(value)}); " +
                    "e.dispatchEvent(new Event('input', { bubbles: true })); return 'ok';",
            ),
        )
    }

    private fun waitUntil(ms: Long, what: String, ok: () -> Boolean) {
        val end = System.currentTimeMillis() + ms
        while (System.currentTimeMillis() < end) {
            if (ok()) return
            Thread.sleep(500)
        }
        shot("failed-" + what.replace(Regex("[^a-z]+"), "-").take(40))
        throw AssertionError(what)
    }

    private fun shot(name: String) {
        Thread.sleep(600)
        device.takeScreenshot(File(shots, "$name.png"))
    }

    @Test
    fun makeCloseAndReopenAWallet() {
        var scenario = launch()
        waitUntil(90_000, "the welcome screen never showed") { exists("create") }
        shot("1-welcome")
        click("create")
        waitUntil(10_000, "the password screen never showed") { exists("password") }
        fill("password", password)
        fill("password2", password)
        click("password-go")

        waitUntil(180_000, "the recovery words never showed") { exists("seed") }
        assertEquals("a new wallet gets 12 words", "12", js("return ${sel("seed")}.children.length;"))
        shot("2-words")
        click("seed-done")

        waitUntil(300_000, "never got up to date") { text("sync-label") == "Up to date" }
        assertFalse("the feed didn't reach the scanner, so it fell back to the slow sync", bodyHas("Catching up the long way"))
        assertFalse("the feed didn't match the chain", bodyHas("The quick check didn"))
        shot("3-home")

        click("receive")
        waitUntil(60_000, "Receive never showed an address") { Regex("^[48][1-9A-HJ-NP-Za-km-z]{94}$").matches(text("address")) }
        shot("4-receive")
        click("back")
        waitUntil(10_000, "didn't come back to Home") { exists("tab-settings") }

        // Settings speaks Android: notifications are "on this phone", and there's no iPhone-only Tor switch.
        click("tab-settings")
        waitUntil(10_000, "no Notifications row") { exists("set-notifications") }
        assertTrue("no Language row", exists("set-language"))
        assertTrue("no Currency row", exists("set-currency"))
        click("set-notifications")
        waitUntil(10_000, "the Notifications screen didn't open") { bodyHas("Show on this phone") }
        assertFalse("Android screens shouldn't mention the iPhone", bodyHas("iPhone"))
        shot("5-notifications")
        click("back")

        // New in 0.17: Settings, Quantum safety. The saved wallet is safe everywhere. Connections depend on this phone's
        // WebView: Chromium 131 and later use the post-quantum key exchange, older ones get asked to update.
        waitUntil(10_000, "no Quantum safety row") { exists("set-quantum") }
        click("set-quantum")
        waitUntil(20_000, "the Quantum safety screen didn't open") { exists("q-vault") }
        assertTrue("the saved wallet isn't marked safe", text("q-vault").endsWith("Safe"))
        val webview = Regex("Chrome/(\\d+)").find(js("return navigator.userAgent;"))?.groupValues?.get(1)?.toInt() ?: 0
        val conn = text("q-conn")
        if (webview >= 131) assertTrue("Connections should be safe on WebView $webview: $conn", conn.endsWith("Safe"))
        else assertTrue("Connections should ask for a WebView update on WebView $webview: $conn", conn.contains("Android System WebView"))
        assertFalse("Android screens shouldn't mention the iPhone", bodyHas("iPhone") || bodyHas("iOS"))
        Thread.sleep(3000)
        shot("5b-quantum")
        click("back")
        waitUntil(10_000, "no Security row") { exists("set-security") }
        click("set-security")
        Thread.sleep(1500)
        assertFalse("the Tor switch is iPhone-only for now", exists("set-tor"))
        shot("6-security")

        // Close it for real and open it again: the wallet has to come back from its saved files, locked.
        scenario.close()
        scenario = launch()
        waitUntil(90_000, "the saved wallet didn't come back") { bodyHas("Welcome back.") }
        shot("7-reopened")
        if (!exists("unlock-password")) click("unlock-go")
        waitUntil(10_000, "no password field") { exists("unlock-password") }
        fill("unlock-password", password)
        click("unlock-go")
        waitUntil(240_000, "never got up to date after reopening") { text("sync-label") == "Up to date" }
        assertFalse("fell back to the slow sync after reopening", bodyHas("Catching up the long way"))
        shot("8-unlocked")
        scenario.close()
    }
}
