package watch.mote.app

import android.content.Intent
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Before
import watch.mote.core.Page
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** A test with the app's screen open and its page loaded. */
abstract class OnScreen {
  protected val device = InstrumentationRegistry.getInstrumentation()
  protected lateinit var screen: MainActivity

  @Before fun open() {
    screen = device.startActivitySync(Intent(device.targetContext, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
    until("the page did not load") { screen.web != null && now("document.readyState + location.href") == "\"complete${Page.HOME}\"" }
  }

  @After fun close() {
    device.runOnMainSync { screen.finish() }
    device.waitForIdleSync()
  }

  protected fun until(why: String, ok: () -> Boolean) {
    val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(60)
    while (!ok()) {
      if (System.nanoTime() > end) throw AssertionError(why)
      Thread.sleep(100)
    }
  }

  /** The value of an expression, as JSON. */
  protected fun now(js: String): String {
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
  protected fun later(js: String): String {
    now("window.__r = undefined; ($js).then(v => { window.__r = v }, () => { window.__r = 'failed' }); 0")
    until("no answer to $js") { now("window.__r !== undefined") == "true" }
    return now("window.__r")
  }
}
