package watch.mote.app

import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import watch.mote.core.Call
import watch.mote.core.Json
import watch.mote.updater.Source
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/** The app updates itself from a server that emulator.sh sets up with throwaway keys. `-e bridge real`: the signature check is in that library. */
@RunWith(AndroidJUnit4::class)
class UpdaterTest : Screen() {
  private val app = device.targetContext.applicationContext as MoteApp
  private val key = InstrumentationRegistry.getArguments().getString("key")!!
  private val file = app.noBackupFilesDir.resolve("update/update.apk")

  private fun updates(offer: String, key: String): Updates {
    val base = "http://127.0.0.1:8899/$offer"
    return Updates(app, Source("$base/app-latest/mote-app.manifest", base) { it.host == "127.0.0.1" && it.port == 8899 }, key)
  }

  @Test fun refuses() {
    assertNull(updaterExtras(app)) // a test build has none
    // another app; this app signed with another key; the right one; the right one with a note signed with another key
    for ((offer, by, word) in listOf(Triple("other", key, "signature"), Triple("foreign", key, "signature"), Triple("good", key, null), Triple("good", "0".repeat(64), "signature"))) {
      app.getSharedPreferences("updates", Context.MODE_PRIVATE).edit().clear().commit()
      file.delete()
      val u = updates(offer, by)
      fun ask(what: String) = Json.readObject(u.call(Call(1, "update.$what", emptyMap()))!!)!!["value"] as Map<*, *>
      fun ends(what: String): Map<*, *> {
        ask(what)
        until("$what does not end") { ask("state")["phase"] !in setOf("checking", "downloading") }
        return ask("state")
      }
      val looked = ends("check")
      if (by == key) assertEquals("$offer: $looked", "found", looked["phase"])
      val fetched = if (by == key) ends("install") else looked
      assertEquals("$offer: $fetched", word, fetched["error"])
      assertEquals(offer, word == null, file.exists())
    }
    assertFalse(file.exists())
  }

  /** Pressed as a user does it. The app has looked by itself when it came into sight. */
  @Test fun installs() {
    TestApp.extrasFor = { updates("good", key) }
    start()
    // closed and opened at once: the first one goes when the second is there, and must not take the line to the page along
    val first = screen
    device.runOnMainSync { first.finish() }
    start()
    until("the first screen is still there") { first.isDestroyed }
    assertNotSame(first, screen)
    until("the page did not load") { loaded() }
    now("location.hash = '#/settings/bridge'; 0")
    now("localStorage.setItem('mote:test', 'before'); 0")
    press("update to ")
    // the WebView writes the first at some time in these seconds, and by itself the second not before five more
    Thread.sleep(12_000)
    press("restart to finish") { now("localStorage.setItem('mote:test', 'right before the press'); 0") }
    Thread.sleep(60_000) // Android ends this process
    throw AssertionError("still here; the page says: ${row()}")
  }

  /** Back to the page while it is put away, by the button or by opening Mote anew: then nothing is installed, and Mote goes on. */
  @Test fun staysWhenWanted() {
    app.getSharedPreferences("updates", Context.MODE_PRIVATE).edit().clear().commit() // the tests before it had today's look
    TestApp.extrasFor = { updates("good", key) }
    start()
    until("the page did not load") { loaded() }
    now("location.hash = '#/settings/bridge'; 0")
    press("update to ")
    val ways = listOf(
      { press(R.string.back_to_page) },
      { // and pressed again at once: the first is over, the second counts and is stopped as well
        press(R.string.back_to_page)
        press("restart to finish")
        until("the second press was lost") { words().any { it.startsWith("Saving, then Android closes Mote") } }
        press(R.string.back_to_page)
      },
      { val old = screen; device.runOnMainSync { old.finish() }; start() },
    )
    for ((i, way) in ways.withIndex()) {
      press("restart to finish")
      until("the page was not put away") { words().any { it.startsWith("Saving, then Android closes Mote") } }
      way()
      Thread.sleep(10_000) // Android would have ended this process by now
      assertEquals("way $i", 0, app.packageManager.packageInstaller.mySessions.size)
      until("way $i: no page") { screen.web != null && now("document.readyState") == "\"complete\"" }
      now("location.hash = '#/settings/bridge'; 0")
    }
    press("restart to finish") { assertTrue(row(), "is ready" in row()) } // and it can still be done
    until("the page was not put away again") { words().any { it.startsWith("Saving, then Android closes Mote") } }
    press(R.string.back_to_page)
    Thread.sleep(5000)
  }

