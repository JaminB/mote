package watch.mote.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PageTest {
  @Test fun `the origin is the one the library is stored under, for good`() {
    assertEquals("https://appassets.androidplatform.net", Page.ORIGIN)
  }

  @Test fun `names the file and its type`() {
    assertEquals(Page.Asset("www/index.html", "text/html", "utf-8"), Page.asset(""))
    assertEquals(Page.Asset("www/docs/index.html", "text/html", "utf-8"), Page.asset("docs/"))
    assertEquals(Page.Asset("www/js/app.js", "text/javascript", "utf-8"), Page.asset("js/app.js"))
    assertEquals(Page.Asset("www/vendor/ffmpeg/ffmpeg-core.wasm", "application/wasm", null), Page.asset("vendor/ffmpeg/ffmpeg-core.wasm"))
    assertEquals("application/manifest+json", Page.asset("manifest.webmanifest")?.mime)
  }

  @Test fun `anything else is not there`() {
    for (bad in listOf(
      "..", "../a.js", "js/../../a.js", "js//app.js", "/js/app.js", "js/.hidden.js", ".js", "js\\app.js", "js/a b.js", "js/a%2e.js", "js/\u0000.js", "js",
      "a.exe", "a.html.bak", "a.JS", "x/".repeat(100) + "a.js",
    )) assertNull(bad, Page.asset(bad))
  }

  @Test fun `the service worker is not there`() {
    assertNull(Page.asset("sw.js"))
  }
}
