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
  enum class Why { NO_LIBRARY, STILL_BUSY, OTHER }

  companion object {
    fun why(code: String): Why = when (code) {
      "library" -> Why.NO_LIBRARY
      "busy", "running", "stopped" -> Why.STILL_BUSY // the last run, or a write on a slow card, has not ended yet
      else -> Why.OTHER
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
      val error = a["error"] as? Map<*, *>
      if (a["ok"] == false && error != null) {
        val code = error["code"] as? String ?: return Failed("answer", "")
        return Failed(code, (error["message"] as? String).orEmpty().take(200))
      }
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
class BridgeKeeper(private val library: () -> BridgeLib, private val config: () -> BridgeConfig) {
  @Volatile private var lib: BridgeLib? = null // alive() reads it without waiting for a start or a stop
  private var held: Pairing? = null
  private val users = HashSet<Any>()

  @Synchronized
  fun open(user: Any): Started {
    users += user
    held?.let { if (alive()) return Started.Running(it) }
    held = null
    val answer = try {
      val l = lib ?: library().also { lib = it }
      val first = Started.read(l.start(config().json()))
      // one that nobody here started: its token is lost, so it is of no use
      // (once, never in a loop: a stop that fails is told in words)
      if (first is Started.Failed && first.code == "running") Started.stopped(l.stop()) ?: Started.read(l.start(config().json())) else first
    } catch (_: LinkageError) { // no library in the APK for this processor, or one that does not fit
      Started.Failed("library", "")
    }
    if (answer is Started.Running) held = answer.pairing
    return answer
  }

  @Synchronized
  fun close(user: Any) {
    if (!users.remove(user) || users.isNotEmpty()) return
    held = null
    lib?.stop()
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

  private fun runs(status: Map<String, Any?>?) = status?.get("state") in setOf("running", "restarting")
}
