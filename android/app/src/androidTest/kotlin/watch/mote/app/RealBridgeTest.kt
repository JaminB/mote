package watch.mote.app

import android.content.Intent
import android.system.ErrnoException
import android.system.OsConstants
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import watch.mote.bridge.NativeBridge
import watch.mote.core.Json
import watch.mote.core.Page
import watch.mote.core.Started
import java.io.IOException
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

private const val TAKEN = "another could listen there"

/** Asks a port again and again, as another app could: does somebody listen, and can it be taken? With the time and Android's own words. */
private class Knocks(port: Int) {
  val free = CopyOnWriteArrayList<String>()

  /** Somebody listened, and the connection was cut before it was whole: not a free port. */
  val cut = CopyOnWriteArrayList<String>()
  @Volatile var tries = 0
    private set
  private val since = System.nanoTime()
  private val end = AtomicBoolean()
  private val at = InetSocketAddress("127.0.0.1", port)
  private val knocking = thread {
    while (!end.get()) {
      try { Socket().use { it.connect(at, 5000) } } catch (e: ConnectException) {
        // Android says ConnectException for every reason; only the number tells them apart. One that is not known counts as free.
        val why = generateSequence<Throwable>(e) { it.cause }.filterIsInstance<ErrnoException>().firstOrNull()?.errno
        (if (why == OsConstants.ECONNRESET) cut else free).add(said(e.toString()))
      } catch (_: IOException) {}
      // reuseAddress: else connections that just ended would hide a free port
      try { ServerSocket().use { it.reuseAddress = true; it.bind(at) }; free.add(said(TAKEN)) } catch (_: IOException) {}
      tries++
      Thread.sleep(1)
    }
  }

  private fun said(what: String) = "after ${(System.nanoTime() - since) / 1_000_000} ms, try ${tries + 1}: $what"

  fun end() {
    end.set(true)
    knocking.join()
  }

  override fun toString() = "$tries tries; free ${free.take(5)}; cut ${cut.take(5)}"
}

/** The page with the real bridge inside the app. No torrent and no tracker: only what the two say to each other. */
@RunWith(AndroidJUnit4::class)
class RealBridgeTest : OnScreen() {
  private fun connected() = until("the page did not find the bridge") { now("document.querySelector('#mode .mtext')?.textContent") == "\"bridge\"" }
  private fun token() = now("moteHost.token").trim('"')

  /** To its end: while it is stopping it still saves. */
  private fun stopped() = until("the bridge did not stop") { Json.readObject(NativeBridge.status()!!)!!["state"] == "stopped" }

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

  /** Longer than one message to the page, and nobody has it. */
  @Test fun aTorrentFileFromAnotherAppOpensItsTitle() {
    connected()
    goOnWithout()
    val info = "d6:lengthi32768000e4:name8:Test.mp412:piece lengthi16384e6:pieces40000:${"x".repeat(40000)}7:privatei1ee".toByteArray()
    val hash = MessageDigest.getInstance("SHA-1").digest(info).joinToString("") { "%02x".format(it) }
    file("d8:announce20:http://127.0.0.1:1/a4:info".toByteArray() + info + "e".toByteArray()) {
      device.runOnMainSync { device.callActivityOnNewIntent(screen, Intent(Intent.ACTION_VIEW).setDataAndType(it, "application/x-bittorrent")) }
      until("no question") { now("document.querySelector('#modal:not([hidden]) h3')?.textContent") == "\"Open Test.mp4?\"" }
      until("\"open\" stays off") { now("document.querySelector('#handed-open')?.disabled") == "false" }
      now("document.querySelector('#handed-open').click(); 0")
      until("the title did not open; the page is at ${now("location.hash")}") { now("location.hash") == "\"#/t/$hash\"" }
    }
  }

  @Test fun onlyTheTokenOpensTheBridge() {
    connected()
    assertEquals(200, ask(token(), Page.ORIGIN))
    assertEquals(404, ask("0".repeat(32), Page.ORIGIN))
    assertEquals(403, ask(token(), "https://mote.watch"))
    assertEquals(403, ask(token(), "https://example.org"))
  }

  // else the test below would prove nothing
  @Test fun knockingFindsAPortThatIsFreeForAMoment() {
    val at = InetSocketAddress("127.0.0.1", 0)
    val old = ServerSocket().apply { bind(at, 1024) } // nobody takes the knocks out of it
    val knocks = Knocks(old.localPort)
    Thread.sleep(200)
    assertTrue("$knocks", knocks.free.isEmpty())
    old.close()
    Thread.sleep(200)
    knocks.end()
    assertTrue("$knocks", knocks.free.any { "ECONNREFUSED" in it })
    assertTrue("$knocks", knocks.free.any { it.endsWith(TAKEN) })
  }

  @Test fun aRestartFromThePageKeepsIt() {
    connected()
    val before = token()
    val port = now("moteHost.port").toInt()
    val knocks = Knocks(port)
    assertEquals("\"asked\"", later("fetch(`http://127.0.0.1:\${moteHost.port}/\${moteHost.token}/restart`, { method: 'POST' }).then(r => r.ok ? 'asked' : r.status)"))
    Thread.sleep(6000)
    knocks.end()
    assertTrue("only $knocks", knocks.tries > 100)
    // never free meanwhile: another app could take it and pose as the bridge
    assertTrue("the port was free: $knocks", knocks.free.isEmpty())
    // The old listener closes when the next one stands, and the system cuts what still waited in it. One knock at a time: one at most.
    assertTrue("cut more than once: $knocks", knocks.cut.size <= 1)
    connected()
    assertEquals(before, token())
    assertEquals(200, ask(before, Page.ORIGIN))
  }

  @Test fun theNextStartHasAnotherTokenAndTheOldOneIsNowhere() {
    connected()
    val old = token()
    close()
    stopped()
    val kept = device.targetContext.filesDir.resolve("bridge").walkTopDown().filter { it.isFile }.toList()
    assertFalse("no data was written", kept.isEmpty())
    for (f in kept) assertFalse("the token is in ${f.name}", old in f.readText(Charsets.ISO_8859_1))
    assertFalse("the token is in the device's log", old in shell("logcat -d"))
    open()
    connected()
    assertNotEquals(old, token())
    assertTrue(ask(old, Page.ORIGIN) in 400..499)
  }

  @Test fun theLibraryRefusesAConfigurationThatIsNone() {
    connected()
    close()
    stopped()
    for (bad in listOf(null, "", "{}", "{\"v\":1,\"port\":1}")) assertEquals("$bad", "config", (Started.read(NativeBridge.start(bad)) as Started.Failed).code)
  }

  @Test fun noServiceWorkerAnywhere() {
    now("location.href = '/remote/'; 0")
    until("the remote app did not open") { now("document.readyState + location.pathname") == "\"complete/remote/\"" }
    Thread.sleep(2000)
    assertEquals("0", later("navigator.serviceWorker.getRegistrations().then(r => r.length)"))
  }
}
