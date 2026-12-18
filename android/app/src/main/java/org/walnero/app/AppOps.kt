package org.walnero.app

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * The few things the wallet page asks of the app itself, the same calls the iPhone app answers:
 * - which network it's on (real Monero or the free test network); switching restarts the page on the other one.
 * - free test coins from CypherFaucet's keyless API, which doesn't let web pages call it directly.
 * - copying a secret: marked sensitive so Android hides it in the clipboard preview, and cleared after a minute.
 * - notifications the page worked out (Notifier), and Google's QR scanner for paying (no camera permission needed).
 * - Tor isn't in the Android app yet, so it says so.
 */
class AppOps(private val activity: MainActivity) {
    private val main = Handler(Looper.getMainLooper())

    fun handle(body: JSONObject, reply: Reply) {
        when (body.optString("op")) {
            "setNet" -> {
                val net = if (body.optString("net") == "stagenet") "stagenet" else "mainnet"
                activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("net", net).commit()
                reply(null, null)
                activity.reloadForNetwork()
            }
            "faucet" -> faucet(body.optString("address"), reply)
            "copySecret" -> copySecret(body.optString("text"), reply)
            "torStatus" -> reply(JSONObject().put("on", false).put("wanted", false).put("state", "off").put("progress", 0).put("supported", false), null)
            "tor", "torCheck" -> reply(JSONObject().put("ok", false).put("message", "Tor isn't in the Android app yet."), null)
            "notify" -> {
                val title = body.optString("title")
                val shown = title.isNotEmpty() && Notifier.show(activity, body.optString("id"), title, body.optString("body"))
                reply(JSONObject().put("ok", shown), null)
            }
            "notifyAsk" -> activity.runOnUiThread { activity.requestNotificationPermission { ok -> reply(JSONObject().put("ok", ok), null) } }
            "scanQR" -> activity.runOnUiThread { scan(reply) }
            else -> reply(null, "Unknown call")
        }
    }

    private fun faucet(address: String, reply: Reply) {
        if (network(activity) != "stagenet" || address.isEmpty()) {
            return reply(JSONObject().put("ok", false).put("message", "Test coins only go to the test network."), null)
        }
        Thread {
            var result = JSONObject().put("ok", false).put("message", "The faucet didn't answer. Try again in a bit.")
            try {
                val conn = (URL("https://cypherfaucet.com/api/v1/claim").openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 30_000
                    readTimeout = 30_000
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                }
                conn.outputStream.use { it.write(JSONObject().put("network", "xmr-stagenet").put("address", address).toString().toByteArray()) }
                val text = (if (conn.responseCode < 400) conn.inputStream else conn.errorStream)?.bufferedReader()?.use { it.readText() }.orEmpty()
                val json = JSONObject(text)
                result = if (json.optBoolean("ok")) {
                    JSONObject().put("ok", true).put("amount", json.optString("amount", "0.01")).put("txid", json.optString("txid"))
                } else {
                    val said = json.optString("error").ifEmpty { json.optString("message") }
                    JSONObject().put("ok", false).put("message", said.ifEmpty { "The faucet said no. It gives once an hour." })
                }
            } catch (e: Exception) {
                result.put("message", e.message ?: "The faucet didn't answer. Try again in a bit.")
            }
            reply(result, null)
        }.start()
    }

    private fun copySecret(text: String, reply: Reply) {
        if (text.isEmpty()) return reply(JSONObject().put("ok", false), null)
        main.post {
            val clipboard = activity.getSystemService(ClipboardManager::class.java)
            val data = ClipData.newPlainText("Walnero", text)
            data.description.extras = PersistableBundle().apply {
                putBoolean(if (Build.VERSION.SDK_INT >= 33) ClipDescription.EXTRA_IS_SENSITIVE else "android.content.extra.IS_SENSITIVE", true)
            }
            clipboard.setPrimaryClip(data)
            main.postDelayed({
                val now = try {
                    clipboard.primaryClip?.getItemAt(0)?.text?.toString()
                } catch (e: Exception) {
                    null
                }
                if (now == text) {
                    if (Build.VERSION.SDK_INT >= 28) clipboard.clearPrimaryClip() else clipboard.setPrimaryClip(ClipData.newPlainText("", ""))
                }
            }, 60_000)
            reply(JSONObject().put("ok", true), null)
        }
    }

    private fun scan(reply: Reply) {
        val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
        GmsBarcodeScanning.getClient(activity, options).startScan()
            .addOnSuccessListener { code ->
                val text = code.rawValue
                reply(if (text.isNullOrEmpty()) JSONObject().put("ok", false) else JSONObject().put("ok", true).put("text", text), null)
            }
            .addOnCanceledListener { reply(JSONObject().put("ok", false), null) }
            .addOnFailureListener { reply(JSONObject().put("ok", false), null) }
    }

    companion object {
        private const val PREFS = "walnero-app"

        /** "mainnet" or "stagenet". */
        fun network(context: Context) =
            if (context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("net", "mainnet") == "stagenet") "stagenet" else "mainnet"
    }
}
