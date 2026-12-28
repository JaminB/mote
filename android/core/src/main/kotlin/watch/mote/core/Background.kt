package watch.mote.core

/** What the bridge fetches because the user asked for it: files to keep or to warm, not what a player streams. */
data class Fetching(val files: Int, val down: Long) {
  companion object {
    val NONE = Fetching(0, 0)
    private const val MAX_LIST = 4 * 1024 * 1024
    private val ASKED = setOf("keep", "warm")

    /** The bridge's answer to `GET /downloads`; null when it is none. */
    fun read(text: String): Fetching? {
      val items = Json.readLong(text, MAX_LIST)?.get("items") as? List<*> ?: return null
      var files = 0
      var down = 0L
      val all = items.flatMap { (it as? Map<*, *>)?.get("files") as? List<*> ?: emptyList<Any?>() }.filterIsInstance<Map<*, *>>()
      for (f in all) {
        if (f["why"] !in ASKED || f["status"] == "paused") continue // paused by the user: nothing to wait for
        files++
        down += (f["down"] as? Number)?.toLong()?.coerceAtLeast(0) ?: 0
      }
      return Fetching(files, down)
    }
  }
}

/** What goes on now. page: it is there, so what it played may go on. copies: "save a copy" that still write. */
data class Doing(val playing: Boolean = false, val copies: Int = 0, val fetching: Fetching = Fetching.NONE, val page: Boolean = true)

/**
 * Whether Mote may work on with its screen away, and as what: only for what the user started, only as long as it lasts, and
 * always with a notification that can end it. In sight it needs neither. One thread calls all of it; [t] is in ms.
 */
class Background {
  enum class Kind { PLAYBACK, DOWNLOAD }

  /** kinds: empty when nothing is to run. told: why it ended although there was more to do. */
  data class State(val kinds: Set<Kind>, val doing: Doing, val told: Told? = null)
  enum class Told { SIX_HOURS, NOTHING_COMES }

  private var visible = true
  private var doing = Doing()
  private var kinds = emptySet<Kind>()
  private var told: Told? = null
  private var quietSince = 0L // no pause between two songs ends it, and none that lasts keeps it
  private var emptySince = 0L

  fun state() = State(kinds, doing, told)

  fun visible(yes: Boolean, t: Long): State {
    visible = yes
    quietSince = t
    emptySince = t
    if (yes) { kinds = emptySet(); told = null } else kinds = wanted(doing)
    return state()
  }

  fun look(now: Doing, t: Long): State {
    doing = now
    if (visible) return state()
    val want = wanted(now)
    if (Kind.PLAYBACK in want) quietSince = t
    if (now.copies > 0 || now.fetching.down > 0) emptySince = t
    val next = HashSet<Kind>()
    // nothing new begins out of sight, but a film that ends may leave its download going
    if (Kind.PLAYBACK in kinds && now.page && t - quietSince < BETWEEN) next += Kind.PLAYBACK
    if (kinds.isNotEmpty() && Kind.DOWNLOAD in want && told == null) {
      if (t - emptySince < NOTHING) next += Kind.DOWNLOAD else told = Told.NOTHING_COMES
    }
    kinds = next
    return state()
  }

  /** Android's own limit for downloads: 6 hours a day, until the app is in sight again. */
  fun timeout(): State {
    kinds = kinds - Kind.DOWNLOAD
    told = Told.SIX_HOURS
    return state()
  }

  /** The user pressed stop. */
  fun stop(): State {
    kinds = emptySet()
    doing = Doing()
    return state()
  }

  private fun wanted(d: Doing): Set<Kind> = buildSet {
    if (d.playing) add(Kind.PLAYBACK)
    if (d.copies > 0 || d.fetching.files > 0) add(Kind.DOWNLOAD)
  }

  companion object {
    const val BETWEEN = 60_000L
    const val NOTHING = 30 * 60_000L

    /** 1234567 -> "1.2 MB/s", as the page writes it. */
    fun speed(bytes: Long): String = when {
      bytes < 1000 -> "$bytes B/s"
      bytes < 1_000_000 -> "${bytes / 1000} kB/s"
      else -> "${bytes / 1_000_000}.${bytes / 100_000 % 10} MB/s"
    }
  }
}
