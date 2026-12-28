package app.crosstalk.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.os.Build
import androidx.core.content.FileProvider
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import kotlin.coroutines.resume
import kotlin.coroutines.suspendCoroutine

/** How long the app has to be left before a newer version goes in: not while someone looks something up elsewhere. */
private const val LEFT_FOR = 2 * 60_000L
private const val JOB = 7

internal enum class Step { NONE, GETTING, READY, INSTALLING, FAILED }

/** What an update that has arrived may do. */
internal enum class Way { WAIT, SILENT, ASK }

/**
 * `asked`: the person tapped it just now. `silent`: Android lets this app replace itself without asking. `back`: a notification
 * can bring them back, because the app closes at that moment and Android doesn't let it open itself again.
 */
internal fun way(asked: Boolean, silent: Boolean, automatic: Boolean, back: Boolean): Way = when {
    asked -> if (silent && back) Way.SILENT else Way.ASK
    silent && automatic -> Way.SILENT
    else -> Way.WAIT
}

internal fun newerVersion(other: String, now: String): Boolean {
    if (!validRelease("v$other") || !validRelease("v$now")) return false
    val steps = other.split('.').map(String::toLong).zip(now.split('.').map(String::toLong))
    return steps.firstOrNull { it.first != it.second }?.let { it.first > it.second } ?: false
}

internal fun installProblem(status: Int): String = when (status) {
    PackageInstaller.STATUS_FAILURE_STORAGE -> "There isn’t enough free space. Free some up, then try again."
    PackageInstaller.STATUS_FAILURE_BLOCKED -> "This phone’s settings or Play Protect blocked it. The app stays as it is."
    PackageInstaller.STATUS_FAILURE_INCOMPATIBLE -> "It doesn’t work with this phone’s Android version. The app stays as it is."
    else -> "Android couldn’t install it. The app stays as it is. Try again."
}

/**
 * Puts a newer Crosstalk in place of this one. AppUpdate fetches it and checks it. Android then changes the app over once it
 * has been left for a while, without asking, if Crosstalk may install apps. The first time, and before Android 12, the person
 * confirms it. Android keeps no older version, so one that doesn't start can't be taken back here. It checks the package
 * itself first, and the same signer has to have made it.
 */
