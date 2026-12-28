package watch.mote.core

/** The page inside the APK: where it lives and which file answers which address. */
object Page {
  /** WebViewAssetLoader's default host, kept out of the public DNS by Google. Permanent: the library in the page's
   *  storage belongs to this origin, so another one would open Mote with nothing in it. */
  const val HOST = "appassets.androidplatform.net"
  const val ORIGIN = "https://$HOST"
  const val HOME = "$ORIGIN/"

  /** Where links for other people begin; nobody else can open ORIGIN. */
  const val SITE = "https://mote.watch"

  /** Folder of the page among the APK's assets (app/build.gradle.kts). */
  const val ASSETS = "www"

  data class Asset(val name: String, val mime: String, val charset: String?)

  private val PART = Regex("[A-Za-z0-9_-][A-Za-z0-9._-]*") // no empty part, no dot first: no "..", no hidden file
  private val TEXT = mapOf(
    "html" to "text/html", "css" to "text/css", "js" to "text/javascript", "mjs" to "text/javascript",
    "json" to "application/json", "webmanifest" to "application/manifest+json", "md" to "text/markdown", "svg" to "image/svg+xml",
  )
  private val BINARY = mapOf("wasm" to "application/wasm", "png" to "image/png", "jpg" to "image/jpeg", "jpeg" to "image/jpeg", "webp" to "image/webp")

  private val DOCUMENTS = setOf("", "/", "/index.html", "/docs/", "/docs/index.html", "/remote/", "/remote/index.html")

  /** Is what follows the origin in an address one of the pages, whatever its query and fragment? */
  fun isDocument(rest: String): Boolean = rest.substringBefore('#').substringBefore('?') in DOCUMENTS

  /** path: the address's path without the leading '/'. Null: there is no such file, and nobody else is asked. */
  fun asset(path: String): Asset? {
    val file = if (path.isEmpty() || path.endsWith("/")) path + "index.html" else path
    // The service worker keeps a copy of the page. Here page and bridge are one version: no copy may outlive an update.
    if (file == "sw.js" || file.length > 200) return null
    if (!file.split('/').all { PART.matches(it) }) return null
    val end = file.substringAfterLast('.', "")
    TEXT[end]?.let { return Asset("$ASSETS/$file", it, "utf-8") }
    return BINARY[end]?.let { Asset("$ASSETS/$file", it, null) }
  }
}
