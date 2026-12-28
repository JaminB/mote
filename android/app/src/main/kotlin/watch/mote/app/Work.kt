package watch.mote.app

import android.content.Context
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
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URL
import java.util.concurrent.Executors

/**
 * Looks at what goes on and keeps [WorkService] there while Mote plays, or works on out of sight; core's [Background] decides. While
 * it is there it needs the bridge itself, so swiping the screen away does not end a download. All on the main thread but the asking.
 *
 * The end has one order: the bridge is told to stop fetching, it closes (and saves), and only then the service and the wake
 * lock go. Without them Android may end the process in the middle of it.
 */
class Work(private val app: MoteApp) {
  /** The page and its screen, while there are any. */
  interface Screen {
    /** Says something to the page. */
    fun say(event: String)
    fun stopCopies()

    /** Whether a film plays on out of sight may have changed. */
    fun changed()

    /** The user started something that goes on out of sight. */
    fun started()

    /** The bridge does not do as it is told: the page and this screen's part of the bridge go. */
    fun giveUp()
  }

  private val main = Handler(Looper.getMainLooper())
  private val asker = Executors.newSingleThreadExecutor { Thread(it, "mote-work").apply { isDaemon = true } }
  private val background = Background()
  private val awake by lazy {
    app.getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "mote:work").apply { setReferenceCounted(false) }
  }
  private var screen: Screen? = null
  @Volatile private var doing = Doing(page = false)
  private var pairing: Pairing? = null
  private var silent = 0
  private var seen = false
  private var renew = false // the first word to the service since Mote is in sight again
  private var leftAt = 0L
  private var said = false // why it ended, once each time out of sight
  private var ending = 0 // counts up; an end that was overtaken does nothing

  /** The service was asked for and its end is not over yet. */
  var serving = false
    private set
  private var closing = false
  private var front: Any? = null // the screen that was in sight last

  /** The downloads that ended while a film plays on. */
  private enum class Others { GO_ON, TO_STOP, STOPPING, STOPPED }
  private var others = Others.GO_ON

  /** A test moves it. */
  internal var clock: () -> Long = SystemClock::elapsedRealtime

  val state get() = background.state()

  /** Something plays, is fetched or written: as of the last look, a few seconds ago at most while Mote is in sight. From any thread. */
  val busy get() = doing.run { playing || copies > 0 || fetching.files > 0 }

  /** Before the screen is gone this is what will hold afterwards: the WebView hears of that by itself. */
  fun playsOn() = if (seen) doing.playing else serving && !closing && Background.Kind.PLAYBACK in state.kinds

  fun attach(s: Screen, p: Pairing) {
    screen = s
    pairing = p
    change(Doing(fetching = doing.fetching))
    ask()
  }

  /** Only by the screen that came last: one that closes late takes nothing from it. */
  fun detach(s: Screen) {
    if (screen !== s) return
    screen = null
    change(doing.copy(page = false, playing = false, held = false, copies = 0))
    forget()
  }

  /** The page was replaced by another document of Mote's: what it played is gone, and it cannot say so. */
  fun pageReplaced(s: Screen) {
    if (screen !== s) return
    change(doing.copy(page = false, playing = false, held = false))
    change(doing.copy(page = true))
  }

  /** held: it is paused, and [press] can play it on. */
  fun playing(yes: Boolean, at: Long, held: Boolean = false) = change(doing.copy(playing = yes, at = at, held = held && !yes))
  fun copies(n: Int) = change(doing.copy(copies = n))

  /** In sight, or on the way out: called with false when the user begins to leave (Android still allows a service then) and again when the
   *  screen is gone. A screen that goes late does not speak for the one that came after it. */
  fun visible(who: Any, yes: Boolean) {
    if (yes) front = who else if (front !== who) return
    if (yes) { said = false; others = Others.GO_ON; if (!seen) renew = true } else if (seen) leftAt = now()
    if (yes != seen) say(if (yes) "seen" else "leave") // it answers with what plays now, and keeps a book's place
    seen = yes
    act(background.visible(yes, now()))
    ask()
  }

  /** That screen is gone for good. */
  fun gone(who: Any) { if (front === who) front = null }

  /** Android allows no more: the service goes at once, whatever else is still to end. */
  fun timeout() = act(background.timeout())
  fun refused() = act(background.refused())

  /** The user's pause or play, in the notification: the page does it, and says so. */
  fun press(play: Boolean) {
    if (play) background.pressed(now()) // nothing is shown yet: the answer comes at once, and Android can lose the second of two notifications
    say(if (play) "play" else "pause")
  }

  private fun say(what: String) { screen?.say(Call.event("now", mapOf("do" to what))) }

  /** The user's stop, in the notification: nothing plays, fetches or writes any more. With Mote in sight the notification speaks only of what plays. */
  fun stop() {
    say("stop")
    doing = doing.copy(playing = false, held = false)
    if (!seen) {
      screen?.stopCopies()
      stopFetching()
      doing = doing.copy(copies = 0, fetching = Fetching.NONE)
    }
    act(background.stop(now()))
  }

  private fun change(to: Doing) {
    val more = to.copies > doing.copies || (to.fetching.files > 0 && doing.fetching.files == 0) || (to.playing && !doing.playing)
    doing = to
    act(background.look(to, now()))
    if (more && seen) screen?.started()
  }

  /** Looks now, and again while that is of use. */
  private fun ask() {
    main.removeCallbacks(tick)
    if (pairing != null) main.post(tick)
  }

  private val tick = object : Runnable {
    override fun run() {
      val p = pairing ?: return
      val there = app.bridgeAlive()
      asker.execute {
        val got = if (there) request(p, "GET", "downloads")?.let(Fetching::read) else null
        main.post {
          if (pairing !== p) return@post
          silent = if (got == null) silent + 1 else 0
          // a bridge that restarts is silent for a moment; one that stays silent fetches nothing
          change(doing.copy(fetching = got ?: if (silent > 3) Fetching.NONE else doing.fetching))
          main.removeCallbacks(this)
          val next = when {
            serving -> 15_000L
            seen -> 5_000L
            now() - leftAt < Background.ARRIVES -> 2_000L // pressed just before leaving
            else -> return@post
          }
          main.postDelayed(this, next)
        }
      }
    }
  }

  /** Everything but what is watched: a plain stop would hold the film that plays on as well. Not done: tried again at the next look. */
  private fun stopOthers() {
    val p = pairing ?: return
    asker.execute {
      val done = request(p, "POST", "downloads/stop", """{"except":"watched"}""") != null
      main.post { if (pairing === p && others == Others.STOPPING) others = if (done) Others.STOPPED else Others.TO_STOP }
    }
  }

  private fun stopFetching() {
    others = Others.GO_ON
    val p = pairing ?: return
    asker.execute {
      val done = request(p, "POST", "downloads/stop") != null || request(p, "POST", "downloads/stop") != null
      if (!done) main.post { if (pairing === p) screen?.giveUp() } // its own part of the bridge goes with the end below
    }
  }

  private fun request(p: Pairing, method: String, what: String, body: String = ""): String? {
    main.post { if (closing) awake.acquire(ASKS + CLOSES) } // however many still wait
    val c = URL(p.address(what)).openConnection(Proxy.NO_PROXY) as HttpURLConnection
    return try {
      c.requestMethod = method
      c.instanceFollowRedirects = false // nothing but this address may see the token
      c.setRequestProperty("Origin", Page.ORIGIN)
      c.connectTimeout = 5_000
      c.readTimeout = 10_000
      if (method == "POST") {
        val bytes = body.toByteArray()
        c.doOutput = true
        c.setFixedLengthStreamingMode(bytes.size)
        if (bytes.isNotEmpty()) c.setRequestProperty("Content-Type", "application/json")
        c.outputStream.use { it.write(bytes) }
      }
      if (c.responseCode == 200) c.inputStream.use(::text) else null
    } catch (_: IOException) {
      null
    } finally {
      c.disconnect()
    }
  }

  private fun text(from: InputStream): String? {
    val all = ByteArrayOutputStream()
    val buffer = ByteArray(16 * 1024)
    while (true) {
      val n = from.read(buffer)
      if (n < 0) return all.toString("UTF-8")
      if (all.size() + n > MOST) return null
      all.write(buffer, 0, n)
    }
  }

  private fun now() = clock()

  private fun act(s: Background.State) {
    val why = s.told
    if (why != null && !said && !seen) {
      said = true
      // or the word would not be true while the screen still has the bridge
      if (Background.Kind.PLAYBACK in s.kinds) others = Others.TO_STOP else if (why != Background.Told.REFUSED) stopFetching()
      WorkService.tell(app, why)
    }
    if (others != Others.GO_ON) {
      // the film is over as well: what was spared for it, a file to keep that was watched, does not go on without a service
      if (Background.Kind.PLAYBACK !in s.kinds) stopFetching()
      else if (others == Others.TO_STOP) { others = Others.STOPPING; stopOthers() }
    }
    if (s.kinds.isNotEmpty()) {
      val paused = s.doing.held && Background.Kind.DOWNLOAD !in s.kinds
      if (!seen && !paused) awake.acquire(60_000) // renewed with each look, so none is left behind
      try {
        if (!serving || closing) app.openBridge(this) { _, _ -> }
        serving = true
        closing = false
        // Android may have ended it while the bridge was still closing. And one that began too late may do all again once it is asked for in sight.
        if (WorkService.there && !renew) WorkService.show(s) else WorkService.start(app)
        renew = false
      } catch (_: IllegalStateException) { // Android allows none now
        return refused()
      }
    } else if (serving && !closing) end()
    screen?.changed()
  }

  private fun end() {
    closing = true
    val mine = ++ending
    awake.acquire(ASKS + CLOSES)
    if (!seen) {
      WorkService.show(state)
      // once more: right after another one Android can lose it
      main.postDelayed({ if (closing && ending == mine && !seen) WorkService.show(state) }, 1000)
    }
    // after what is still being asked: "stop fetching" has its answer before its bridge goes
    asker.execute {
      main.post {
        if (closing && ending == mine) awake.acquire(CLOSES)
        if (closing && ending == mine) app.closeBridge(this) {
          if (closing && ending == mine) {
            closing = false
            serving = false
            if (awake.isHeld) awake.release()
            WorkService.end()
            forget()
          }
        }
      }
    }
  }

  /** Nobody is left who needs the bridge: its token is not kept. */
  private fun forget() {
    if (screen != null || serving) return
    pairing = null
    main.removeCallbacks(tick)
  }

  companion object {
    private const val MOST = 4 * 1024 * 1024
    private const val ASKS = 60_000L // what may still be asked before that, each with its own limit
    private const val CLOSES = 110_000L // the library ends a stop after 100 s

    /** Whether the user was asked for notifications before: once is enough. */
    fun firstAsk(context: Context): Boolean {
      val p = context.getSharedPreferences("app", Context.MODE_PRIVATE)
      if (p.getBoolean("askedNotifications", false)) return false
      p.edit().putBoolean("askedNotifications", true).apply()
      return true
    }
  }
}
