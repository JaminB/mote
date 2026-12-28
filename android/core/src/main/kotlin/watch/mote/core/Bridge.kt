package watch.mote.core

/**
 * The native library's functions (host-interface: "Functions"). Blocking; none may run on the main thread but [status].
 * Null: the library broke, or there was no memory for an answer.
 */
interface BridgeLib {
  fun start(config: String): String?
  fun stop(): String?
  fun status(): String?
  fun waitForChange(seq: Long): String?
}

/** Where the bridge answers. In memory only; toString says nothing, so that no log line and no error can. */
class Pairing(val port: Int, val token: String) {
  init {
    require(port in 1024..65535) { "bad port" }
    require(TOKEN.matches(token)) { "bad token" }
  }

  override fun toString() = "Pairing(hidden)"

  /** The bridge's address of a torrent's file. Only for a request the app makes itself, never for a log, an intent or the page. */
  fun address(part: Save.Part) = address("t/${part.hash}/${part.index}")
  fun address(path: String) = "http://127.0.0.1:$port/$token/$path"

  private companion object {
    val TOKEN = Regex("[0-9a-f]{32}")
  }
}

/** What the bridge is started with (host-interface: "Configuration"). */
data class BridgeConfig(val data: String, val cache: String, val keep: String, val name: String?) {
  fun json(): String {
    val fields = linkedMapOf<String, Any>("v" to 1, "origin" to Page.ORIGIN, "site" to Page.SITE, "data" to data, "cache" to cache, "keep" to keep)
    cleanName(name)?.let { fields["name"] = it }
    return Json.write(fields)
  }

  companion object {
    const val MAX_NAME = 32

    /** The device's name as its owner typed it: one line, not too long, or none. */
    fun cleanName(name: String?): String? {
      val line = name.orEmpty().map { if (it.isISOControl() || it.isWhitespace()) ' ' else it }.joinToString("")
        .replace(Regex(" {2,}"), " ").trim()
      val cut = if (line.length <= MAX_NAME) line else line.take(if (line[MAX_NAME - 1].isHighSurrogate()) MAX_NAME - 1 else MAX_NAME)
      return cut.trim().ifEmpty { null }
    }
  }
}

sealed interface Started {
  class Running(val pairing: Pairing) : Started

  /** code: one of the library's, or "library" (there is none for this device), or "answer" (not understood). */
  data class Failed(val code: String, val message: String) : Started

  /** Which words the user gets; each has "try again" and nothing repeats itself. */
  enum class Why { NO_LIBRARY, STILL_BUSY, SLOW, STORAGE, OTHER }

  companion object {
    fun why(code: String): Why = when (code) {
      "library" -> Why.NO_LIBRARY
      "busy", "running", "stopped", "hung" -> Why.STILL_BUSY // the last run, or another process, still holds the files
      "timeout" -> Why.SLOW // it goes on starting; the next start waits for it
      "storage" -> Why.STORAGE // saving at the end did not come back
      else -> Why.OTHER
    }

    fun failure(error: Any?): Failed? {
      val e = error as? Map<*, *> ?: return null
      return Failed(e["code"] as? String ?: return null, (e["message"] as? String).orEmpty().take(200))
    }

    /** Why a stop did not stop it, or null when it did. */
    fun stopped(answer: String?): Failed? {
      if (answer?.let(Json::readObject)?.get("ok") == true) return null
      return read(answer) as? Failed ?: Failed("answer", "")
    }

    fun read(answer: String?): Started {
      if (answer == null) return Failed("panic", "")
      val a = Json.readObject(answer) ?: return Failed("answer", "")
      if (a["v"] != 1L) return Failed("answer", "")
      if (a["ok"] == false) return failure(a["error"]) ?: Failed("answer", "")
      val port = a["port"] as? Long
      val token = a["token"] as? String
      if (a["ok"] != true || port == null || token == null || port !in 1024L..65535L) return Failed("answer", "")
      return try { Running(Pairing(port.toInt(), token)) } catch (_: IllegalArgumentException) { Failed("answer", "") }
    }
  }
}

