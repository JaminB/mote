package watch.mote.app

import android.app.NotificationManager
import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import watch.mote.core.Page

/** Out of sight: Android's service and notification are there only while the user's film or download goes on. */
@RunWith(AndroidJUnit4::class)
class WorkTest : OnScreen() {
  private val notes get() = device.targetContext.getSystemService(NotificationManager::class.java).activeNotifications.filter { it.id == WorkService.ONGOING }
  private fun service() = shell("dumpsys activity services watch.mote.app.debug/watch.mote.app.WorkService")
  private fun runs() = "isForeground=true" in service()
  private fun types() = Regex("types=0?x?([0-9a-fA-F]+)").find(service())?.groupValues?.get(1)?.toInt(16)
  private fun title() = notes.single().notification.extras.getString("android.title")

  private fun home() {
    shell("input keyevent KEYCODE_HOME")
    until("the app stayed in front") { !screen.hasWindowFocus() }
  }
  private fun back() {
    device.targetContext.startActivity(Intent(device.targetContext, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    until("it did not come back") { screen.hasWindowFocus() }
  }
  private fun playing(yes: Boolean) = assertEquals("null", later("import('${Page.ORIGIN}/js/host.js').then(m => m.channelFor(window, 'now').ask('now.state', { playing: $yes }))"))
  private fun fetching() {
    FakeBridge.downloads = """{"items":[{"files":[{"why":"keep","status":"fetching","down":2500000}]}]}"""
    FakeBridge.seen.clear()
    until("nobody asked for the downloads") { FakeBridge.seen.count { it.endsWith("/downloads") } > 1 }
  }

  @After fun nothingLeft() { FakeBridge.downloads = FakeBridge.NOTHING }

  @Test fun withNothingToDoThereIsNoService() {
    home()
    Thread.sleep(3000)
    assertFalse(runs())
    back()
  }

  @Test fun aFilmGoesOnAndIsStoppedInTheNotification() {
    now("window.__stopped = 0; import('${Page.ORIGIN}/js/host.js').then(m => m.channelFor(window, 'now').on('now', v => { if (v.do === 'pause') window.__stopped++ })); 0")
    playing(true)
    assertFalse("it runs in sight", runs())
    home()
    until("no service") { runs() && notes.isNotEmpty() }
    assertEquals(2, types()) // mediaPlayback
    assertEquals("Playing", title())
    back()
    until("the service stayed") { !runs() && notes.isEmpty() }
    home()
    until("no service the second time") { runs() && notes.isNotEmpty() }
    val n = notes.single().notification
    assertEquals(1, n.actions.size)
    n.actions[0].actionIntent.send()
    until("stop did not end it") { !runs() && notes.isEmpty() }
    assertEquals("1", now("window.__stopped"))
    back()
  }

  // the WebView stops a film when its page counts as hidden
  @Test fun thePageIsHiddenOnlyWhenNoFilmGoesOn() {
    home()
    until("the page does not know that it is out of sight") { now("document.hidden") == "true" }
    back()
    until("the page is still hidden") { now("document.hidden") == "false" }
    playing(true)
    home()
    until("no service") { runs() && notes.isNotEmpty() }
    Thread.sleep(3000)
    assertEquals("false", now("document.hidden"))
    notes.single().notification.actions[0].actionIntent.send()
    until("it stayed after stop") { now("document.hidden") == "true" }
    back()
    until("the page is still hidden after stop") { now("document.hidden") == "false" }
  }

  // Android ends an app whose service is stopped before it could show its notification
  @Test fun aGlanceAwayDoesNoHarm() {
    playing(true)
    val work = (device.targetContext.applicationContext as MoteApp).work
    for (i in 1..5) device.runOnMainSync { work.visible(false); work.visible(true); work.visible(false); work.visible(true) }
    Thread.sleep(3000)
    until("a service stayed") { !runs() && notes.isEmpty() }
    home()
    until("no service afterwards") { runs() && notes.isNotEmpty() }
    back()
    until("the service stayed") { !runs() && notes.isEmpty() }
  }

  @Test fun aDownloadGoesOnWithoutTheScreen() {
    fetching()
    home()
    until("no service") { runs() && notes.isNotEmpty() }
    assertEquals(1, types()) // dataSync
    assertEquals("Fetching 1 file, 2.5 MB/s", title())
    val token = FakeBridge.token
    device.runOnMainSync { screen.finish() }
    until("the screen is still there") { screen.isDestroyed }
    Thread.sleep(2000)
    assertTrue("the service went with the screen", runs())
    assertTrue("the bridge went with the screen", (device.targetContext.applicationContext as MoteApp).bridgeAlive())
    FakeBridge.downloads = FakeBridge.NOTHING
    until("it stayed after the download") { !runs() && notes.isEmpty() }
    until("the bridge stayed") { !(device.targetContext.applicationContext as MoteApp).bridgeAlive() }
    open() // for what closes it after the test
    assertTrue(FakeBridge.token != token)
  }

  @Test fun stopStopsTheDownload() {
    fetching()
    home()
    until("no service") { runs() && notes.isNotEmpty() }
    FakeBridge.seen.clear()
    notes.single().notification.actions[0].actionIntent.send()
    until("the bridge was not told") { FakeBridge.seen.any { it.endsWith("/downloads/stop") } }
    until("stop did not end it") { !runs() }
    back()
  }
}