  /** After [installs], in the new version: closing the page wrote what was changed in the last moment. */
  @Test fun keeps() {
    start()
    until("the page did not load") { loaded() }
    assertEquals("\"right before the press\"", now("localStorage.getItem('mote:test')"))
  }

  /** Android's no: the page comes back, says so, and the version is still there to be tried again. */
  @Test fun comesBack() {
    TestApp.extrasFor = { updates("good", key) }
    start()
    until("the page did not load") { loaded() }
    device.runOnMainSync { app.extras!!.front!!.aside(R.string.updating, R.string.back_to_page) }
    assertTrue(words().toString(), words().any { it.startsWith("Saving, then Android closes Mote") })
    assertNull(screen.web)
    device.runOnMainSync { app.extras!!.front!!.back() }
    until("the page did not come back") { screen.web != null && now("location.hash + !!$button") == "\"#/settings/bridgetrue\"" }
    device.runOnMainSync { app.extras!!.front!!.aside(R.string.updating, R.string.back_to_page) }
    press(R.string.back_to_page)
    until("the button does not bring it back") { screen.web != null && now("document.readyState") == "\"complete\"" }
    val web = screen.web
    device.runOnMainSync { app.extras!!.front!!.back() } // is there already
    assertSame(web, screen.web)
    // put away while the page is only on its way: it does not come by itself
    val saving = { words().any { it.startsWith("Saving, then Android closes Mote") } }
    device.runOnMainSync {
      val f = app.extras!!.front!!
      f.aside(R.string.updating, R.string.back_to_page)
      f.back()
      f.aside(R.string.updating, R.string.back_to_page)
    }
    Thread.sleep(5000)
    assertNull("the page opened under it", screen.web)
    assertTrue(words().toString(), saving())
    // the bridge ends meanwhile: the button starts it again
    val closed = CountDownLatch(1)
    app.closeBridge(screen) { closed.countDown() }
    assertTrue("the bridge does not close", closed.await(100, TimeUnit.SECONDS))
    assertFalse(app.bridgeAlive())
    press(R.string.back_to_page)
    until("the button does not start the bridge") { screen.web != null && now("location.hash + !!document.querySelector('[data-k=br-restart]')") == "\"#/settings/bridgetrue\"" }
    assertTrue(app.bridgeAlive())
  }

  private fun start() { screen = device.startActivitySync(Intent(app, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity }
  private val button = "document.querySelector('[data-k=br-update]')"
  private fun row() = now("$button?.parentElement.textContent ?? 'no button'")

  /**
   * Until the page has the bridge it shows this button at the top, for about a second, and then far below: so not before the bridge's own
   * buttons are there. The page says where the click went. One beside the button had no effect, is told in the test's output and made
   * again; one that reached the button is never repeated, so a press that the app loses still fails the test.
   */
  private fun press(label: String, first: () -> Unit = {}) {
    repeat(3) {
      try {
        until(label) { now("!!document.querySelector('[data-k=br-restart]') && !!$button && !$button.disabled && $button.textContent.startsWith('$label')") == "true" }
      } catch (_: AssertionError) {
        throw AssertionError("no \"$label\", but ${row()}")
      }
      now("window.pressed = ''; addEventListener('click', e => { window.pressed = e.target.closest('[data-k=br-update]') ? 'button' : 'beside: ' + e.target.tagName }, { capture: true, once: true }); 0")
      first()
      tap(button)
      val went = landed()
      if (went == "button") return
      device.sendStatus(0, Bundle().apply { putString("stream", "\nthe finger missed \"$label\" ($went): once more\n") })
    }
    throw AssertionError("the finger missed \"$label\" three times")
  }

  /** Where the click went. A page that is closed by it has no answer any more: then it was the button. */
  private fun landed(): String {
    val said = AtomicReference("")
    val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
    while (System.nanoTime() < end) {
      var open = false
      device.runOnMainSync { screen.web?.let { open = true; it.evaluateJavascript("window.pressed ?? ''") { v -> said.set(v.trim('"')) } } }
      if (!open) return "button"
      if (said.get().isNotEmpty()) return said.get()
      Thread.sleep(100)
    }
    return "no click"
  }
}
