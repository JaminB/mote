package watch.mote.updater

import watch.mote.core.Call
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.OutputStream

/** What Android knows about an app, installed or a file. keys: the SHA-256 of each certificate it is signed with. */
data class App(val name: String, val version: String, val code: Long, val keys: Set<String>)

/** What the updater needs of the phone. */
interface Phone {
  val self: App

  /** What the file says it is; null when it is no app. */
  fun look(file: File): App?

  /** Mote plays, fetches or writes something. */
  fun busy(): Boolean

  /** Whether the user lets Mote install apps; [ask] shows Android's screen for it. */
  fun mayInstall(): Boolean
  fun ask()

  /**
   * Hands the file to Android. fill: writes it, and false when it is no longer what was checked: then, or when [busy] at the very end, nothing
   * is installed. ended: what came of it, in one of the page's words, or null when the user said no. When it works nobody hears of it: Android ends this process.
   */
  fun install(size: Long, fill: (OutputStream) -> Boolean, ended: (String?) -> Unit)
}

/** What is remembered from one start to the next. */
interface Memory {
  operator fun get(key: String): String?
  operator fun set(key: String, value: String)
}

/**
 * Looks for a new version of the app, fetches and checks it, and hands it to Android: the last two only when the user presses. host-interface
 * names the calls and the state. It does one thing at a time, in the order asked: [run] does that, away from the main thread.
 */
