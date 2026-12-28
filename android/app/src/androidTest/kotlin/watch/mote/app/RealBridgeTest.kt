package watch.mote.app

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import watch.mote.core.Page
import java.net.HttpURLConnection
import java.net.URL

/** The page with the real bridge inside the app. No torrent and no tracker: only what the two say to each other. */
@RunWith(AndroidJUnit4::class)
class RealBridgeTest : OnScreen() {
  private fun connected() = until("the page did not find the bridge") { now("document.querySelector('#mode .mtext')?.textContent") == "\"bridge\"" }
  private fun token() = now("moteHost.token").trim('"')

  /** As another app on this device could ask. */
  private fun ask(token: String, origin: String?): Int {
    val c = URL("http://127.0.0.1:${now("moteHost.port")}/$token/bridge").openConnection() as HttpURLConnection
    if (origin != null) c.setRequestProperty("Origin", origin)
    return c.responseCode.also { c.disconnect() }
  }

  @Test fun thePageIsConnectedWithoutPairing() {
    connected()
    assertEquals("null", now("localStorage.getItem('mote:bridge')"))
    assertEquals("\"embedded false\"", later("fetch(`http://127.0.0.1:\${moteHost.port}/\${moteHost.token}/bridge`).then(r => r.json()).then(b => b.install.state + ' ' + b.update.can)"))
  }

  @Test fun onlyTheTokenOpensTheBridge() {
    connected()
    assertEquals(200, ask(token(), Page.ORIGIN))
    assertTrue(ask("0".repeat(32), Page.ORIGIN) in 400..499)
    assertTrue(ask(token(), "https://mote.watch") in 400..499)
    assertTrue(ask(token(), "https://example.org") in 400..499)
  }

  @Test fun aRestartFromThePageKeepsIt() {
    connected()
    val before = token()
    later("fetch(`http://127.0.0.1:\${moteHost.port}/\${moteHost.token}/restart`, { method: 'POST' }).then(r => r.status)")
    Thread.sleep(3000)
    connected()
    assertEquals(before, token())
    assertEquals(200, ask(before, Page.ORIGIN))
  }

  @Test fun theNextStartHasAnotherTokenAndTheOldOneIsNowhere() {
    connected()
    val old = token()
    close()
    until("the bridge did not stop") { !(device.targetContext.applicationContext as MoteApp).bridgeAlive() }
    val kept = device.targetContext.filesDir.resolve("bridge").walkTopDown().filter { it.isFile }.toList()
    assertFalse("no data was written", kept.isEmpty())
    for (f in kept) assertFalse("the token is in ${f.name}", old in f.readText(Charsets.ISO_8859_1))
    open()
    connected()
    assertNotEquals(old, token())
    assertTrue(ask(old, Page.ORIGIN) in 400..499)
  }

  @Test fun noServiceWorkerAnywhere() {
    now("location.href = '/remote/'; 0")
    until("the remote app did not open") { now("document.readyState + location.pathname") == "\"complete/remote/\"" }
    Thread.sleep(2000)
    assertEquals("0", later("navigator.serviceWorker.getRegistrations().then(r => r.length)"))
  }
}
