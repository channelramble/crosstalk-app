package app.crosstalk.android

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

/** Runs only on the IO dispatcher. The installation holds ciphertext, never an exportable key. */
internal class Vault(context: Context) {
    private val store = PrivateJson(context, "paired.bin", "crosstalk.session.v1")
    fun save(session: Session) = store.saveSession(session.json)
    fun load(): Session? = store.load()?.let { requireNotNull(Session.restore(it)) }
    fun loadForStartup(): Session? = store.loadSession()?.let { requireNotNull(Session.restore(it)) }
    fun forget() = store.forget()
}

internal class UnreadablePairing : Exception()

// Only a confirmed key reset or an empty store permits a new pairing. A
// transient read error must not turn an incoming link into a replacement.
internal sealed interface StartupPairing {
    class Loaded(val session: Session?) : StartupPairing
    object Reset : StartupPairing
    object Retry : StartupPairing
}

internal fun readPairing(load: () -> Session?): StartupPairing = try {
    StartupPairing.Loaded(load())
} catch (_: UnreadablePairing) {
    StartupPairing.Reset
} catch (cancelled: kotlinx.coroutines.CancellationException) {
    throw cancelled
} catch (_: Exception) {
    StartupPairing.Retry
}

internal class PrivateJson(context: Context, name: String, private val alias: String) {
    private val file = AtomicFile(File(context.noBackupFilesDir, name))
    private companion object { val lock = Any() }

    private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun key(create: Boolean): SecretKey {
        (store().getKey(alias, null) as? SecretKey)?.let { return it }
        if (!create) throw UnreadablePairing()
        val spec = KeyGenParameterSpec.Builder(
            alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        ).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(spec)
            generateKey()
        }
    }

    fun save(data: JSONObject) = synchronized(lock) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(true))
        check(cipher.iv.size == 12)
        val bytes = cipher.iv + cipher.doFinal(data.toString().toByteArray())
        val out = file.startWrite()
        try {
            out.write(bytes)
            file.finishWrite(out)
        } catch (error: Exception) {
            file.failWrite(out)
            throw error
        }
    }

    fun load(): JSONObject? = synchronized(lock) {
        if (!file.baseFile.exists()) return null
        val bytes = file.readFully()
        if (bytes.size <= 28) throw UnreadablePairing()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, bytes, 0, 12))
        val clear = cipher.doFinal(bytes, 12, bytes.size - 12)
        JSONObject(String(clear, Charsets.UTF_8))
    }

    private fun reset() {
        store().deleteEntry(alias)
        file.delete()
    }

    // Starts the file over only when its key is gone for good. A locked
    // phone, storage failure or temporary Keystore outage must not wipe it.
    fun loadSession(): JSONObject? = synchronized(lock) {
        try {
            load()
        } catch (failure: Exception) {
            if (generateSequence<Throwable>(failure) { it.cause }.none {
                it is KeyPermanentlyInvalidatedException || it is UnreadablePairing ||
                    it is javax.crypto.BadPaddingException || it is javax.crypto.IllegalBlockSizeException
            }) throw failure
            reset()
            throw UnreadablePairing()
        }
    }

    fun saveSession(data: JSONObject) = synchronized(lock) {
        try {
            save(data)
        } catch (failure: Exception) {
            if (generateSequence<Throwable>(failure) { it.cause }.none { it is KeyPermanentlyInvalidatedException }) throw failure
            reset()
            save(data) // One attempt with a fresh key. The pairing form owns further retries.
        }
    }

    fun forget(): Unit = synchronized(lock) {
        if (!file.baseFile.exists()) return@synchronized
        // A deliberate sign-out must drop the saved data even if Keystore
        // happens to be unavailable at that moment. Its key alone says nothing.
        file.delete()
        check(!file.baseFile.exists())
        runCatching { store().deleteEntry(alias) }
    }
}

internal class PairingFailure(val reason: String, val rejected: Boolean = false) : Exception()

/** Held only by the pairing form. Never put a code or a token into saved state. */
internal class PairingAttempt {
    private var accepted: Session? = null
    private var target: Pair<String, String>? = null

    fun canRetry(next: Pair<String, String>?) = accepted != null && next == target

    suspend fun submit(address: String, code: String, exchange: suspend () -> Session, save: suspend (Session) -> Unit) {
        val next = HubAddress.parse(address, code)
        if (!canRetry(next)) {
            accepted = null
            target = next
            accepted = exchange()
        }
        save(checkNotNull(accepted))
        accepted = null
        target = null
    }

    fun failure(allowed: Boolean) = when {
        accepted != null -> "The code was accepted. Couldn’t save the sign-in on this phone. Try saving again."
        !allowed -> "Allow Crosstalk to reach devices on your network in Android settings."
        else -> "Couldn’t reach the computer. Check the address and connection."
    }
}

internal fun hubError(status: Int, body: String?): String? {
    val text = body.orEmpty().trim()
    val sentence = runCatching { JSONObject(text).text("error").trim() }.getOrNull()
    if (!sentence.isNullOrBlank()) return sentence.take(1024)
    // The hub rejects an unknown Host before routing the request. That
    // particular response is text/plain. Never display an HTML proxy page.
    if (status == 421 && text.isNotEmpty() && text.length <= 1024 &&
        text.first() !in "<{[" && text.none(Char::isISOControl)) return text
    return if (status == 502 || status == 503) "Crosstalk isn’t running on this computer." else null
}

internal fun pairingError(status: Int, body: String?): PairingFailure {
    return PairingFailure(hubError(status, body) ?: when (status) {
        401 -> "That code was not accepted. Make a new one in Paired devices."
        429 -> "Too many attempts. Wait a little, then pair again."
        else -> "Couldn’t pair with the computer. Check the address and connection."
    }, rejected = status == 401)
}

internal fun java.io.InputStream.pairingResponse() = bufferedReader().use { stream ->
    val result = StringBuilder()
    val chunk = CharArray(2048)
    while (true) {
        val n = stream.read(chunk)
        if (n < 0) break
        if (result.length + n > 32_768) throw IOException()
        result.append(chunk, 0, n)
    }
    result.toString()
}

internal val deviceName: String
    get() = android.os.Build.MODEL.orEmpty().trim().take(64).ifBlank { "Android phone" }

internal fun pair(address: String, code: String): Session {
    val (home, normalized) = HubAddress.parse(address, code)
        ?: throw PairingFailure(if (address.startsWith("http://", true) && HubAddress.origin(address) == null)
            "Outside your home network, use an HTTPS address so your code stays private."
        else "Enter the computer’s address and the eight-character code, or paste the full pairing link.")
    val connection = URL("$home/api/pair").openConnection() as HttpURLConnection
    try {
        connection.requestMethod = "POST"
        connection.instanceFollowRedirects = false
        connection.useCaches = false
        connection.connectTimeout = 12_000
        connection.readTimeout = 15_000
        connection.doOutput = true
        connection.setRequestProperty("Content-Type", "application/json")
        val body = JSONObject().put("name", deviceName).put("platform", "Android app").put("code", normalized)
        connection.outputStream.use { it.write(body.toString().toByteArray()) }
        val status = connection.responseCode
        if (status != 200) throw pairingError(status, runCatching { connection.errorStream?.pairingResponse() }.getOrNull())
        val response = JSONObject(connection.inputStream.pairingResponse())
        return Session.paired(home, response.getString("token"), deviceName)
    } finally {
        connection.disconnect()
    }
}