internal class SelfUpdate private constructor(private val context: Context) {
    companion object {
        @Volatile private var one: SelfUpdate? = null
        fun of(context: Context) = one ?: synchronized(this) { one ?: SelfUpdate(context.applicationContext).also { one = it } }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val saved = context.getSharedPreferences("app-update", Context.MODE_PRIVATE)
    /** The window that's open, if one is: it hears how things stand, and knows whether closing it would lose something. */
    var window: MainActivity? = null
    private var step = Step.NONE
    private var version: String? = null
    private var percent: Int? = null
    private var why: String? = null
    private var tag: String? = null
    private var noticed: String? = null
    private var wanted = false
    private var asks = false

    init {
        // One that arrived before Android ended the app is still good.
        val file = saved.getString("file", null)?.let(::File)
        if (file?.isFile == true && newerVersion(saved.getString("version", null).orEmpty(), BuildConfig.VERSION_NAME)) {
            step = Step.READY
            version = saved.getString("version", null)
            tag = saved.getString("tag", null)
        }
    }

    val automatic get() = saved.getBoolean("automatic", true)
    private val silent get() = Build.VERSION.SDK_INT >= 31 && context.packageManager.canRequestPackageInstalls() && !asks

    /** How it stands, as the page hears it. */
    fun message(): JSONObject = JSONObject().put("t", "update").put("step", step.name.lowercase()).put("auto", automatic).apply {
        version?.let { put("version", it) }
        if (step == Step.GETTING) percent?.let { put("percent", it) }
        if (step == Step.FAILED) why?.let { put("why", it) }
        if (step == Step.READY && !silent) put("asks", true)
    }

    private fun say(now: Step, reason: String? = null) {
        step = now
        why = reason
        if (now != Step.GETTING) percent = null
        window?.tellUpdate(message())
    }

    // Getting it

    /** A release has a newer app. `now`: the person asked for it, so it goes in as soon as it's here. */
    fun offered(found: String, now: Boolean) {
        if (!validRelease(found)) return
        noticed = found
        wanted = wanted || now
        if (step == Step.GETTING || step == Step.INSTALLING) return
        if (step == Step.READY && tag == found) {
            if (now) install(asked = true)
            return
        }
        // One that Android refused isn't fetched again and again by itself.
        if (!now && (!automatic || saved.getString("failed", null) == found)) return
        // By itself it waits for a connection that doesn't cost anything.
        if (!now && context.getSystemService(ConnectivityManager::class.java).isActiveNetworkMetered) return
        tag = found
        version = null
        say(Step.GETTING)
        scope.launch {
            val result = runCatching {
                verifiedApk(context, found) { part -> scope.launch { progress(part) } }
            }
            val asset = result.getOrNull()
            if (asset == null) {
                wanted = false
                say(Step.FAILED, "Couldn’t get a verified update. Check your connection and free space, then try again.")
                return@launch
            }
            arrived(asset.first, asset.second, found)
        }
    }

    /** It's here and it's right. Kept in words too, so that it's still good after Android ended the app. */
    internal fun arrived(file: File, asset: ApkAsset, found: String) {
        tag = found
        version = asset.version
        asks = false
        saved.edit().putString("file", file.path).putString("version", asset.version).putString("tag", found)
            .putLong("size", asset.size).putString("digest", asset.digest).apply()
        say(Step.READY)
        if (wanted) install(asked = true) else if (window?.inFront != true) later()
    }

    private fun progress(part: Int) {
        if (step != Step.GETTING || part == percent) return
        percent = part
        window?.tellUpdate(message())
    }

    // Putting it in

    fun automatic(on: Boolean) {
        saved.edit().putBoolean("automatic", on).apply()
        window?.tellUpdate(message())
        if (on && step == Step.NONE) noticed?.let { offered(it, now = false) }
    }

    /** The app is in front again, or was left. What waits goes in only once it has been left for a while. */
    fun seen(activity: MainActivity) {
        window = activity
        context.getSystemService(JobScheduler::class.java).cancel(JOB)
        // The person may just have allowed it to install apps.
        if (step == Step.READY) activity.tellUpdate(message())
    }

    fun left() {
        if (step == Step.READY) later()
    }

    private fun later() {
        if (way(asked = false, silent, automatic, back = false) != Way.SILENT) return
        context.getSystemService(JobScheduler::class.java).schedule(
            JobInfo.Builder(JOB, ComponentName(context, InstallWhenLeft::class.java))
                .setMinimumLatency(LEFT_FOR).setOverrideDeadline(6 * LEFT_FOR).build())
    }

    /** Whether closing the app would take something away: the page knows, and so do the files on their way. */
    suspend fun busy(): Boolean {
        val open = window ?: return false
        if (open.inFront || open.transfers.occupied) return true
        return withTimeoutOrNull(4_000) { suspendCoroutine { answer -> open.pageBusy { answer.resume(it) } } } ?: true
    }

    suspend fun installWhenLeft(): Boolean {
        if (step != Step.READY || way(asked = false, silent, automatic, back = false) != Way.SILENT) return true
        if (busy()) return false
        install(asked = false)
        return true
    }

    fun install(asked: Boolean) {
        if (step != Step.READY) return
        val file = saved.getString("file", null)?.let(::File)
        val ready = version
        if (file == null || ready == null) return
        val chosen = way(asked, silent, automatic, back = context.notificationsAllowed())
        if (chosen == Way.WAIT) return
        wanted = false
        say(Step.INSTALLING)
        scope.launch {
            val whole = withContext(Dispatchers.IO) {
                runCatching {
                    ApkAsset(ready, saved.getLong("size", 0), saved.getString("digest", "").orEmpty()).verify(file)
                    verifyPackage(context, file, ready)
                }.isSuccess
            }
            if (!whole) {
                forget()
                say(Step.FAILED, "The update was damaged, so nothing was installed. Try again.")
                return@launch
            }
            if (chosen == Way.ASK) {
                // Android's own screen: it asks for the permission if that's missing, and has an Open button at the end.
                val shown = runCatching {
                    window!!.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(
                        FileProvider.getUriForFile(context, context.packageName + ".files", file), "application/vnd.android.package-archive")
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
                }.isSuccess
                if (shown) say(Step.READY) else say(Step.FAILED, "Android couldn’t open its installer. Try again.")
                return@launch
            }
            runCatching { withContext(Dispatchers.IO) {
                // On the disk before Android ends this process: the new version looks there whether to lead back.
                saved.edit().putBoolean("tapped", asked).commit()
                commit(file)
            } }.onFailure { ended(PackageInstaller.STATUS_FAILURE) }
        }
    }

    private fun commit(file: File) {
        val installer = context.packageManager.packageInstaller
        installer.mySessions.forEach { runCatching { installer.abandonSession(it.sessionId) } }
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName)
            setSize(file.length())
            setInstallReason(PackageManager.INSTALL_REASON_USER)
            if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        }
        val id = installer.createSession(params)
        installer.openSession(id).use { session ->
            session.openWrite("app", 0, file.length()).use { out ->
                file.inputStream().use { it.copyTo(out) }
                session.fsync(out)
            }
            // Android fills in how it went, so this one can't be immutable. It names the receiver.
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            session.commit(PendingIntent.getBroadcast(context, id, Intent(context, InstallResult::class.java), flags).intentSender)
        }
    }

    /** Android says how it went. After a success this process is usually gone already. */
    fun ended(status: Int) {
        when (status) {
            PackageInstaller.STATUS_SUCCESS -> return
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                // It wants to ask after all. Nobody is asked out of the blue: the person can tap Install now.
                asks = true
                say(Step.READY)
            }
            PackageInstaller.STATUS_FAILURE_ABORTED -> say(Step.READY)
            else -> {
                saved.edit().putString("failed", tag).apply()
                say(Step.FAILED, installProblem(status))
            }
        }
    }

    private fun forget() {
        saved.getString("file", null)?.let { File(it).delete() }
        saved.edit().remove("file").remove("version").remove("tag").remove("size").remove("digest").apply()
    }

    /** The new version is in. Someone who tapped for it gets a way back to the app. */
    fun replaced() {
        val tapped = saved.getBoolean("tapped", false)
        forget()
        saved.edit().remove("tapped").remove("failed").apply()
        step = Step.NONE
        version = null
        if (!tapped || !context.notificationsAllowed()) return
        val notices = context.getSystemService(NotificationManager::class.java)
        notices.createNotificationChannel(NotificationChannel(CHANNEL, "App updates", NotificationManager.IMPORTANCE_DEFAULT))
        notices.notify(NOTE, Notification.Builder(context, CHANNEL).setSmallIcon(R.drawable.note)
            .setContentTitle("Crosstalk ${BuildConfig.VERSION_NAME} is in").setContentText("Tap to go on where you were.")
            .setContentIntent(PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE))
            .setAutoCancel(true).build())
    }
}

private const val CHANNEL = "updates"
private const val NOTE = 4

class InstallResult : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        SelfUpdate.of(context).ended(intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE))
    }
}

/** Comes a while after the app was left, also when Android ended it meanwhile. */
class InstallWhenLeft : JobService() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    override fun onStartJob(params: JobParameters): Boolean {
        scope.launch {
            val done = SelfUpdate.of(this@InstallWhenLeft).installWhenLeft()
            jobFinished(params, !done)
        }
        return true
    }

    override fun onStopJob(params: JobParameters) = true
}
