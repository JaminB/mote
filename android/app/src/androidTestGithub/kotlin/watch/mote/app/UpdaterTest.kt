package watch.mote.app

import android.content.Context
import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import watch.mote.core.Call
import watch.mote.core.Json
import watch.mote.updater.Source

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
    assertNull(channelExtras(app)) // a test build has none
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
    screen = device.startActivitySync(Intent(app, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
    until("the page did not load") { loaded() }
    now("location.hash = '#/settings/bridge'; 0")
    press("update to ")
    press("restart to finish")
    Thread.sleep(60_000) // Android ends this process
    throw AssertionError("still here; the page says: ${row()}")
  }

  private val button = "document.querySelector('[data-k=br-update]')"
  private fun row() = now("$button?.parentElement.textContent ?? 'no button'")
  private fun press(label: String) {
    try {
      until(label) { now("!!$button && !$button.disabled && $button.textContent.startsWith('$label')") == "true" }
    } catch (_: AssertionError) {
      throw AssertionError("no \"$label\", but ${row()}")
    }
    tap(button)
  }
}
