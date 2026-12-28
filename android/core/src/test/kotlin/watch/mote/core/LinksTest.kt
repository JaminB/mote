package watch.mote.core

import org.junit.Assert.assertEquals
import org.junit.Test
import watch.mote.core.Links.Go.BROWSER
import watch.mote.core.Links.Go.NOWHERE
import watch.mote.core.Links.Go.STAY

class LinksTest {
  private val token = "0123456789abcdef0123456789abcdef"
  private fun go(url: String, main: Boolean = true) = Links.decide(url, main, token, pressed = true)

  @Test fun `the page stays`() {
    for (u in listOf("https://appassets.androidplatform.net", Page.HOME, Page.HOME + "docs/?a#b", Page.HOME + "remote/index.html", Page.HOME + "#https://x")) assertEquals(u, STAY, go(u))
  }

  @Test fun `a file of the page is not a page`() {
    for (u in listOf("js/app.js", "docs/files.md", "docs", "docs/../", "sw.js", "remote//")) assertEquals(u, NOWHERE, go(Page.HOME + u))
  }

  @Test fun `other sites open in the browser`() {
    for (u in listOf("https://github.com/JaminB/mote", "https://example.org/a|b?c=^", "https://example.org:8443#x", "https://a127.example.org./",
      "https://localhost.example.org/", "https://[2001:db8::1]/", "http://example.org/", "http://192.168.1.5:8080/a")) assertEquals(u, BROWSER, go(u))
  }

  @Test fun `a script by itself opens no browser`() {
    assertEquals(NOWHERE, Links.decide("https://example.org/", true, token, pressed = false))
    assertEquals(STAY, Links.decide(Page.HOME, true, token, pressed = false))
  }

  @Test fun `what only looks like the page does not stay`() {
    for (u in listOf("https://appassets.androidplatform.net.example.org/", "https://appassets.androidplatform.net:444/")) {
      assertEquals(u, BROWSER, go(u))
    }
    assertEquals(NOWHERE, go("http://appassets.androidplatform.net/"))
    assertEquals(NOWHERE, go("https://appassets.androidplatform.net@example.org/"))
  }

  @Test fun `the bridge's addresses and its token never leave the app`() {
    for (u in listOf(
      "http://127.0.0.1:43117/x", "http://127.1.2.3/", "http://localhost:43117/", "http://LOCALHOST./", "http://a.localhost/", "http://0.0.0.0/", "http://[::1]:43117/",
      "http://[::]/", "http://[::ffff:7f00:1]/", "http://.:80/", "https://example.org/?t=$token", "https://example.org/${token.uppercase()}",
    )) for (v in listOf(u, u.replace("http://", "https://"))) assertEquals(v, NOWHERE, go(v))
    assertEquals(BROWSER, Links.decide("https://example.org/$token", true, null, pressed = true))
  }

  @Test fun `no other scheme goes anywhere`() {
    for (u in listOf(
      "", "javascript:alert(1)", "file:///data/data/x", "content://a/b", "intent://a#Intent;scheme=http;end", "market://details?id=a", "data:text/html,a", "blob:https://a/b", "blob:https://appassets.androidplatform.net/1",
      "about:blank", "HTTPS://example.org/", "https:example.org", "https://", "https://a b/", "tel:1", "ftp://example.org/", "https://a\\b/",
    )) assertEquals(u, NOWHERE, go(u))
  }

  @Test fun `a frame goes nowhere, not even to the page`() {
    for (u in listOf(Page.HOME, "https://example.org/", "http://127.0.0.1:43117/")) assertEquals(u, NOWHERE, go(u, main = false))
    for (u in listOf("about:srcdoc", "about:blank")) assertEquals(u, STAY, go(u, main = false))
  }
}