class Updater(
  private val source: Source,
  private val check: (text: ByteArray, signature: ByteArray) -> Boolean,
  private val phone: Phone,
  private val memory: Memory,
  private val folder: File, // Mote's own, not in any backup
  private val run: (() -> Unit) -> Unit,
  private val clock: () -> Long = System::currentTimeMillis,
  private val say: (Map<String, Any?>) -> Unit,
) {
  private val web = Web(source.allows)
  private val file = File(folder, "update.apk")

  // all of these under the lock
  private var phase = "idle"
  private var error: String? = null
  private var percent: Int? = null
  private var known: Note? = null // the newest that was ever signed and heard of
  private var fetched = false // file is what known names, checked
  private var remembered = false
  private var busy = false // something of these is asked for or under way
  private var quiet = false // it is the daily look, which nobody asked for: a press waits for it
  private var next: ((looked: Boolean, word: String?) -> Unit)? = null // that press; it hears whether there was a look, and what went wrong

  /** The page's calls; null for any other. */
  fun call(c: Call): String? {
    when (c.what) {
      "update.state" -> {}
      "update.check" -> check()
      "update.install" -> press(c.args["busy"] == true)
      "update.auto" -> memory["auto"] = if (c.args["on"] as? Boolean ?: return c.refused("refused")) "yes" else "no"
      else -> return null
    }
    return c.ok(state())
  }

  /** Mote came into sight: the daily look, if it is time. What goes wrong is told only to a press that came meanwhile; without one, tomorrow again. */
  fun opened() {
    synchronized(this) {
      if (busy) return
      busy = true
      quiet = true
    }
    run {
      var looked = false
      var word: String? = null
      try {
        remember()
        looked = auto() && due()
        if (looked) look()
      } catch (t: Trouble) {
        word = t.word
      } catch (_: Exception) {
        word = "refused"
      }
      val then = synchronized(this) {
        if (word != null || next != null) rest(null)
        busy = false
        quiet = false
        next.also { next = null }
      }
      then?.invoke(looked, word)
      say(state())
    }
  }

  /** During the daily look: [then] comes after it, and until then the page shows that something goes on. */
  @Synchronized private fun later(then: (looked: Boolean, word: String?) -> Unit): Boolean {
    if (quiet && next == null) {
      next = then
      set("checking")
    }
    return quiet
  }

  private fun check() {
    val meanwhile = later { looked, word -> // that look was as good as this one
      if (!looked) check() else if (word != null) rest(word) else synchronized(this) { if (newer() == null) set("latest") }
    }
    if (!meanwhile) begin("checking", { true }, ::look)
  }

  @Synchronized fun state(): Map<String, Any?> {
    val newer = newer()
    return mapOf(
      "phase" to phase, "version" to newer?.version, "done" to percent?.let { it / 100.0 }, "error" to error,
      "auto" to auto(), "at" to memory["answered"]?.toLongOrNull(), "named" to known?.version, "dated" to known?.date, "size" to newer?.size,
    )
  }

  private fun auto() = memory["auto"] != "no"

  // a clock that was set back does not stop it for years
  private fun due() = (clock() - (memory["looked"]?.toLongOrNull() ?: Long.MIN_VALUE / 2)).let { it < 0 || it >= DAY }

  @Synchronized private fun newer() = known?.takeIf { it.code > phone.self.code }

  /** One thing at a time: a press while another is under way does nothing. */
  private fun begin(to: String, may: () -> Boolean, work: () -> Unit) {
    synchronized(this) {
      if (busy || !may()) return
      busy = true
      set(to)
    }
    say(state())
    run {
      try {
        remember()
        work()
      } catch (t: Trouble) {
        rest(t.word)
      } catch (_: Exception) { // Android can refuse in many ways
        rest("refused")
      } finally {
        synchronized(this) { busy = false }
        say(state())
      }
    }
  }

  @Synchronized private fun set(to: String, why: String? = null) { phase = to; error = why; percent = null }

  /** What holds when nothing is under way. */
  @Synchronized private fun rest(why: String?) =
    if (why != null) set("failed", why) else set(if (newer() == null) "idle" else if (fetched) "ready" else "found")

  /** What the last run left: the note, checked again, and a file that was fetched for it. */
  private fun remember() {
    if (synchronized(this) { remembered.also { remembered = true } }) return
    val n = memory["note"]?.let { Note.read(it.toByteArray(Charsets.ISO_8859_1), check) }
    synchronized(this) { known = n }
    if (newer() == null || !file.isFile || !proven(n!!)) file.delete() else synchronized(this) { fetched = true }
    File(folder, PART).delete()
    synchronized(this) { if (phase == "idle") rest(null) }
  }

  private fun look() {
    memory["looked"] = clock().toString()
    val bytes = ByteArrayOutputStream()
    web.get(source.note, Note.MOST.toLong(), 60, bytes)
    val n = Note.read(bytes.toByteArray(), check) ?: throw Trouble("signature")
    synchronized(this) {
      val before = known
      // an old note stays signed for ever: it takes nothing back, and does not count as an answer. Nor does one from before this very version.
      if (n.code < maxOf(before?.code?.toLong() ?: 0, phone.self.code)) throw Trouble("old")
      memory["note"] = bytes.toString("ISO-8859-1")
      memory["answered"] = clock().toString()
      known = n
      if (before == null || before.code != n.code || before.sha256 != n.sha256) { fetched = false; file.delete() }
      if (newer() == null) set("latest") else rest(null)
    }
  }

  private fun press(pageBusy: Boolean) {
    val n = newer()
    if (later { _, _ -> if (newer()?.code == n?.code) press(pageBusy) }) return // not if that look has found another one than the button named
    val ready = synchronized(this) { phase == "ready" }
    if (!ready) return begin("downloading", { phase == "found" }, ::fetch)
    val why = if (pageBusy || phone.busy()) "busy" else if (!phone.mayInstall()) "permission" else null
    if (why != null) {
      synchronized(this) { if (!busy && phase == "ready") set("ready", why) }
      if (why == "permission") phone.ask()
      return
    }
    begin("ready", { phase == "ready" }) { install() }
  }

  private fun fetch() {
    val n = newer() ?: throw Trouble("old")
    folder.mkdirs()
    if (folder.usableSpace < n.size * 3) throw Trouble("space") // here, Android's copy, and what it takes out of it
    val part = File(folder, PART)
    try {
      Summing(part.outputStream()).use { to ->
        web.get(source.apk(n), n.size, 3600, to) { got ->
          val p = (got * 100 / n.size).toInt()
          if (synchronized(this) { (percent != p).also { percent = p } }) say(state())
        }
        if (!to.matches(n)) throw Trouble("signature")
      }
      if (!part.renameTo(file)) throw Trouble("space")
    } catch (_: IOException) {
      throw Trouble("space")
    } finally {
      part.delete()
    }
    if (!proven(n)) { file.delete(); throw Trouble("signature") }
    synchronized(this) { fetched = true }
    rest(null)
  }

  /** The file is what the note is about, and this very app in a newer version. Android asks the last two again itself. */
  private fun proven(n: Note): Boolean {
    if (!copy(n, Nowhere)) return false
    val self = phone.self
    val a = phone.look(file) ?: return false
    return a.name == self.name && a.keys.isNotEmpty() && a.keys == self.keys && a.version == n.version && a.code == n.code.toLong() && a.code > self.code
  }

  private fun copy(n: Note, to: OutputStream): Boolean {
    val sum = Summing(to)
    file.inputStream().use { it.copyTo(sum) }
    return sum.matches(n)
  }

  private fun install() {
    val n = newer() ?: throw Trouble("old")
    if (!proven(n)) {
      file.delete()
      synchronized(this) { fetched = false }
      throw Trouble("signature")
    }
    phone.install(n.size, { copy(n, it) }) { why ->
      synchronized(this) { if (phase == "ready") set("ready", why) }
      say(state())
    }
  }

  private companion object {
    const val DAY = 24 * 60 * 60 * 1000L
    const val PART = "update.part"
  }
}
