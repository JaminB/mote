package watch.mote.core

import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.Base64

/** One copy the user asked for. [part]: a torrent's file, brought by the bridge; else [bytes], which the page made. */
class Save(val id: Long, val name: String, val part: Part?, val bytes: ByteArray) {
  data class Part(val hash: String, val index: Int)

  @Volatile var cancelled = false
    private set
  private var stop: () -> Unit = {}

  fun cancel() {
    val f = synchronized(this) { cancelled = true; stop }
    f()
  }

  /** How to end a read that waits; at once when it is cancelled already. */
  fun onCancel(f: () -> Unit) {
    val late = synchronized(this) { stop = f; cancelled }
    if (late) f()
  }
}

/**
 * "Save a copy": the page names a file, the user picks the place in Android's own dialog, the app writes it there. The page
 * never says where to write and never names an address: the app makes that itself. One thread (the main one) calls all of it.
 * choose: ask the user for a place. copy: write it there, then call [finished]. say: an event for the page.
 */
class Saves(private val choose: (Save) -> Unit, private val copy: (Save, String) -> Unit, private val say: (String) -> Unit) {
  private var last = 0L
  private var asked: Save? = null
  private var coming: Coming? = null
  private val running = LinkedHashMap<Long, Save>()
  private val places = HashMap<Long, String>() // of the running ones

  private class Coming(val id: Long, val name: String, val bytes: ByteArray) { var at = 0 }

  /** -> the answer for the page. */
  fun call(c: Call): String = when (c.what) {
    "save.file" -> file(c)
    "save.begin" -> begin(c)
    "save.put" -> put(c)
    "save.cancel" -> {
      val id = c.args["id"]
      if (coming?.id == id) coming = null
      running[id]?.cancel()
      c.ok(null)
    }
    else -> c.refused("unknown")
  }

  /** Copies that are being written. */
  val writing get() = running.size

  private fun busy() = asked != null || running.size >= MOST

  private fun file(c: Call): String {
    val hash = (c.args["hash"] as? String)?.takeIf(HASH::matches)
    val index = (c.args["index"] as? Long)?.takeIf { it in 0..MAX_INDEX }
    val name = c.args["name"] as? String
    if (hash == null || index == null || name == null) return c.refused("refused")
    if (busy()) return c.refused("busy")
    val s = Save(++last, fileName(name), Save.Part(hash, index.toInt()), ByteArray(0))
    ask(s)
    return c.ok(s.id)
  }

  /** Bytes of the page's own (a backup of the library) come in pieces: a message has a size limit. */
  private fun begin(c: Call): String {
    val name = c.args["name"] as? String
    val size = (c.args["size"] as? Long)?.takeIf { it in 1..MAX_BYTES }
    if (name == null || size == null) return c.refused("refused")
    if (busy()) return c.refused("busy")
    coming = Coming(++last, fileName(name), ByteArray(size.toInt())) // one that never came whole is forgotten
    return c.ok(last)
  }

  private fun put(c: Call): String {
    val to = coming?.takeIf { it.id == c.args["id"] } ?: return c.refused("refused")
    val piece = try { Base64.getDecoder().decode(c.args["data"] as? String ?: "") } catch (_: IllegalArgumentException) { ByteArray(0) }
    if (piece.isEmpty() || piece.size > to.bytes.size - to.at || busy()) {
      coming = null
      return c.refused("refused")
    }
    piece.copyInto(to.bytes, to.at)
    to.at += piece.size
    if (to.at == to.bytes.size) {
      coming = null
      ask(Save(to.id, to.name, null, to.bytes))
    }
    return c.ok(null)
  }

  private fun ask(s: Save) {
    asked = s
    choose(s)
  }

