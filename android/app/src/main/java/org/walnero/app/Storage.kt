package org.walnero.app

import android.content.Context
import org.json.JSONObject
import java.io.File

/**
 * The wallet's saved data: the vault, the wallet file, the last balance, saved names. All of it arrives already encrypted with
 * a key made from the password. Kept in the app's own private files, in the folder Android never backs up (the recovery words
 * are the backup). The same calls as the iPhone app's Storage.
 */
class Storage(context: Context) {
    private val dir = File(context.noBackupFilesDir, "wallet").apply { mkdirs() }
    private val keyPattern = Regex("^[A-Za-z0-9-]{1,64}$")

    fun handle(body: JSONObject, reply: Reply) {
        val key = body.optString("key")
        if (!keyPattern.matches(key)) return reply(null, "Not allowed")
        val file = File(dir, "$key.json")
        when (body.optString("op")) {
            "get" -> reply(if (file.exists()) file.readText() else null, null)
            "set" -> {
                if (!body.has("value") || body.isNull("value")) return reply(null, "Nothing to save")
                try {
                    // Written whole, then swapped in, so a crash never leaves half a file.
                    val tmp = File(dir, "$key.json.tmp")
                    tmp.writeText(body.getString("value"))
                    if (!tmp.renameTo(file)) {
                        file.delete()
                        if (!tmp.renameTo(file)) return reply(null, "Couldn't save")
                    }
                    reply(null, null)
                } catch (e: Exception) {
                    reply(null, e.message ?: "Couldn't save")
                }
            }
            "del" -> {
                file.delete()
                reply(null, null)
            }
            else -> reply(null, "Unknown storage call")
        }
    }
}
