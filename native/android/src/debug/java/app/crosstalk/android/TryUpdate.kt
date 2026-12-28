package app.crosstalk.android

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import java.io.File
import java.security.MessageDigest

/** Debug builds only. The emulator hands over a newer build it put in this app's own files, and it goes in the usual way. */
class TryUpdate : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val file = File(context.cacheDir, "verified-updates/next.apk")
        val version = checkNotNull(intent.getStringExtra("version"))
        val digest = MessageDigest.getInstance("SHA-256").digest(file.readBytes()).joinToString("") { "%02x".format(it) }
        SelfUpdate.of(context).run {
            arrived(file, ApkAsset(version, file.length(), digest), "v$version")
            if (intent.getBooleanExtra("now", false)) install(asked = true)
        }
    }
}