  /** The user picked a place, or none (null). -> false when nobody had asked: what is there now belongs to nothing. */
  fun chosen(where: String?): Boolean {
    val s = asked ?: return false
    asked = null
    if (where == null) { tell(s, "cancelled"); return true }
    if (where in places.values) { tell(s, "failed", error = "busy"); return true } // two at once would mix there
    running[s.id] = s
    places[s.id] = where
    tell(s, "saving")
    copy(s, where)
    return true
  }

  fun progress(s: Save, done: Long) {
    if (s.id in running && !s.cancelled) tell(s, "saving", done)
  }

  /** error: a word of [Copy.run], "lost" when what lay in that place before is gone and nothing whole is there, or null when all of it is written. */
  fun finished(s: Save, error: String?) {
    places -= s.id
    if (running.remove(s.id) == null) return
    when (error) {
      null -> tell(s, "saved")
      "cancelled" -> tell(s, "cancelled")
      else -> tell(s, "failed", error = error)
    }
  }

  /** The user stops them all; each then ends as cancelled. */
  fun stop() = running.values.toList().forEach(Save::cancel)

  /** The page is gone, and its bridge may be: nothing goes on, and nobody is told. */
  fun end() {
    asked = null
    coming = null
    val all = running.values.toList()
    running.clear()
    places.clear()
    all.forEach(Save::cancel)
  }

  private fun tell(s: Save, phase: String, done: Long? = null, error: String? = null) =
    say(Call.event("save", mapOf("id" to s.id, "phase" to phase, "done" to done, "error" to error)))

  companion object {
    const val MOST = 3
    const val MAX_BYTES = 64L * 1024 * 1024 // the largest library file the page reads again (js/libfile.js LIMITS.file)
    private const val MAX_INDEX = 1_000_000L
    private const val MAX_NAME = 120
    private const val MAX_NAME_BYTES = 240 // Android's file systems take 255, and the place may add " (1)"
    private val HASH = Regex("[0-9a-f]{40}")

    /** A torrent's own name for a file, as a name to propose: no folder, nothing invisible, not hidden, not endless. */
    fun fileName(name: String): String {
      val plain = buildString {
        for (c in name) {
          when {
            c in "/\\:*?\"<>|" -> append('_')
            c.isWhitespace() -> append(' ')
            c.isISOControl() || c.category == CharCategory.FORMAT -> {} // some turn the text round: "exe.mp4"
            else -> append(c)
          }
        }
      }.trim { it == ' ' || it == '.' }
      fun fits(s: String) = s.length <= MAX_NAME && s.toByteArray().size <= MAX_NAME_BYTES
      if (fits(plain)) return plain.ifEmpty { "file" }
      val end = plain.substringAfterLast('.', "").takeIf { it.length in 1..8 }?.let { ".$it" }.orEmpty()
      var head = plain.take(MAX_NAME - end.length)
      while (head.last().isHighSurrogate() || !fits(head + end)) head = head.dropLast(1)
      return head + end
    }
  }
}

/** Writes a stream away. Blocks: never on the main thread. */
object Copy {
  /**
   * total: how much must come, or null when nobody said. progress: at most each [every] ms.
   * -> null when all is written, else "read" (it did not come, or not whole), "write" (the place takes no more) or "cancelled".
   * What was written by then is for the caller to take away.
   */
  fun run(from: InputStream, to: OutputStream, total: Long?, cancelled: () -> Boolean, every: Long = 500, now: () -> Long = System::currentTimeMillis, progress: (Long) -> Unit): String? {
    val buffer = ByteArray(256 * 1024)
    var done = 0L
    var told = now()
    while (true) {
      val n = try { from.read(buffer) } catch (_: IOException) { return if (cancelled()) "cancelled" else "read" }
      if (cancelled()) return "cancelled"
      if (n < 0) break
      try { to.write(buffer, 0, n) } catch (_: IOException) { return "write" }
      done += n
      if (now() - told >= every) { told = now(); progress(done) }
    }
    if (total != null && done != total) return "read"
    return try { to.flush(); null } catch (_: IOException) { "write" }
  }
}
