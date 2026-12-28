package app.crosstalk.android

import android.content.Context
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import java.io.File
import java.security.MessageDigest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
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
internal fun verifyPackage(context: Context, file: File, version: String) {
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

/** The release's checked package. `progress` hears how much of it is here, in percent. */
internal suspend fun verifiedApk(context: Context, tag: String, progress: (Int) -> Unit): Pair<File, ApkAsset> = withContext(Dispatchers.IO) {
    val asset = download(tag, "apps.json") { body ->
        val source = body.source()
        check(!source.request(128L * 1024 + 1))
        apkAsset(JSONObject(source.readUtf8()))
    }
    val folder = File(context.cacheDir, "verified-updates").also { check(it.isDirectory || it.mkdirs()) }
    folder.listFiles()?.forEach { it.delete() }
    check(folder.usableSpace > asset.size + 64L * 1024 * 1024)
    val file = File.createTempFile("Crosstalk-", ".apk", folder)
    val scope = currentCoroutineContext()
    try {
        download(tag, APK) { body ->
            check(body.contentLength() == -1L || body.contentLength() == asset.size)
            val input = body.byteStream()
            val block = ByteArray(256 * 1024)
            file.outputStream().buffered().use { stream ->
                var length = 0L
                while (true) {
                    scope.ensureActive()
                    val count = input.read(block)
                    if (count < 0) break
                    length += count
                    check(length <= asset.size)
                    stream.write(block, 0, count)
                    progress((length * 100 / asset.size).toInt().coerceAtMost(99))
                }
                check(length == asset.size)
            }
        }
        verifyPackage(context, file, asset.version)
        asset.verify(file)
        scope.ensureActive()
        file to asset
    } catch (error: Exception) {
        file.delete()
        throw error
    }
}
