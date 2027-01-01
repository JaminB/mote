package watch.mote.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class HostObjectTest {
  private val pairing = Pairing(43117, "0123456789abcdef0123456789abcdef")

  @Test fun `is the interface's object, for the page's own top window only`() {
    assertEquals(
      """if(origin==="https://appassets.androidplatform.net"){if(self===top){Object.defineProperty(self,'moteHost',{value:Object.freeze(""" +
        """{"v":1,"port":43117,"token":"0123456789abcdef0123456789abcdef","app":"0.1.0","can":""})});{let t=""",
      HostObject.script(pairing, "0.1.0", "").substringBefore("-1e9"),
    )
  }

  @Test fun `a frame of the page's origin loses the app's port`() {
    assertTrue(HostObject.script(pairing, "0.1.0", "").endsWith("}else delete self.moteHostPort}"))
  }

  @Test fun `refuses what the page would refuse`() {
    HostObject.script(pairing, "1.20.3", "update open")
    for ((app, can) in listOf("0.1" to "", "0.1.0-debug" to "", "0.1.0" to " open", "0.1.0" to "a;b")) {
      assertThrows(IllegalArgumentException::class.java) { HostObject.script(pairing, app, can) }
    }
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
    for (t in listOf("mote:#c=1.2~ab", "https://mote.watch/#c=1.2~ab", "#c=1.2~ab", "#P=ab.cd", "#j=1.2.3.4.5000.ab")) assertEquals(t, false, Redact.line("took $t").contains("ab"))
    assertEquals(2000, Redact.line("x ".repeat(5000)).length)
  }
}
