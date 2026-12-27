package app.crosstalk.android

import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.core.content.FileProvider
import java.io.File
import java.security.MessageDigest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Request
import okhttp3.ResponseBody
import org.json.JSONObject

private const val ROOT = "https://github.com/channelramble/crosstalk-app/releases/download/"
private const val APK = "Crosstalk-android.apk"
private const val MAX_APK = 128L * 1024 * 1024
private val releasePattern = Regex("""v[0-9]+\.[0-9]+\.[0-9]+""")
internal fun validRelease(value: String) = value.length <= 48 && releasePattern.matches(value)

internal class ApkAsset(val version: String, val size: Long, val digest: String) {
    fun verify(file: File) {
        check(file.length() == size)
        val sha = MessageDigest.getInstance("SHA-256")
        file.inputStream().buffered().use { stream ->
            val block = ByteArray(64 * 1024)
            while (true) {
                val count = stream.read(block)
                if (count < 0) break
                sha.update(block, 0, count)
            }
        }
        check(sha.digest().joinToString("") { "%02x".format(it) } == digest)
    }
}

internal fun apkAsset(info: JSONObject): ApkAsset {
    val version = info.text("version")
    val file = info.getJSONObject("files").getJSONObject("android")
    val size = file.opt("size")
    val digest = file.text("sha256").lowercase()
    require(validRelease("v$version") && file.text("name") == APK)
    require((size is Int || size is Long) && (size as Number).toLong() in 1..MAX_APK)
    require(digest.matches(Regex("[0-9a-f]{64}")))
    return ApkAsset(version, (size as Number).toLong(), digest)
}

internal fun releaseAssetHost(url: HttpUrl) = url.isHttps && url.port == 443 &&
    url.username.isEmpty() && url.password.isEmpty() && url.fragment == null &&
    url.host in setOf("release-assets.githubusercontent.com", "objects.githubusercontent.com")

/** No hub URL, bearer token, WebView cookies or page-supplied filename enter these requests. */
private fun <T> download(tag: String, name: String, read: (ResponseBody) -> T): T {
    require(validRelease(tag) && name in setOf("apps.json", APK))
    var url = "$ROOT$tag/$name".toHttpUrl()
    repeat(4) {
        network.newCall(Request.Builder().url(url).build()).execute().use { response ->
            if (response.code == 200) return read(response.body)
            check(response.isRedirect)
            url = checkNotNull(response.header("Location")?.let(url::resolve)).also { check(releaseAssetHost(it)) }
        }
    }
    error("Too many download redirects")
}

// Android 9 can omit SigningInfo for APK archives. Never fall back to a
// matching historical signature if current signer information is available.
internal fun <T> sameSigners(installed: Array<out T>?, legacyInstalled: Array<out T>?,
    candidate: Array<out T>?, legacyCandidate: Array<out T>?): Boolean {
    val current = installed?.takeIf { it.isNotEmpty() } ?: legacyInstalled
    val update = candidate?.takeIf { it.isNotEmpty() } ?: legacyCandidate
    return !current.isNullOrEmpty() && update?.toSet() == current.toSet()
}

@Suppress("DEPRECATION")
private fun verifyPackage(context: Context, file: File, version: String) {
    val manager = context.packageManager
    val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES or PackageManager.GET_SIGNATURES
        else PackageManager.GET_SIGNATURES
    val installed = manager.getPackageInfo(context.packageName, flags)
    val candidate = checkNotNull(manager.getPackageArchiveInfo(file.absolutePath, flags))
    fun PackageInfo.build() = if (Build.VERSION.SDK_INT >= 28) longVersionCode else versionCode.toLong()
    fun PackageInfo.signers() = if (Build.VERSION.SDK_INT >= 28) signingInfo?.apkContentsSigners else null
    check(sameSigners(installed.signers(), installed.signatures, candidate.signers(), candidate.signatures))
    check(candidate.packageName == context.packageName && candidate.versionName == version)
    check(candidate.build() > installed.build())
}

private suspend fun verifiedApk(context: Context, tag: String): Uri = withContext(Dispatchers.IO) {
    val asset = download(tag, "apps.json") { body ->
        val source = body.source()
        check(!source.request(128L * 1024 + 1))
        apkAsset(JSONObject(source.readUtf8()))
    }
    val folder = File(context.cacheDir, "verified-updates").also { check(it.isDirectory || it.mkdirs()) }
    folder.listFiles()?.filter { it.lastModified() < System.currentTimeMillis() - 86_400_000 }?.forEach { it.delete() }
    check(folder.usableSpace > asset.size + 64L * 1024 * 1024)
    val file = File.createTempFile("Crosstalk-", ".apk", folder)
    val scope = currentCoroutineContext()
    try {
        download(tag, APK) { body ->
            check(body.contentLength() == -1L || body.contentLength() == asset.size)
            val input = body.byteStream()
            val block = ByteArray(64 * 1024)
            file.outputStream().buffered().use { stream ->
                var length = 0L
                while (true) {
                    scope.ensureActive()
                    val count = input.read(block)
                    if (count < 0) break
                    length += count
                    check(length <= asset.size)
                    stream.write(block, 0, count)
                }
                check(length == asset.size)
            }
        }
        verifyPackage(context, file, asset.version)
        asset.verify(file)
        scope.ensureActive()
        FileProvider.getUriForFile(context, context.packageName + ".files", file)
    } catch (error: Exception) {
        file.delete()
        throw error
    }
}

@Composable
internal fun UpdatePrompt(host: Browser, tag: String) {
    val activity = host.context
    val scope = rememberCoroutineScope()
    var busy by remember(tag) { mutableStateOf(false) }
    var error by remember(tag) { mutableStateOf<String?>(null) }
    val close = { host.updateTag = null }
    AlertDialog(
        onDismissRequest = close,
        properties = androidx.compose.ui.window.DialogProperties(dismissOnClickOutside = !busy),
        title = { Text("Update Crosstalk?") },
        text = { Text(error ?: if (busy) "Downloading and checking the Android app…"
            else "Installed version ${BuildConfig.VERSION_NAME}. Download from the Crosstalk release $tag on GitHub? Android may ask you to allow “Install unknown apps” for Crosstalk. You confirm the update in Android’s installer.") },
        confirmButton = {
            Button(enabled = !busy, onClick = {
                busy = true
                error = null
                scope.launch {
                    try {
                        if (!activity.packageManager.canRequestPackageInstalls()) {
                            activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                Uri.parse("package:${activity.packageName}")))
                            error = "Allow installs from Crosstalk in Android settings, then tap Download again."
                        } else {
                            val file = verifiedApk(activity, tag)
                            if (host.updateTag != tag || host.session == null) return@launch
                            activity.startActivity(Intent(Intent.ACTION_VIEW)
                                .setDataAndType(file, "application/vnd.android.package-archive")
                                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
                            close()
                        }
                    } catch (cancelled: CancellationException) { throw cancelled }
                    catch (_: Exception) {
                        error = "Couldn’t open a verified newer app. Check your connection and free space, then retry. Use only an APK signed by the same publisher."
                    } finally { busy = false }
                }
            }) { Text("Download") }
        },
        dismissButton = { TextButton(onClick = close) { Text("Cancel") } },
    )
}
