package org.walnero.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Message
import android.view.WindowManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.ByteArrayInputStream
import java.io.IOException

/**
 * Walnero for Android. The wallet itself (Monero's wallet engine, the instant-open scanner and the screens) is the same code as
 * the Chrome extension and the iPhone app, bundled in assets/web and run in a WebView at https://appassets.androidplatform.net,
 * a secure origin that never leaves the phone. Kotlin supplies the storage, fingerprint unlock, notifications and the QR
 * scanner, reached from the page through assets/android-shim.js (the same calls the iPhone app answers).
 */
class MainActivity : AppCompatActivity() {
    lateinit var web: WebView
        private set
    private var permissionReply: ((Boolean) -> Unit)? = null
    private val askNotifications = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        permissionReply?.invoke(granted)
        permissionReply = null
    }

    /** Android 13 and later ask once before the first notification. */
    fun requestNotificationPermission(done: (Boolean) -> Unit) {
        if (Build.VERSION.SDK_INT < 33 ||
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        ) {
            done(true)
            return
        }
        permissionReply = done
        askNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Keeps the wallet out of screenshots and the recent-apps preview, like the iPhone app's black cover. Only a debug
        // build started by the screenshot test turns it off.
        val testShots = BuildConfig.DEBUG && intent.getBooleanExtra(EXTRA_TEST_SHOTS, false)
        if (!testShots) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        Notifier.channel(this)

        web = WebView(this)
        web.setBackgroundColor(Color.BLACK)
        setContentView(web)
        // Clear of the status bar, the gesture bar and the keyboard.
        ViewCompat.setOnApplyWindowInsetsListener(web) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        with(web.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mediaPlaybackRequiresUserGesture = true
            setSupportMultipleWindows(true)
        }
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)

        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
        ) {
            web.loadData(
                "<body style='background:#000;color:#fff;font:17px sans-serif;padding:28px'>Walnero needs a newer Android System " +
                    "WebView. Update it in Google Play, then open Walnero again.</body>",
                "text/html", "utf-8",
            )
            return
        }
        // Only the wallet's own page can reach the app, and only from its main frame (checked again in Bridge).
        WebViewCompat.addWebMessageListener(web, "walneroNative", setOf(ORIGIN), Bridge(this))
        val shim = assets.open("android-shim.js").bufferedReader().use { it.readText() }
        WebViewCompat.addDocumentStartJavaScript(web, "window.__walneroNet = '${AppOps.network(this)}';\n$shim", setOf(ORIGIN))
        web.webViewClient = Pages(this)
        web.webChromeClient = object : WebChromeClient() {
            // Links meant for a new tab (a block explorer, the test faucet) open in the browser instead.
            override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message?): Boolean {
                val url = view.hitTestResult.extra
                if (isUserGesture && url != null && (url.startsWith("https://") || url.startsWith("http://"))) {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                }
                return false
            }
        }
        // Back leaves the app the way Home does; the wallet's own screens have their own back buttons.
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                moveTaskToBack(true)
            }
        })
        web.loadUrl("$ORIGIN/index.html")
    }

    /** The test-network switch: the page starts over on the other network. */
    fun reloadForNetwork() = runOnUiThread { recreate() }

    override fun onDestroy() {
        if (this::web.isInitialized) web.destroy()
        super.onDestroy()
    }

    companion object {
        const val ORIGIN = "https://appassets.androidplatform.net"
        const val EXTRA_TEST_SHOTS = "walnero.testShots"
    }
}

/** Serves the bundled wallet at the app's own origin, sends the feed through FeedCache, and opens outside links in the browser. */
class Pages(private val activity: MainActivity) : WebViewClient() {
    private val types = mapOf(
        "html" to "text/html", "js" to "text/javascript", "mjs" to "text/javascript", "css" to "text/css",
        "wasm" to "application/wasm", "png" to "image/png", "svg" to "image/svg+xml", "woff2" to "font/woff2",
        "json" to "application/json", "txt" to "text/plain",
    )
    private val text = setOf("html", "js", "mjs", "css", "json", "txt", "svg")

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
        val url = request.url
        return when (url.host) {
            "appassets.androidplatform.net" -> asset(url)
            FeedCache.MAINNET_HOST, FeedCache.STAGENET_HOST -> FeedCache.serve(activity, url, request.method)
            else -> null
        }
    }

    private fun asset(url: Uri): WebResourceResponse {
        val path = url.path.orEmpty().trimStart('/').ifEmpty { "index.html" }
        if (path.contains("..")) return notFound()
        return try {
            val stream = activity.assets.open("web/$path")
            val ext = path.substringAfterLast('.', "").lowercase()
            WebResourceResponse(
                types[ext] ?: "application/octet-stream", if (ext in text) "utf-8" else null, 200, "OK",
                mapOf("Cache-Control" to "no-cache"), stream,
            )
        } catch (e: IOException) {
            notFound()
        }
    }

    private fun notFound() = WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val url = request.url
        if (url.host == "appassets.androidplatform.net") return false
        if (url.scheme == "https" || url.scheme == "http") activity.startActivity(Intent(Intent.ACTION_VIEW, url))
        return true
    }
}
