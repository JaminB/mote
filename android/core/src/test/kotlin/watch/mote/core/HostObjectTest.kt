package watch.mote.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class HostObjectTest {
  private val pairing = Pairing(43117, "0123456789abcdef0123456789abcdef")

  @Test fun `is the interface's object, for the page's own top window only`() {
    assertEquals(
      """if(location.origin==="https://appassets.androidplatform.net"){if(self===top){Object.defineProperty(self,'moteHost',{value:Object.freeze(""" +
        """{"v":1,"port":43117,"token":"0123456789abcdef0123456789abcdef","channel":"play","app":"0.1.0","can":""})});{let t=""",
      HostObject.script(pairing, "play", "0.1.0", "").substringBefore("-1e9"),
    )
  }

  @Test fun `a frame of the page's origin loses the app's port`() {
    assertTrue(HostObject.script(pairing, "play", "0.1.0", "").endsWith("}else delete self.moteHostPort}"))
  }

  @Test fun `refuses what the page would refuse`() {
    HostObject.script(pairing, "github", "1.20.3", "update open")
    for ((channel, app, can) in listOf(
      Triple("beta", "0.1.0", ""), Triple("github", "0.1", ""), Triple("github", "0.1.0-debug", ""), Triple("github", "0.1.0", " open"), Triple("github", "0.1.0", "a;b"),
    )) assertThrows(IllegalArgumentException::class.java) { HostObject.script(pairing, channel, app, can) }
  }
}

class RedactTest {
  @Test fun `no token, no info-hash, no share link`() {
    val token = "0123456789abcdef0123456789abcdef"
    assertEquals("GET (address) failed", Redact.line("GET http://127.0.0.1:1/$token/events failed"))
    assertEquals("(address)", Redact.line("magnet:?xt=urn:btih:" + "aB".repeat(20)))
    assertEquals("at (address) and (address)", Redact.line("at blob:https://a/1 and wss://b.example/x"))
    assertEquals("to (address)", Redact.line("to data:text/html,a"))
    assertEquals("token … gone", Redact.line("token $token gone"))
    assertEquals("see #…", Redact.line("see #" + "Ab-_".repeat(7)))
    assertEquals(2000, Redact.line("x ".repeat(5000)).length)
  }
}
