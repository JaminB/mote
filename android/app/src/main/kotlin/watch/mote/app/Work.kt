package watch.mote.app

import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import watch.mote.core.Background
import watch.mote.core.Call
import watch.mote.core.Doing
import watch.mote.core.Fetching
import watch.mote.core.Page
import watch.mote.core.Pairing
import java.io.IOException
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URL
import java.util.concurrent.Executors

/**
 * Looks at what goes on and keeps [WorkService] there while Mote may work on out of sight; core's [Background] decides. While
 * there is a download it needs the bridge itself, so swiping the screen away does not end it. All on the main thread but the asking.
 */
class Work(private val app: MoteApp) {
  private val main = Handler(Looper.getMainLooper())
  private val asker = Executors.newSingleThreadExecutor { Thread(it, "mote-work").apply { isDaemon = true } }
  private val background = Background()
  private val awake by lazy {
    app.getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "mote:work").apply { setReferenceCounted(false) }
  }
  private var doing = Doing(page = false)
  private var pairing: Pairing? = null
  private var silent = 0
  private var serving = false
  private var seen = false

  /** Says something to the page, while there is one. */
  var page: ((String) -> Unit)? = null
  var stopCopies: () -> Unit = {}

  /** The user started something that goes on out of sight. */
  var onDownload: () -> Unit = {}

  /** Whether a film plays on out of sight may have changed. */
  var onChange: () -> Unit = {}

  val state get() = background.state()

  /** In sight this is what will hold once the screen is away: the WebView may hear of that before [visible] does. */
  fun playsOn() = if (seen) doing.playing else serving && Background.Kind.PLAYBACK in state.kinds

  fun bridge(p: Pairing?) {
    pairing = p
    main.removeCallbacks(tick)
    if (p != null) main.post(tick)
  }

  fun pageThere(there: Boolean) = change(doing.copy(page = there, playing = false, copies = 0))
  fun playing(yes: Boolean) = change(doing.copy(playing = yes))
  fun copies(n: Int) = change(doing.copy(copies = n))

  fun visible(yes: Boolean) {
    seen = yes
    act(background.visible(yes, now()))
    if (yes) bridge(pairing)
  }

  fun timeout() = act(background.timeout())

  /** The user's stop, in the notification: nothing plays, fetches or writes any more. */
  fun stop() {
    page?.invoke(Call.event("now", mapOf("do" to "pause")))
    stopCopies()
    pairing?.let { p -> asker.execute { ask(p, "POST", "downloads/stop") } }
    doing = doing.copy(playing = false, copies = 0, fetching = Fetching.NONE)
    act(background.stop())
  }

  private fun change(to: Doing) {
    val more = to.copies > doing.copies || (to.fetching.files > 0 && doing.fetching.files == 0)
    doing = to
    act(background.look(to, now()))
    if (more) onDownload()
  }

  private val tick = object : Runnable {
    override fun run() {
      val p = pairing ?: return
      asker.execute {
        val got = ask(p, "GET", "downloads")?.let(Fetching::read)
        main.post {
          if (pairing !== p) return@post
          silent = if (got == null) silent + 1 else 0
          // a bridge that restarts is silent for a moment; one that stays silent fetches nothing
          change(doing.copy(fetching = got ?: if (silent > 3) Fetching.NONE else doing.fetching))
          main.removeCallbacks(this)
          if (seen || serving) main.postDelayed(this, if (serving) 15_000 else 5_000)
        }
      }
    }
  }

  private fun ask(p: Pairing, method: String, what: String): String? {
    val c = URL(p.address(what)).openConnection(Proxy.NO_PROXY) as HttpURLConnection
    return try {
      c.requestMethod = method
      c.setRequestProperty("Origin", Page.ORIGIN)
      c.connectTimeout = 5_000
      c.readTimeout = 10_000
      if (method == "POST") { c.doOutput = true; c.setFixedLengthStreamingMode(0) }
      if (c.responseCode == 200) c.inputStream.bufferedReader().use { it.readText() } else null
    } catch (_: IOException) {
      null
    } finally {
      c.disconnect()
    }
  }

  private fun now() = SystemClock.elapsedRealtime()

  private fun act(s: Background.State) {
    val need = s.kinds.isNotEmpty()
    if (need) {
      awake.acquire(60_000) // renewed with each look, so none is left behind
      val starts = !serving
      serving = true
      try {
        if (starts) { app.openBridge(this) { _, _ -> }; app.startForegroundService(Intent(app, WorkService::class.java)) }
        else WorkService.show(s)
      } catch (_: IllegalStateException) { // Android allows none now: Mote then rests out of sight
        end()
      }
    } else if (serving) {
      end()
      s.told?.let { WorkService.tell(app, it) }
    }
    onChange()
  }

  private fun end() {
    serving = false
    if (awake.isHeld) awake.release()
    WorkService.end()
    app.closeBridge(this)
  }

  companion object {
    /** Whether the user was asked for notifications before: once is enough. */
    fun firstAsk(context: Context): Boolean {
      val p = context.getSharedPreferences("app", Context.MODE_PRIVATE)
      if (p.getBoolean("askedNotifications", false)) return false
      p.edit().putBoolean("askedNotifications", true).apply()
      return true
    }
  }
}