/**
 * The one bridge of this process and who needs it. It starts for the first and stops after the last, so a screen that
 * closes late does not take the bridge from the one that opened meanwhile. [open] and [close] block: never on the main thread.
 */
class BridgeKeeper(private val library: () -> BridgeLib, private val config: () -> BridgeConfig /* may throw NoPlace */) {
  @Volatile private var lib: BridgeLib? = null // alive() reads it without waiting for a start or a stop
  private var held: Pairing? = null
  private var slow: String? = null // the configuration of a start that still goes on: only the very same one waits for it
  private val users = HashSet<Any>()

  @Synchronized
  fun open(user: Any): Started {
    users += user
    held?.let { if (alive()) return Started.Running(it) }
    held = null
    val answer = try {
      val l = lib ?: library().also { lib = it }
      val with = slow ?: config().json()
      slow = null
      val first = Started.read(l.start(with))
      // one that nobody here started: its token is lost, so it is of no use
      // (once, never in a loop: a stop that fails is told in words)
      (if (first is Started.Failed && first.code == "running") Started.stopped(l.stop()) ?: Started.read(l.start(with)) else first).also {
        if (it is Started.Failed && it.code == "timeout") slow = with
      }
    } catch (_: LinkageError) { // no library in the APK for this processor, or one that does not fit
      Started.Failed("library", "")
    } catch (e: NoPlace) {
      e.why
    }
    if (answer is Started.Running) held = answer.pairing
    return answer
  }

  /** -> why the bridge did not stop, or null: it did, or another still needs it. */
  @Synchronized
  fun close(user: Any): Started.Failed? {
    if (!users.remove(user) || users.isNotEmpty()) return null
    held = null
    slow = null
    return lib?.let { Started.stopped(it.stop()) }
  }

  /**
   * After a failure: the bridge does not come to its end, so every further start fails too, and only the end of the process
   * helps. Gives it [LOOKS] looks with a [pause] between them: not on the main thread, and with the page gone.
   */
  fun hangs(why: Started.Failed, pause: () -> Unit = { Thread.sleep(500) }): Boolean {
    if (why.code !in setOf("storage", "hung")) return false
    repeat(LOOKS) {
      if (!lingers()) return false
      pause()
    }
    return true
  }

  /** A part of the last run is still there: its own thread (stopping), or one it left behind when it failed, which only a stop tells. */
  private fun lingers(): Boolean {
    val l = lib ?: return false
    return when (l.status()?.let(Json::readObject)?.get("state")) {
      "stopping" -> true
      "failed" -> Started.stopped(l.stop())?.code == "hung" // answers at once
      else -> false
    }
  }

  /**
   * Blocks for as long as the library answers: a thread of its own. [gone] is called each time a bridge that ran no longer
   * does. The page must go then: another app could take the port and pose as the bridge.
   */
  fun watch(gone: () -> Unit) {
    val l = lib ?: return
    var seq = -1L
    var ran = false
    while (true) {
      val s = l.waitForChange(seq)?.let(Json::readObject)
      val next = s?.get("seq") as? Long
      val runs = runs(s)
      if (ran && !runs) gone()
      if (next == null) return // not understood: never in a loop
      ran = runs
      seq = next
    }
  }

  /** At once, from any thread. False when the bridge stopped or broke down by itself. */
  fun alive(): Boolean = runs(lib?.status()?.let(Json::readObject))

  /** Why the bridge broke down, or null when it did not say. */
  fun failure(): Started.Failed? {
    val s = lib?.status()?.let(Json::readObject) ?: return null
    return if (s["state"] == "failed") Started.failure(s["error"]) else null
  }

  private companion object { const val LOOKS = 20 }

  private fun runs(status: Map<String, Any?>?) = status?.get("state") in setOf("running", "restarting")
}
