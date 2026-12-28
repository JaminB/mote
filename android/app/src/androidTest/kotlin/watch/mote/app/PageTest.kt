package watch.mote.app

import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import watch.mote.core.Page
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** What only a real WebView can show: the page from the APK, what reaches it, what does not reach its frames, and loopback. */
@RunWith(AndroidJUnit4::class)
class PageTest {
  private val device = InstrumentationRegistry.getInstrumentation()
  private lateinit var screen: MainActivity

  @Before fun open() {
    screen = device.startActivitySync(Intent(device.targetContext, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
    until("the page did not load") { screen.web != null && now("document.readyState + location.href") == "\"complete${Page.HOME}\"" }
  }

  @After fun close() {
    device.runOnMainSync { screen.finish() }
    device.waitForIdleSync()
  }

  private fun until(why: String, ok: () -> Boolean) {
    val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(60)
    while (!ok()) {
      if (System.nanoTime() > end) throw AssertionError(why)
      Thread.sleep(100)
    }
  }

  /** The value of an expression, as JSON. */
  private fun now(js: String): String {
    val done = CountDownLatch(1)
    var value = ""
    device.runOnMainSync {
      val web = screen.web
      if (web == null) done.countDown() else web.evaluateJavascript(js) { value = it; done.countDown() }
    }
    assertTrue("no answer from the page", done.await(60, TimeUnit.SECONDS))
    return value
  }

  /** The value a promise comes to, as JSON; "failed" in quotes when it fails. */
  private fun later(js: String): String {
    now("window.__r = undefined; ($js).then(v => { window.__r = v }, () => { window.__r = 'failed' }); 0")
    until("no answer to $js") { now("window.__r !== undefined") == "true" }
    return now("window.__r")
  }

  /** What a script in a new frame posts to the page. */
  private fun frame(attributes: String) = later(
    """new Promise(ok => {
      addEventListener('message', ev => ok(ev.data), { once: true })
      const f = document.createElement('iframe')
      Object.assign(f, { $attributes })
      document.body.append(f)
    })""",
  )

  @Test fun thePageKnowsTheBridge() {
    assertEquals(
      """"1 ${FakeBridge.port} ${FakeBridge.TOKEN} ${BuildConfig.CHANNEL} ${BuildConfig.VERSION_NAME} []"""",
      now("[moteHost.v, moteHost.port, moteHost.token, moteHost.channel, moteHost.app, '[' + moteHost.can + ']'].join(' ')"),
    )
    assertEquals("true", now("Object.isFrozen(moteHost) && !Object.getOwnPropertyDescriptor(self, 'moteHost').writable && !Object.getOwnPropertyDescriptor(self, 'moteHost').configurable"))
  }

  @Test fun aSandboxedFrameSeesNoHost() {
    val probe = "<script>parent.postMessage(typeof moteHost + ' ' + typeof moteHostPort + ' ' + origin, '*')</script>".replace("</", "<\\/")
    assertEquals("\"undefined undefined null\"", frame("sandbox: 'allow-scripts', srcdoc: `$probe`"))
  }

  @Test fun aFrameOfThePagesOwnOriginSeesNoHost() {
    val probe = "<script>parent.postMessage(typeof moteHost + ' ' + typeof moteHostPort + ' ' + origin, '*')</script>".replace("</", "<\\/")
    assertEquals("\"undefined undefined ${Page.ORIGIN}\"", frame("srcdoc: `$probe`"))
  }

  @Test fun thePageReachesLoopbackAndSaysWhoItIs() {
    FakeBridge.seen.clear()
    assertEquals("\"pong\"", later("fetch(`http://127.0.0.1:\${moteHost.port}/\${moteHost.token}/ping`).then(r => r.text())"))
    assertTrue(FakeBridge.seen.toString(), "127.0.0.1:${FakeBridge.port} ${Page.ORIGIN} /${FakeBridge.TOKEN}/ping" in FakeBridge.seen)
  }

  @Test fun plainHttpGoesNowhereElse() {
    FakeBridge.seen.clear()
    assertEquals("\"failed\"", later("fetch(`http://localhost:\${moteHost.port}/elsewhere`, { mode: 'no-cors' }).then(() => 'reached')"))
    assertFalse(FakeBridge.seen.toString(), FakeBridge.seen.any { "/elsewhere" in it })
  }

  @Test fun onlyFilesOfTheApkAnswerForThePagesOrigin() {
    assertEquals("\"404 200 text/javascript\"", later("Promise.all([fetch('/none.js'), fetch('/js/app.js')]).then(([a, b]) => [a.status, b.status, b.headers.get('content-type').split(';')[0]].join(' '))"))
    assertEquals("\"failed\"", later("navigator.serviceWorker.register('/sw.js').then(() => 'registered')"))
  }

  @Test fun thePageGoesWithItsBridge() {
    FakeBridge.stop()
    until("the page stayed") { screen.web == null }
  }

  @Test fun nothingLeadsThePageAway() {
    for (to in listOf("file:///system/etc/hosts", "http://127.0.0.1:${FakeBridge.port}/${FakeBridge.TOKEN}/ping", "about:blank", "blob:${Page.ORIGIN}/1", "data:text/html,a", "content://a/b", "${Page.HOME}js/app.js")) {
      now("location.href = '$to'; 0")
      Thread.sleep(1000)
      assertEquals(to, "\"${Page.HOME}\"", now("location.href"))
    }
  }
}
