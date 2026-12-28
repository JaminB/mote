package watch.mote.core

/** Where an address that the WebView is about to open may go. */
object Links {
  enum class Go { STAY, BROWSER, NOWHERE }

  /**
   * mainFrame: the page itself would be replaced. token: the bridge's, which must never leave the app.
   * pressed: the user did it, not a script by itself.
   * The pages in the APK stay in the WebView, other sites open in the browser, and nothing else opens at all. Frames go nowhere: the only one there is holds
   * a plugin's sandbox, which has no reason to load an address.
   */
  fun decide(url: String, mainFrame: Boolean, token: String?, pressed: Boolean): Go {
    if (!mainFrame) return if (url == "about:srcdoc" || url == "about:blank") Go.STAY else Go.NOWHERE
    val m = WEB.matchEntire(url) ?: return Go.NOWHERE
    val (scheme, authority, rest) = m.destructured
    if (authority == Page.HOST) return if (scheme == "https" && Page.isDocument(rest)) Go.STAY else Go.NOWHERE
    if (token != null && url.contains(token, ignoreCase = true)) return Go.NOWHERE
    if ('@' in authority) return Go.NOWHERE // a name before the host misleads the eye, and may be a password
    return if (!pressed || thisDevice(host(authority))) Go.NOWHERE else Go.BROWSER
  }

  // WebView gives addresses as Chromium writes them: lower-case scheme and host, numbers for an IPv4 host spelled oddly
  private val WEB = Regex("""(https?)://([^/?#\s\\]+)((?:[/?#]\S*)?)""")

  private fun host(authority: String) =
    (if (authority.startsWith("[")) authority.substringBefore("]") + "]" else authority.substringBefore(':')).lowercase().trimEnd('.')

  /** Loopback in every spelling: only the bridge is there for Mote, and its addresses carry the token. */
  private fun thisDevice(host: String) = host.isEmpty() || host == "localhost" || host.endsWith(".localhost") ||
    host.startsWith("127.") || host == "0.0.0.0" || host == "[::1]" || host == "[::]" || host.startsWith("[::ffff:")
}
