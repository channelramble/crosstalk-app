package app.crosstalk.android

import java.io.File
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class AppUpdateTest {
    @Test fun androidNineArchiveWithoutSigningInfoStillNeedsTheSameSetOfSigners() {
        val installed = arrayOf("publisher", "co-signer")
        val same = installed.reversedArray()
        assertTrue(sameSigners(installed, null, null, same))
        assertTrue(sameSigners(null, installed, emptyArray(), same))
        assertFalse(sameSigners(installed, null, null, arrayOf("publisher")))
        assertFalse(sameSigners(installed, null, arrayOf("other"), same))
        assertFalse(sameSigners(installed, null, null, null))
        assertFalse(sameSigners<String>(emptyArray(), null, null, emptyArray()))
    }

    private val hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    private fun sample(name: String = "Crosstalk-android.apk", size: Any = 3, sha: String = hash) = JSONObject()
        .put("version", "1.0.2").put("files", JSONObject().put("android",
            JSONObject().put("name", name).put("size", size).put("sha256", sha)))

    @Test fun useOnlyVersionTagsAndGitHubAssetRedirects() {
        assertTrue(validRelease("v0.15.4"))
        for (bad in listOf("", "v1.0", "v1.0.0?abc", "v1.2.3/../x", "v1.2.3\n", "https://outside.invalid/"))
            assertFalse(validRelease(bad))
        assertTrue(releaseAssetHost("https://release-assets.githubusercontent.com/test".toHttpUrl()))
        for (bad in listOf("http://release-assets.githubusercontent.com/", "https://objects.githubusercontent.com:444/",
            "https://objects.githubusercontent.com.invalid/", "https://x@release-assets.githubusercontent.com/"))
            assertFalse(releaseAssetHost(bad.toHttpUrl()))
    }

    @Test fun checkManifestAndDownloadedBytes() {
        val entry = apkAsset(sample())
        assertEquals("1.0.2", entry.version)
        for (bad in listOf(sample(name = "Other.apk"), sample(size = -1), sample(size = "3"),
            sample(size = 200_000_000), sample(sha = "abc"), sample().put("version", "1.0.0/")))
            assertThrows(IllegalArgumentException::class.java) { apkAsset(bad) }
        val file = File.createTempFile("test-", ".bin")
        try {
            file.writeText("abc")
            entry.verify(file)
            file.writeText("abd")
            assertThrows(IllegalStateException::class.java) { entry.verify(file) }
            file.writeText("a")
            assertThrows(IllegalStateException::class.java) { entry.verify(file) }
        } finally { file.delete() }
    }
}
