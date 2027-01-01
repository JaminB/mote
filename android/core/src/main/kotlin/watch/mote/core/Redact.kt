package watch.mote.core

/** The page's console holds addresses of the bridge (a request that failed, for one), and those hold the token: no address gets through. */
object Redact {
  private val ADDRESS = Regex("""[A-Za-z][A-Za-z0-9+.:-]*:(?://|\?)\S+|data:\S+|mote:\S+|#[bcjp]=\S+""", RegexOption.IGNORE_CASE) // http://…, blob:… of a page, magnet:?…, and what holds a key
  private val HEX = Regex("[0-9a-fA-F]{32,}")

  /** For a debug build's log only; a release logs nothing of the page. Info-hashes go too: they name what is played. */
  fun line(text: String): String = text.take(2000).replace(ADDRESS, "(address)").replace(HEX, "…").replace(Regex("""#[A-Za-z0-9_-]{27,}"""), "#…")
}
