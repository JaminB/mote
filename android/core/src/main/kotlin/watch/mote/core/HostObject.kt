package watch.mote.core

/** What the page is told about the app it runs in: `window.moteHost` (host-interface: "Page side"). */
object HostObject {
  private val VERSION = Regex("""[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}""")
  private val CAN = Regex("(?:[a-z]+(?: [a-z]+)*)?")

  /** What the shell runs in the page when a file is to be chosen: "true" once after a press on a file field of the page's own. */
  const val FILE_ASKED = "moteFile()"

  // The WebView does not say which frame asks for a file. A frame's press never arrives here, and this script runs in no frame.
  private const val FILE = "{let t=-1e9;addEventListener('click',e=>{if(e.composedPath()[0]?.type==='file')t=performance.now()},true);" +
    "Object.defineProperty(self,'moteFile',{value:()=>{const y=performance.now()-t<5000;t=-1e9;return y}})}"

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
    // the app's port comes to each frame of this origin, also to one without an address of its own (so `origin`, not location's);
    // there is none that needs it, and the shell hears only the top window
    return "if(origin===${Json.quote(Page.ORIGIN)}){if(self===top){Object.defineProperty(self,'moteHost',{value:Object.freeze($value)});$FILE}else delete self.moteHostPort}"
  }
}
