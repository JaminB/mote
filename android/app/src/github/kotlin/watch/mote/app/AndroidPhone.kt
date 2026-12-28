package watch.mote.app

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageInstaller.SessionParams
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import watch.mote.updater.App
import watch.mote.updater.Phone
import watch.mote.updater.Try
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.security.MessageDigest
import java.util.concurrent.Callable
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask

/** What Android knows of this app and of a file, and Android's own installer. */
internal class AndroidPhone(private val app: MoteApp, private val front: () -> Front? = { null }) : Phone {
  private val packages = app.packageManager
  private val main = Handler(Looper.getMainLooper())

  override val self by lazy { known(packages.getPackageInfo(app.packageName, KEYS)) }
  override fun look(file: File) = packages.getPackageArchiveInfo(file.path, KEYS)?.let(::known)

  @Suppress("DEPRECATION") // what came after is not in Android 8
  private fun known(p: PackageInfo): App {
    val keys = (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) p.signingInfo?.apkContentsSigners else null) ?: p.signatures
    val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) p.longVersionCode else p.versionCode.toLong()
    return App(p.packageName, p.versionName.orEmpty(), code, keys.orEmpty().map { sha256(it.toByteArray()) }.toSet())
  }

  private fun sha256(b: ByteArray) = MessageDigest.getInstance("SHA-256").digest(b).joinToString("") { "%02x".format(it) }

  override fun busy() = app.work.busy
  override fun mayInstall() = packages.canRequestPackageInstalls()

  override fun ask() {
    try {
      app.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + app.packageName)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (_: ActivityNotFoundException) {
      // a device without that screen: the page has said what is missing
    }
  }

  /**
   * Android ends this process hard, and the WebView may hold what the page wrote for up to a minute before it goes to disk. Closing the page
   * makes it write at once (Chromium: LocalStorageImpl, OnNoBindings); it does not say when it has, so it gets [WRITES] more.
   */
  private fun settle(t: Try) {
    onMain {
      trying = t
      front()?.aside(R.string.updating, R.string.back_to_page, t::stop)
    }
    t.pass(WRITES)
  }

  private var trying: Try? = null // main thread's

  /** Mote was opened anew: who did that wants it to stay. */
  fun reopened() { trying?.stop() }

  private fun <T> onMain(work: () -> T): T {
    val task = FutureTask(Callable { work() })
    main.post(task)
    return try { task.get() } catch (e: ExecutionException) { throw e.cause ?: e }
  }

  @SuppressLint("RequestInstallPackagesPolicy") // about Google Play, whose app has none of this
  override fun install(size: Long, fill: (OutputStream) -> Boolean, ended: (String?) -> Unit) {
    fun back() = main.post { front()?.back() }
    val over = { why: String? -> ended(why); back(); Unit }
    val installer = packages.packageInstaller
    InstallAnswer.waits = null // what Android still says about an older one counts no more
    for (old in installer.mySessions) try { installer.abandonSession(old.sessionId) } catch (_: SecurityException) { /* it has just ended */ }
    val asked = SessionParams(SessionParams.MODE_FULL_INSTALL).apply {
      setAppPackageName(app.packageName) // Android refuses any other
      setSize(size)
      setInstallReason(PackageManager.INSTALL_REASON_USER)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) setRequireUserAction(SessionParams.USER_ACTION_NOT_REQUIRED)
    }
    try {
      val id = installer.createSession(asked)
      installer.openSession(id).use { s ->
        val whole = s.openWrite("mote.apk", 0, size).use { to -> fill(to).also { s.fsync(to) } }
        val t = Try()
        if (whole && !busy()) settle(t)
        if (!whole) {
          s.abandon()
          return over("signature")
        }
        val change = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0 // Android writes its answer into it
        val answer = PendingIntent.getBroadcast(app, id, Intent(app, InstallAnswer::class.java), PendingIntent.FLAG_UPDATE_CURRENT or change)
        // where presses come in: none falls between the last look and the install
        val then = onMain {
          t.then(busy()).also {
            if (it == Try.Then.INSTALL) {
              InstallAnswer.waits = id to over
              s.commit(answer.intentSender)
            }
          }
        }
        if (then != Try.Then.INSTALL) {
          s.abandon()
          over(if (then == Try.Then.BUSY) "busy" else null)
        }
      }
    } catch (_: IOException) {
      over("space")
    } catch (e: RuntimeException) { // Android can refuse in many ways
      back()
      throw e
    }
  }

  private companion object {
    const val WRITES = 3000L

    // Android 9 fills in the newer one for a file only when asked for both
    @Suppress("DEPRECATION")
    @SuppressLint("PackageManagerGetSignatures") // the newest system checks them itself; here they are only compared
    val KEYS = PackageManager.GET_SIGNATURES or if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) PackageManager.GET_SIGNING_CERTIFICATES else 0
  }
}

/** Android's answer to an install, for this app alone. When it worked, there is no app left to hear it. */
class InstallAnswer : BroadcastReceiver() {
  @SuppressLint("UnsafeIntentLaunch") // not exported: only Android's installer has the way here
  @Suppress("DEPRECATION")
  override fun onReceive(context: Context, answer: Intent) {
    val (id, ended) = waits ?: return
    if (answer.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1) != id) return
    when (answer.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
      PackageInstaller.STATUS_PENDING_USER_ACTION -> { // Android's own question
        val question = answer.getParcelableExtra<Intent>(Intent.EXTRA_INTENT) ?: return
        try { context.startActivity(question.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: ActivityNotFoundException) { ended("refused") }
      }
      PackageInstaller.STATUS_FAILURE_ABORTED -> ended(null)
      PackageInstaller.STATUS_FAILURE_STORAGE -> ended("space")
      else -> ended("refused")
    }
  }

  companion object {
    @Volatile internal var waits: Pair<Int, (String?) -> Unit>? = null
  }
}
