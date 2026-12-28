package watch.mote.app

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.util.Base64
import android.widget.Toast
import watch.mote.core.Call
import watch.mote.core.Inbox
import watch.mote.core.Incoming
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

/** What other apps hand to Mote (core's `Incoming`), kept until the page takes it. arrived: something waits. Main thread, but for the reading. */
class Arrivals(private val screen: Activity, private val arrived: () -> Unit) {
  private val inbox = Inbox { Base64.encodeToString(it, Base64.NO_WRAP) }
  private var newest = 0

  fun call(c: Call): String? = inbox.call(c)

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
      is Incoming.File -> read(Uri.parse(what.address), ++newest)
    }
  }

  // The other app answers here, or never does: not on the main thread, and only a few at once.
  private fun read(from: Uri, mine: Int) {
    if (reading.incrementAndGet() > 3) { reading.decrementAndGet(); return refuse(mine) }
    val app = screen.applicationContext
    val view = screen.window.decorView
    thread(name = "mote-read") {
      val bytes = try {
        app.contentResolver.openInputStream(from)?.use(Incoming::read)
      } catch (_: Exception) { // whatever that app throws
        null
      } finally {
        reading.decrementAndGet()
      }
      val kind = bytes?.let(Incoming::kind)
      view.post {
        if (mine != newest || screen.isDestroyed) return@post // the user has gone on to something else
        if (bytes == null || kind == null) return@post refuse(mine)
        inbox.file(kind, bytes)
        arrived()
      }
    }
  }

  private fun refuse(mine: Int) {
    if (mine == newest) Toast.makeText(screen, R.string.not_for_mote, Toast.LENGTH_LONG).show()
  }

  private companion object {
    val reading = AtomicInteger() // of the process: a screen that is gone may have left one hanging
  }
}
