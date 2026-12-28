package watch.mote.core

/** What the bridge fetches because the user asked for it: files to keep or to warm, not what a player streams. */
data class Fetching(val files: Int, val down: Long) {
  companion object {
    val NONE = Fetching(0, 0)
    private const val MAX_LIST = 4 * 1024 * 1024
    private val ASKED = setOf("keep", "warm")

    /** The bridge's answer to `GET /downloads`; null when it is none. */
    fun read(text: String): Fetching? {
      val all = waiting(text) ?: return null
      return Fetching(all.size, all.sumOf { (_, f) -> (f["down"] as? Number)?.toLong()?.coerceAtLeast(0) ?: 0 })
    }

    /** Which files those are, by the same answer; what is watched is none of them, also when it is to be kept. Null: that cannot be told. */
    fun parts(text: String): List<Save.Part>? = waiting(text)?.map { (hash, f) ->
      Save.Part((hash as? String)?.takeIf(HASH::matches) ?: return null, (f["index"] as? Long)?.takeIf { it in 0..1_000_000 }?.toInt() ?: return null)
    }

    private fun waiting(text: String): List<Pair<Any?, Map<*, *>>>? {
      val items = Json.readLong(text, MAX_LIST)?.get("items") as? List<*> ?: return null
      return items.filterIsInstance<Map<*, *>>().flatMap { t -> (t["files"] as? List<*>).orEmpty().filterIsInstance<Map<*, *>>().map { t["infoHash"] to it } }
        .filter { (_, f) -> f["why"] in ASKED && f["status"] != "paused" } // paused by the user: nothing to wait for
    }

    private val HASH = Regex("[0-9a-f]{40}")
  }
}

/**
 * What goes on now. playing: the user's film or song, also one that still loads. at: its position, only to see that it moves.
 * copies: "save a copy" that still write. page: it is there, so what it played may go on.
 */
data class Doing(val playing: Boolean = false, val at: Long = 0, val copies: Int = 0, val fetching: Fetching = Fetching.NONE, val page: Boolean = true)

/**
 * Whether Mote may work on with its screen away, and as what: only for what the user started, only as long as it lasts, and
 * always with a notification that can end it. In sight it needs neither. One thread calls all of it; [t] is in ms.
 */
class Background {
  enum class Kind { PLAYBACK, DOWNLOAD }

  /** kinds: empty when nothing is to run. told: why something ended, or could not begin, although there was more to do. */
  data class State(val kinds: Set<Kind>, val doing: Doing, val told: Told? = null)
  enum class Told { SIX_HOURS, NOTHING_COMES, REFUSED }

  private var visible = true
  private var over = false // stopped by the user or by Android: nothing more until Mote is in sight again
  private var doing = Doing()
  private var kinds = emptySet<Kind>()
  private var told: Told? = null
  private var awaySince = 0L
  private var quietSince = 0L // no pause between two songs ends it, and none that lasts keeps it
  private var movedSince = 0L
  private var emptySince = 0L

  fun state() = State(kinds, doing, told)

  /** Called with false both when the user begins to leave and when the screen is gone: what began in between counts. */
  fun visible(yes: Boolean, t: Long): State {
    if (!yes && !visible) return look(doing, t)
    visible = yes
    if (yes) {
      kinds = emptySet()
      told = null
      over = false
    } else {
      awaySince = t
      quietSince = t
      movedSince = t
      emptySince = t
      kinds = wanted(doing)
    }
    return state()
  }

  fun look(now: Doing, t: Long): State {
    if (now.at != doing.at || (now.playing && !doing.playing)) movedSince = t
    doing = now
    if (visible || over) return state()
    val want = wanted(now)
    if (Kind.PLAYBACK in want) quietSince = t
    if (now.copies > 0 || now.fetching.down > 0) emptySince = t
    // nothing new begins out of sight but what was pressed just before leaving, and a film that ends may leave its download going
    val fresh = t - awaySince < ARRIVES
    val next = HashSet<Kind>()
    val plays = Kind.PLAYBACK in kinds || (fresh && Kind.PLAYBACK in want)
    if (plays && now.page && t - quietSince < BETWEEN && t - movedSince < STILL) next += Kind.PLAYBACK
    if (told == null && Kind.DOWNLOAD in want && (fresh || kinds.isNotEmpty())) {
      if (t - awaySince >= LIMIT) told = Told.SIX_HOURS
      else if (t - emptySince >= NOTHING) told = Told.NOTHING_COMES
      else next += Kind.DOWNLOAD
    }
    kinds = next
    return state()
  }

  /** Android's own limit after all, although [LIMIT] is before it: the service must go at once, whatever it did. */
  fun timeout() = ends(Told.SIX_HOURS)

  /** Android did not let it begin. */
  fun refused() = ends(Told.REFUSED)

  /** The user pressed stop. */
  fun stop(): State {
    doing = Doing(page = doing.page)
    return ends(null)
  }

  private fun ends(why: Told?): State {
    kinds = emptySet()
    over = true
    told = why ?: told
    return state()
  }

  private fun wanted(d: Doing): Set<Kind> = buildSet {
    if (d.playing) add(Kind.PLAYBACK)
    if (d.copies > 0 || d.fetching.files > 0) add(Kind.DOWNLOAD)
  }

  companion object {
    const val BETWEEN = 60_000L
    const val STILL = 5 * 60_000L // a film that finds no peers, or stalled for good
    const val NOTHING = 30 * 60_000L
    const val ARRIVES = 10_000L

    /** Android gives downloads six hours after the app was last in sight, then ends the whole service; this ends only them. */
    const val LIMIT = 350 * 60_000L

    /** 1234567 -> "1.2 MB/s", as the page writes it. */
    fun speed(bytes: Long): String = when {
      bytes < 1000 -> "$bytes B/s"
      bytes < 1_000_000 -> "${bytes / 1000} kB/s"
      else -> "${bytes / 1_000_000}.${bytes / 100_000 % 10} MB/s"
    }
  }
}
