package watch.mote.core

/** What the page is told about the app it runs in: `window.moteHost` (host-interface: "Page side"). */
object HostObject {
  private val VERSION = Regex("""[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}""")
  private val CAN = Regex("(?:[a-z]+(?: [a-z]+)*)?")

  /**
   * The script to run before the page's own, registered for [Page.ORIGIN] alone. The WebView keeps it from other
   * origins, a sandboxed frame's opaque one included; the test in it keeps it from a frame of the page's own origin too.
   * It holds the token: never log it.
   */
  fun script(pairing: Pairing, channel: String, app: String, can: String): String {
    require(channel == "github" || channel == "play") { "bad channel" }
    require(VERSION.matches(app)) { "bad version" }
    require(CAN.matches(can)) { "bad list of calls" }
    val value = Json.write(linkedMapOf("v" to 1, "port" to pairing.port, "token" to pairing.token, "channel" to channel, "app" to app, "can" to can))
    return "if(self===top&&location.origin===${Json.quote(Page.ORIGIN)})Object.defineProperty(self,'moteHost',{value:Object.freeze($value)})"
  }
}
