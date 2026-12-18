package org.walnero.app

import android.content.Context
import android.net.Uri
import android.webkit.WebResourceResponse
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * The fast-open feed, kept on this phone. The wallet's feed requests (feed.walnero.org and the test network's) come through here:
 * a finished file that's already saved is served from the phone, anything else is downloaded, saved and served. The manifest is
 * always fetched fresh (the saved copy is only for when there's no connection). Files are only kept once the chain has moved
 * past their last block, so a file is never frozen half-full. About a month of files, oldest dropped first.
 */
object FeedCache {
    const val MAINNET_HOST = "feed.walnero.org"
    const val STAGENET_HOST = "stagenet-feed.walnero.org"
    private const val KEEP_BYTES = 400L * 1024 * 1024
    private val names = Regex("^(manifest\\.json|([dh])-([0-9]{1,10})\\.bin)$")

    fun serve(context: Context, url: Uri, method: String): WebResourceResponse? {
        if (method != "GET") return null
        val name = url.lastPathSegment ?: return null
        val match = names.matchEntire(name) ?: return null
        if (url.path != "/$name") return null
        val net = if (url.host == STAGENET_HOST) "stagenet" else "mainnet"
        val dir = File(context.noBackupFilesDir, "feed/$net").apply { mkdirs() }
        val saved = File(dir, name)
        return try {
            if (name == "manifest.json") {
                val fresh = fetch(url)
                when {
                    fresh != null -> { save(saved, fresh); respond(fresh, "application/json") }
                    saved.exists() -> respond(saved.readBytes(), "application/json")
                    else -> null
                }
            } else if (saved.exists() && saved.length() > 0) {
                respond(saved.readBytes(), "application/octet-stream")
            } else {
                val bytes = fetch(url) ?: return null
                val start = match.groupValues[3].toLong()
                val size = if (match.groupValues[2] == "d") 720 else 30
                if (start + size - 1 <= tip(dir)) {
                    save(saved, bytes)
                    prune(dir)
                }
                respond(bytes, "application/octet-stream")
            }
        } catch (e: Exception) {
            null
        }
    }

    /** The chain height the saved manifest says the feed reaches. */
    private fun tip(dir: File): Long = try {
        JSONObject(File(dir, "manifest.json").readText()).optLong("tip", -1)
    } catch (e: Exception) {
        -1
    }

    private fun fetch(url: Uri): ByteArray? = try {
        val conn = (URL(url.toString()).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 60_000
            useCaches = false
        }
        if (conn.responseCode == 200) conn.inputStream.use { it.readBytes() } else null
    } catch (e: Exception) {
        null
    }

    private fun save(file: File, bytes: ByteArray) {
        // Its own temporary name, so two downloads of the same file never write into each other.
        val tmp = File(file.parentFile, file.name + "." + System.nanoTime() + ".tmp")
        tmp.writeBytes(bytes)
        if (!tmp.renameTo(file)) tmp.delete()
    }

    private fun respond(bytes: ByteArray, type: String) = WebResourceResponse(
        type, null, 200, "OK", mapOf("Access-Control-Allow-Origin" to "*", "Cache-Control" to "no-store"), ByteArrayInputStream(bytes),
    )

    private fun prune(dir: File) {
        val files = dir.listFiles { f -> f.name.endsWith(".bin") }?.sortedByDescending { it.lastModified() } ?: return
        var total = 0L
        for (f in files) {
            total += f.length()
            if (total > KEEP_BYTES) f.delete()
        }
    }
}
