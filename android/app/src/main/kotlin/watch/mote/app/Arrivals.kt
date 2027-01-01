package watch.mote.app

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.widget.Toast
import watch.mote.core.Call
import watch.mote.core.Inbox
import watch.mote.core.Incoming
import watch.mote.core.Pieces
import java.io.InputStream
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

/** What other apps hand to Mote (core's `Incoming`), kept until the page takes it. arrived: something waits. Main thread, but for the reading. */
class Arrivals(private val screen: Activity, private val arrived: () -> Unit) {
  private val inbox = Inbox { Base64.encodeToString(it, Base64.NO_WRAP) }
  private var newest = 0

  fun call(c: Call): String? = inbox.call(c)

  /** The user does not want it. */
  fun drop() { newest++; inbox.drop() }

  /** The intent the screen was started with, or a later one. Whatever is in it was put there by another app. */
  fun take(intent: Intent?) {
    if (intent == null || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return // the recents bring the old one again
    val what = try {
      Incoming.of(intent.action, intent.dataString, intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString())
    } catch (_: RuntimeException) { // extras of a class that is not here
      Incoming.Refused
    }
    when (what) {
      Incoming.Nothing -> return
      Incoming.Refused -> refuse(++newest)
      is Incoming.Text -> { newest++; inbox.text(what.text); arrived() }
      is Incoming.Code -> { newest++; inbox.code(what.address); arrived() }
      is Incoming.File -> read(Uri.parse(what.address), ++newest)
    }
  }

  // The other app answers here, or never does: not on the main thread, one at a time, and after half a minute it has lost its turn. Its
  // thread may hang on in that app, so there are never more than three.
  private fun read(from: Uri, mine: Int) {
    if (!turn.compareAndSet(null, this)) return refuse(mine)
    if (threads.incrementAndGet() > 3) { threads.decrementAndGet(); turn.set(null); return refuse(mine) }
    val app = screen.applicationContext
    val stream = AtomicReference<InputStream?>()
    val over = AtomicBoolean()
    fun done(bytes: Pieces?) {
      if (!over.compareAndSet(false, true)) return
      turn.set(null)
      val kind = bytes?.let(Incoming::kind)
      main.post {
        if (mine != newest || screen.isDestroyed) return@post // the user has gone on to something else
        if (bytes == null || kind == null) return@post refuse(mine)
        inbox.file(kind, bytes)
        arrived()
      }
    }
    main.postDelayed({
      if (!over.get()) {
        done(null)
        thread(name = "mote-close") { try { stream.get()?.close() } catch (_: Exception) {} } // that too may wait for the other app
      }
    }, TURN)
    thread(name = "mote-read") {
      val bytes = try {
        app.contentResolver.openInputStream(from)?.use { stream.set(it); if (over.get()) null else Incoming.read(it) }
      } catch (_: Exception) { // whatever that app throws
        null
      } catch (_: OutOfMemoryError) {
        null
      } finally {
        threads.decrementAndGet()
      }
      done(bytes)
    }
  }

  private fun refuse(mine: Int) {
    if (mine == newest) Toast.makeText(screen, R.string.not_for_mote, Toast.LENGTH_LONG).show()
  }

  private companion object {
    const val TURN = 30_000L
    // of the process: a screen that is gone may have left one hanging
    val turn = AtomicReference<Any?>()
    val threads = AtomicInteger()
    val main = Handler(Looper.getMainLooper())
  }
}
