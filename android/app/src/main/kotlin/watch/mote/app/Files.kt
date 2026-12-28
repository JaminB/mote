package watch.mote.app

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.system.Os
import android.webkit.ValueCallback
import watch.mote.core.Call
import watch.mote.core.Copy
import watch.mote.core.HostObject
import watch.mote.core.Pairing
import watch.mote.core.Save
import watch.mote.core.Saves
import java.io.ByteArrayInputStream
import java.io.IOException
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URL
import kotlin.concurrent.thread

/**
 * Files in and out through Android's own dialogs, for one page: what the user picks there is all Mote may touch, so it needs no
 * permission. Everything here runs on the main thread but the copying.
 */
class Files(private val screen: Activity, private val pairing: Pairing, private val writing: (Int) -> Unit, private val say: (String) -> Unit) {
  private var picked: ValueCallback<Array<Uri>>? = null
  private val saves = Saves(::askPlace, ::copy, say)

  /** The user's stop: the page hears of each that it was cancelled. */
  fun stop() = saves.stop()

  fun call(c: Call): String = saves.call(c)

  /** A file field of the page. ask: runs a script in the page. */
  fun choose(then: ValueCallback<Array<Uri>>, ask: (String, (String?) -> Unit) -> Unit) {
    pick(null)
    picked = then
    ask(HostObject.FILE_ASKED) {
      if (picked !== then) return@ask
      if (it != "true") return@ask pick(null) // a frame asked, not the page
      // any type: Android knows none for .torrent and would grey it out; the page looks at what it gets
      start(Intent(Intent.ACTION_OPEN_DOCUMENT), CHOOSE)
    }
  }

  private fun pick(uri: Uri?) {
    val then = picked ?: return
    picked = null
    then.onReceiveValue(if (uri?.scheme == "content") arrayOf(uri) else null)
  }

  private fun askPlace(save: Save) = start(Intent(Intent.ACTION_CREATE_DOCUMENT).putExtra(Intent.EXTRA_TITLE, save.name), PLACE)

  private fun start(intent: Intent, code: Int) {
    try {
      screen.startActivityForResult(intent.addCategory(Intent.CATEGORY_OPENABLE).setType(if (code == PLACE) "application/octet-stream" else "*/*"), code)
    } catch (_: ActivityNotFoundException) {
      screen.window.decorView.post { result(code, null) } // after the page has its answer
    }
  }

  /** What came back from a dialog; uri: null when the user went back. */
  fun result(code: Int, uri: Uri?) {
    if (code == CHOOSE) pick(uri)
    else if (code == PLACE && !saves.chosen(uri?.takeIf { it.scheme == "content" }?.toString()) && uri != null) discard(screen, uri)
  }

  private fun copy(save: Save, where: String) {
    writing(saves.writing)
    val uri = Uri.parse(where)
    val app = screen.applicationContext
    val main = screen.window.decorView
    thread(name = "mote-save") {
      val ours = isEmpty(app, uri) // asked before the first byte: a file that the user chose to replace is not ours to delete
      var emptied = false
      // Opening it for writing empties it: only when the bytes are there (or the bridge has said that they come) and have room.
      val place = { length: Long ->
        if (!hasRoom(app, uri, length)) throw IOException("no room")
        (app.contentResolver.openOutputStream(uri, "wt") ?: throw IOException("no stream")).also { emptied = true }
      }
      val why = try {
        val part = save.part
        if (part != null) fromBridge(save, part, place, main::post)
        else place(save.bytes.size.toLong()).use { Copy.run(ByteArrayInputStream(save.bytes), it, null, { save.cancelled }) {} }
      } catch (_: Exception) { // whatever the other app that owns the place throws
        "write"
      }
      if (why != null && ours) delete(app, uri)
      val lost = why != null && emptied && !ours
      main.post { saves.finished(save, if (lost) "lost" else why); writing(saves.writing) }
    }
  }

  private fun fromBridge(save: Save, part: Save.Part, place: (Long) -> OutputStream, post: (Runnable) -> Boolean): String? {
    val c = URL(pairing.address(part)).openConnection(Proxy.NO_PROXY) as HttpURLConnection
    save.onCancel { thread { c.disconnect() } }
    return try {
      c.instanceFollowRedirects = false
      c.setRequestProperty("Accept-Encoding", "identity")
      c.connectTimeout = 10_000
      c.readTimeout = 600_000 // the bridge fetches what is missing: other people may need their time
      val from = try { c.inputStream.takeIf { c.responseCode == 200 && c.contentLengthLong >= 0 } } catch (_: IOException) { null }
      if (save.cancelled) "cancelled"
      else if (from == null) "read"
      else place(c.contentLengthLong).use { to -> Copy.run(from, to, c.contentLengthLong, { save.cancelled }) { done -> post { saves.progress(save, done) } } }
    } finally {
      c.disconnect()
    }
  }

  /** The page is gone. */
  fun end() {
    pick(null)
    saves.end()
  }

  companion object {
    const val CHOOSE = 1
    const val PLACE = 2

    /** The file that Android's dialog made for a copy nobody waits for any more; one that was there before stays as it is. */
    fun discard(context: Context, uri: Uri) {
      val app = context.applicationContext
      thread(name = "mote-discard") { if (isEmpty(app, uri)) delete(app, uri) } // another app answers: it may take its time
    }

    /** Is there room for so many bytes, once what lies there is gone? Not every place can tell: then it is tried. */
    private fun hasRoom(context: Context, uri: Uri, length: Long) = try {
      context.contentResolver.openFileDescriptor(uri, "r")?.use {
        val disk = Os.fstatvfs(it.fileDescriptor)
        length <= disk.f_bavail * disk.f_frsize + maxOf(0, it.statSize)
      } ?: true
    } catch (_: Exception) { true }

    /** Made by the dialog just now, as far as its place can tell. Unknown is no. */
    private fun isEmpty(context: Context, uri: Uri) = try {
      context.contentResolver.openFileDescriptor(uri, "r")?.use { it.statSize } == 0L
    } catch (_: Exception) { false }

    /** A test looks here what would go. */
    internal var delete = { context: Context, uri: Uri ->
      try { DocumentsContract.deleteDocument(context.contentResolver, uri) } catch (_: Exception) { } // it may refuse
    }
  }
}
