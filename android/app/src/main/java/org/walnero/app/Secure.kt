package org.walnero.app

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Fingerprint or face unlock, the Android version of the iPhone app's Face ID. The wallet password is encrypted with a key that
 * lives in Android's hardware keystore and only works right after a strong biometric check on this phone. Android destroys the
 * key if new fingerprints or faces are added, and then the wallet asks for the password instead ("changed"). Same calls and
 * answers as the iPhone app's Secure.
 */
class Secure(private val activity: MainActivity) {
    private val prefs = activity.getSharedPreferences("walnero-secure", Context.MODE_PRIVATE)

    fun handle(body: JSONObject, reply: Reply) {
        val slot = if (body.optString("slot") == "stagenet") ".test" else ""
        when (body.optString("op")) {
            "status" -> reply(status(slot), null)
            "asked" -> {
                prefs.edit().putBoolean("asked$slot", true).apply()
                reply(null, null)
            }
            "enable" -> {
                val password = body.optString("password")
                if (password.isEmpty()) reply(null, "No password") else activity.runOnUiThread { enable(password, slot, reply) }
            }
            "unlock" -> activity.runOnUiThread { unlock(slot, reply) }
            "disable" -> {
                forget(slot)
                prefs.edit().putBoolean("enabled$slot", false).apply()
                reply(null, null)
            }
            else -> reply(null, "Unknown call")
        }
    }

    private fun available() =
        BiometricManager.from(activity).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) == BiometricManager.BIOMETRIC_SUCCESS

    private fun kind(): String {
        val pm = activity.packageManager
        return when {
            pm.hasSystemFeature(PackageManager.FEATURE_FINGERPRINT) -> "Fingerprint"
            Build.VERSION.SDK_INT >= 29 && pm.hasSystemFeature(PackageManager.FEATURE_FACE) -> "Face Unlock"
            else -> "Biometrics"
        }
    }

    private fun status(slot: String): JSONObject {
        val available = available()
        return JSONObject()
            .put("available", available)
            .put("kind", kind())
            .put("enabled", available && prefs.getBoolean("enabled$slot", false) && prefs.contains("ct$slot"))
            .put("asked", prefs.getBoolean("asked$slot", false))
    }

    private fun alias(slot: String) = "walnero-unlock$slot"

    private fun newKey(slot: String): SecretKey {
        val spec = KeyGenParameterSpec.Builder(alias(slot), KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setUserAuthenticationRequired(true)
            .setInvalidatedByBiometricEnrollment(true)
        if (Build.VERSION.SDK_INT >= 30) spec.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(spec.build())
        return generator.generateKey()
    }

    private fun key(slot: String): SecretKey? {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        return store.getKey(alias(slot), null) as? SecretKey
    }

    private fun forget(slot: String) {
        try {
            KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(alias(slot))
        } catch (e: Exception) {
            // nothing to delete
        }
        prefs.edit().remove("ct$slot").remove("iv$slot").apply()
    }

    private fun prompt(title: String, cipher: Cipher, done: (Cipher?, String?) -> Unit) {
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle(title)
            .setNegativeButtonText("Use password")
            .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
            .build()
        val prompt = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                done(result.cryptoObject?.cipher, null)
            }

            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                done(null, reason(errorCode))
            }
        })
        prompt.authenticate(info, BiometricPrompt.CryptoObject(cipher))
    }

    private fun reason(code: Int) = when (code) {
        BiometricPrompt.ERROR_NEGATIVE_BUTTON -> "password"
        BiometricPrompt.ERROR_USER_CANCELED, BiometricPrompt.ERROR_CANCELED -> "cancel"
        BiometricPrompt.ERROR_LOCKOUT, BiometricPrompt.ERROR_LOCKOUT_PERMANENT -> "lockout"
        BiometricPrompt.ERROR_NO_BIOMETRICS, BiometricPrompt.ERROR_HW_UNAVAILABLE, BiometricPrompt.ERROR_HW_NOT_PRESENT -> "unavailable"
        else -> "failed"
    }

    /** Checks the finger or face first, then saves the password behind it. */
    private fun enable(password: String, slot: String, reply: Reply) {
        if (!available()) return reply(JSONObject().put("ok", false).put("error", "unavailable"), null)
        val cipher = try {
            forget(slot)
            Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, newKey(slot)) }
        } catch (e: Exception) {
            return reply(JSONObject().put("ok", false).put("error", "keystore"), null)
        }
        prompt("Turn on ${kind()} for Walnero", cipher) { ready, error ->
            if (ready == null) return@prompt reply(JSONObject().put("ok", false).put("error", error ?: "failed"), null)
            try {
                val sealed = ready.doFinal(password.toByteArray(Charsets.UTF_8))
                prefs.edit()
                    .putString("ct$slot", b64(sealed))
                    .putString("iv$slot", b64(ready.iv))
                    .putBoolean("enabled$slot", true)
                    .apply()
                reply(JSONObject().put("ok", true), null)
            } catch (e: Exception) {
                reply(JSONObject().put("ok", false).put("error", "keystore"), null)
            }
        }
    }

    /** One finger or face check opens the key and the password comes out; no second prompt. */
    private fun unlock(slot: String, reply: Reply) {
        val sealed = prefs.getString("ct$slot", null)
        val iv = prefs.getString("iv$slot", null)
        val key = try {
            key(slot)
        } catch (e: Exception) {
            null
        }
        if (sealed == null || iv == null || key == null) return reply(JSONObject().put("error", "changed"), null)
        val cipher = try {
            Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, unb64(iv))) }
        } catch (e: KeyPermanentlyInvalidatedException) {
            forget(slot)
            prefs.edit().putBoolean("enabled$slot", false).apply()
            return reply(JSONObject().put("error", "changed"), null)
        } catch (e: Exception) {
            return reply(JSONObject().put("error", "failed"), null)
        }
        prompt("Unlock Walnero", cipher) { ready, error ->
            if (ready == null) return@prompt reply(JSONObject().put("error", error ?: "failed"), null)
            try {
                reply(JSONObject().put("password", String(ready.doFinal(unb64(sealed)), Charsets.UTF_8)), null)
            } catch (e: Exception) {
                reply(JSONObject().put("error", "failed"), null)
            }
        }
    }

    private fun b64(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.NO_WRAP)
    private fun unb64(text: String) = Base64.decode(text, Base64.NO_WRAP)
}
