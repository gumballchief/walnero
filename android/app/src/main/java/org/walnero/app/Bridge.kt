package org.walnero.app

import android.net.Uri
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import org.json.JSONObject
import java.util.concurrent.Executors

/** An answer to the page: a result, or an error message (never both). */
fun interface Reply {
    operator fun invoke(result: Any?, error: String?)
}

/**
 * Answers the page's window.webkit.messageHandlers calls (made through assets/android-shim.js): kv (Storage), secure
 * (fingerprint unlock) and app (network switch, test coins, copying secrets, notifications, the QR scanner). Only the wallet's
 * own page, in its main frame, gets an answer.
 */
class Bridge(private val activity: MainActivity) : WebViewCompat.WebMessageListener {
    private val storage = Storage(activity)
    private val secure = Secure(activity)
    private val app = AppOps(activity)
    private val io = Executors.newSingleThreadExecutor()

    override fun onPostMessage(
        view: WebView,
        message: WebMessageCompat,
        sourceOrigin: Uri,
        isMainFrame: Boolean,
        replyProxy: JavaScriptReplyProxy,
    ) {
        if (!isMainFrame || sourceOrigin.toString().trimEnd('/') != MainActivity.ORIGIN) return
        val msg = try {
            JSONObject(message.data ?: return)
        } catch (e: Exception) {
            return
        }
        val id = msg.optLong("id", -1)
        if (id < 0) return
        val body = msg.optJSONObject("body") ?: JSONObject()
        val reply = Reply { result, error ->
            val out = JSONObject().put("id", id)
            if (error != null) out.put("error", error) else out.put("result", result ?: JSONObject.NULL)
            activity.runOnUiThread { replyProxy.postMessage(out.toString()) }
        }
        when (msg.optString("handler")) {
            // Every storage call answers, even if reading or writing a file fails, so the page never waits forever.
            "kv" -> io.execute {
                try {
                    storage.handle(body, reply)
                } catch (e: Exception) {
                    reply(null, e.message ?: "Storage failed")
                }
            }
            "secure" -> secure.handle(body, reply)
            "app" -> app.handle(body, reply)
            else -> reply(null, "Unknown call")
        }
    }
}
