package watch.mote.app

import android.app.NotificationManager
import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import watch.mote.core.Background
import watch.mote.core.Page
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

/** Android's service and notification are there while a film plays, and out of sight while a download goes on; no longer. */
@RunWith(AndroidJUnit4::class)
class WorkTest : OnScreen() {
  private val notes get() = device.targetContext.getSystemService(NotificationManager::class.java).activeNotifications.filter { it.id == WorkService.ONGOING }
  private fun service() = shell("dumpsys activity services watch.mote.app.debug/watch.mote.app.WorkService")
  private fun runs() = "isForeground=true" in service()
  private fun types() = Regex("types=0?x?([0-9a-fA-F]+)").find(service())?.groupValues?.get(1)?.toInt(16)
  private fun title() = notes.single().notification.extras.getString("android.title")
  private fun buttons() = notes.single().notification.actions.map { it.title.toString() }
  private fun button(name: String) = notes.single().notification.actions.single { it.title == name }.actionIntent.send()
  private val work get() = (device.targetContext.applicationContext as MoteApp).work

  /** What the app says to the page from now on. */
  private fun hears() {
    now("window.__said = []; import('${Page.ORIGIN}/js/host.js').then(m => m.channelFor(window, 'now').on('now', v => { window.__said.push(v.do) })); 0")
    until("nobody listens") { now("window.__said.length") == "0" }
    Thread.sleep(500)
  }

  // the page says once by itself, within five seconds, that it plays nothing
  @Before fun quiet() = Thread.sleep(6000)

  private fun home() {
    shell("input keyevent KEYCODE_HOME")
    until("the app stayed in front") { !screen.hasWindowFocus() }
  }
  private fun back() {
    device.targetContext.startActivity(Intent(device.targetContext, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    until("it did not come back") { screen.hasWindowFocus() }
  }
  private fun playing(yes: Boolean, held: Boolean = false) = assertEquals("null", later("import('${Page.ORIGIN}/js/host.js').then(m => m.channelFor(window, 'now').ask('now.state', { playing: $yes, at: 0, held: $held }))"))
  private fun fetching() {
    FakeBridge.downloads = """{"items":[{"files":[{"why":"keep","status":"fetching","down":2500000}]}]}"""
    FakeBridge.seen.clear()
    until("nobody asked for the downloads") { FakeBridge.seen.count { it.endsWith("/downloads") } > 1 }
  }

  @After fun nothingLeft() { WorkService.shown = null; FakeBridge.downloads = FakeBridge.NOTHING; FakeBridge.refusesStop = false; FakeBridge.stopTakes = 0; FakeBridge.answerTakes = 0 }

  @Test fun withNothingToDoThereIsNoService() {
    home()
    Thread.sleep(3000)
    assertFalse(runs())
    back()
  }

  @Test fun aFilmGoesOnAndIsStoppedInTheNotification() {
    hears()
    playing(true)
    // Android refuses the sound to a service that begins too late on the way out (outside.mjs leaves on a slow phone)
    until("no service in sight", 5) { runs() && notes.isNotEmpty() }
    assertEquals(2, types()) // mediaPlayback
    assertEquals("Playing", title())
    assertEquals(listOf("Pause", "Stop"), buttons())
    home()
    Thread.sleep(2000)
    assertTrue("the service went", runs())
    back()
    Thread.sleep(6000) // a look in sight
    assertTrue("the service went although it plays", runs())
    home()
    button("Stop")
    until("stop did not end it") { !runs() && notes.isEmpty() }
    assertEquals("\"leave,seen,leave,stop\"", now("window.__said.join()"))
    back()
    Thread.sleep(6000)
    assertFalse("it began again by itself", runs())
  }

  @Test fun aPauseIsPlayedOnFromTheNotification() {
    hears()
    playing(true)
    home()
    until("no service") { runs() && notes.isNotEmpty() }
    button("Pause")
    until("the page was not told") { "pause" in now("window.__said.join()") }
    playing(false, held = true)
    until("it says that it plays") { title() == "Paused" }
    assertEquals(listOf("Play", "Stop"), buttons())
    val clock = work.clock
    try {
      device.runOnMainSync { work.clock = { clock() + 9 * 60_000 } }
      Thread.sleep(17_000) // a look
      assertTrue("nine minutes are too long", runs())
      button("Play")
      until("the page was not told to play") { now("window.__said.join()") == "\"leave,pause,play\"" }
      playing(true)
      until("it says that it is paused") { title() == "Playing" }
      playing(false, held = true)
      device.runOnMainSync { work.clock = { clock() + 20 * 60_000 } }
      until("it stays for ever") { !runs() && notes.isEmpty() }
    } finally { work.clock = clock }
    back()
  }

  @Test fun stopInSightEndsWhatPlaysAndNotTheDownload() {
    fetching()
    playing(true)
    until("no service") { runs() && notes.isNotEmpty() }
    assertEquals("only what plays has one in sight", 2, types())
    FakeBridge.seen.clear()
    button("Stop")
    until("stop did not end it", 10) { !runs() && notes.isEmpty() }
    Thread.sleep(6000)
    assertFalse(runs())
    assertFalse("the download was stopped", FakeBridge.seen.any { it.endsWith("/downloads/stop") })
    playing(false, held = true)
    playing(true)
    until("the next film has none") { runs() && notes.isNotEmpty() }
    playing(false)
    until("it says that something plays, or can be played on", 5) { title() == "Nothing playing" }
    assertEquals(listOf("Stop"), buttons())
    until("it stayed after the film") { !runs() && notes.isEmpty() }
  }

  // of two notifications right after each other Android can lose the second
  @Test fun closingIsSaidAlsoRightAfterALook() {
    fetching()
    home()
    until("no service") { runs() && notes.isNotEmpty() }
    FakeBridge.answerTakes = 8000
    device.runOnMainSync { WorkService.show(work.state); work.stop() }
    Thread.sleep(2500)
    assertTrue("the service went before the bridge had its answer", runs())
    assertEquals("Closing", title())
    until("the service stayed") { !runs() && notes.isEmpty() }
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
    button("Stop")
    until("it stayed after stop") { now("document.hidden") == "true" }
    back()
    until("the page is still hidden after stop") { now("document.hidden") == "false" }
  }

  // Android ends an app whose service is stopped before it could show its notification
  @Test fun aGlanceAwayDoesNoHarm() {
    playing(true)
    for (i in 1..5) device.runOnMainSync { work.visible(screen, false); work.visible(screen, true); work.visible(screen, false); work.visible(screen, true) }
    Thread.sleep(3000)
    assertTrue("no service afterwards", runs())
    playing(false)
    until("a service stayed") { !runs() && notes.isEmpty() }
    for (i in 1..5) device.runOnMainSync { work.playing(true, 0); work.visible(screen, false); work.stop(); work.visible(screen, true) }
    Thread.sleep(3000)
    until("a service stayed after stop") { !runs() && notes.isEmpty() }
    assertTrue(loaded())
  }

  @Test fun aPageThatIsGonePlaysNothing() {
    playing(true)
    now("location.href = '/docs/'; 0")
    until("no documentation") { now("document.readyState + location.pathname") == "\"complete/docs/\"" }
    home()
    Thread.sleep(4000)
    assertFalse("it plays although its page is gone", runs())
    back()
  }

  @Test fun whatWasPressedJustBeforeLeavingCounts() {
    device.runOnMainSync { (device.targetContext.applicationContext as MoteApp).work.visible(screen, false) }
    Thread.sleep(500)
    FakeBridge.downloads = """{"items":[{"files":[{"why":"keep","status":"fetching","down":2500000}]}]}"""
    home()
    until("no service for the download") { runs() && notes.isNotEmpty() }
    back()
  }

  @Test fun thePageHearsThatItIsLeft() {
    hears()
    home()
    until("it was not said") { now("window.__said.join()") == "\"leave\"" }
    back()
    until("coming back was not said") { now("window.__said.join()") == "\"leave,seen\"" }
  }

  /** The user's stop with the screen gone and a bridge that takes its time to close; [look] while it does. */
  private fun stopped(says: (Background.State) -> Unit, look: () -> Unit) {
    fetching()
    home()
    until("no service") { runs() && notes.isNotEmpty() }
    FakeBridge.stopTakes = 8000
    FakeBridge.seen.clear()
    device.runOnMainSync { screen.finish() }
    until("the screen is still there") { screen.isDestroyed }
    // leaving made Mote look at the downloads: an answer that comes only now would show them once more, right before the stop.
    // After one more look the next is 15 s away.
    Thread.sleep(1000)
    FakeBridge.seen.clear()
    until("it looks no more") { FakeBridge.seen.any { it.endsWith("/downloads") } }
    Thread.sleep(1000)
    device.runOnMainSync { WorkService.shown = says }
    button("Stop")
    until("the bridge was not told") { FakeBridge.seen.any { it.endsWith("/downloads/stop") } }
    Thread.sleep(3000)
    assertTrue("the service went before the bridge had closed", runs())
    look()
    until("the service stayed") { !runs() && notes.isEmpty() }
    assertFalse((device.targetContext.applicationContext as MoteApp).bridgeAlive())
  }

  // the bridge saves while it closes: without the service Android could end the process in the middle of it
  @Test fun theServiceStaysUntilTheBridgeHasClosed() {
    val shown = CopyOnWriteArrayList<Background.State>()
    stopped({ shown += it }) {
      // Android can lose what comes right after it (WorkService)
      assertTrue("after stop: $shown", shown.isNotEmpty() && shown.all { it.kinds.isEmpty() })
      assertEquals("Closing", title())
    }
    open()
  }

  // its time for downloads may be used up just then: startForeground throws, as here
  @Test fun aStopWhoseNotificationAndroidRefusesIsStillTheUsers() {
    val all = device.targetContext.getSystemService(NotificationManager::class.java)
    fun ended() = all.activeNotifications.any { it.id == WorkService.ENDED }
    WorkService.forget(device.targetContext)
    until("an old word stayed") { !ended() }
    val refused = AtomicInteger()
    // only what comes after the stop: a look just before it still finds the download, and that Android refuses it then would be true
    stopped({ if (it.kinds.isEmpty()) { refused.incrementAndGet(); throw IllegalStateException("not now") } }) { assertTrue("nothing was refused", refused.get() > 0) }
    Thread.sleep(1000)
    assertFalse("it says that Android ended it", ended())
    open()
  }

  @Test fun aBridgeThatDoesNotStopFetchingIsClosed() {
    fetching()
    FakeBridge.refusesStop = true
    home()
    until("no service") { runs() && notes.isNotEmpty() }
    FakeBridge.seen.clear()
    button("Stop")
    until("the bridge stayed") { !(device.targetContext.applicationContext as MoteApp).bridgeAlive() }
    assertEquals("it asks twice", 2, FakeBridge.seen.count { it.endsWith("/downloads/stop") })
    until("the service stayed") { !runs() }
    back()
    until("nothing was said") { screen.getString(R.string.bridge_gone) in words() }
  }

  // Six seconds instead of Android's six hours: it ends an app whose service does not go then. Google's services fetch such values some minutes
  // after the emulator's start and replace all of them at once: then it is six hours again, also for a service that has begun. So they wait until the test is over.
  @Test fun whenAndroidsTimeIsUpItEndsAndSaysSo() {
    val time = "activity_manager data_sync_fgs_timeout_duration"
    fun holds() = assertEquals("the test's time was taken away", "6000", shell("device_config get $time").trim())
    shell("device_config set_sync_disabled_for_tests until_reboot")
    try {
      shell("device_config put $time 6000")
      fetching()
      home()
      until("no service") { runs() && notes.isNotEmpty() }
      FakeBridge.seen.clear()
      until("the service stayed") { holds(); !runs() }
      until("the bridge was not told") { FakeBridge.seen.any { it.endsWith("/downloads/stop") } }
      val all = device.targetContext.getSystemService(NotificationManager::class.java)
      until("nothing was said") { all.activeNotifications.any { it.id == WorkService.ENDED } }
      Thread.sleep(12_000) // Android looks once more some seconds later
      back()
      assertTrue(loaded())
    } finally {
      shell("device_config delete $time")
      shell("device_config set_sync_disabled_for_tests none")
    }
  }

  // Android has taken the service while Mote still waits for the bridge: leaving again needs a new one, not a wake lock alone
  @Test fun leavingAgainWhileTheLastEndGoesOnHasAService() {
    fetching()
    home()
    until("no service") { runs() && notes.isNotEmpty() }
    FakeBridge.answerTakes = 9000
    device.runOnMainSync { work.timeout(); WorkService.end() }
    until("the service stayed") { !runs() }
    back()
    playing(true)
    assertTrue("the last end is over already", work.serving)
    home()
    until("no service the second time", 5) { runs() && notes.isNotEmpty() }
    Thread.sleep(10_000)
    assertTrue("the end of the first took the second", runs())
    assertTrue("the film stopped with the download's end", work.playsOn())
    back()
  }

  // "stop everything" would hold the film as well (PlayTest has both with the real bridge)
  @Test fun aDownloadThatGetsNothingEndsWithoutTheFilm() {
    FakeBridge.downloads = """{"items":[{"files":[{"why":"keep","status":"fetching","down":0},{"why":"watching","status":"fetching","down":9}]}]}"""
    fun stops(how: String) = FakeBridge.seen.count { it.endsWith("/downloads/stop$how") }
    val spares = """{"except":"watched"}"""
    FakeBridge.seen.clear()
    until("nobody asked for the downloads") { FakeBridge.seen.count { it.endsWith("/downloads") } > 1 }
    playing(true)
    home()
    until("no service for both") { types() == 3 && notes.isNotEmpty() } // the film has one in sight already
    val clock = work.clock
    FakeBridge.refusesStop = true
    try {
      device.runOnMainSync { work.clock = { clock() + 31 * 60_000 }; work.playing(true, 1) }
      until("the download was not stopped, or not tried again after a refusal") { stops(spares) >= 2 } // a look on its way may be the second at once
      assertEquals("the film was held with it", 0, stops(""))
      FakeBridge.refusesStop = false
      until("it was given up") { FakeBridge.downloads == FakeBridge.NOTHING }
      val tries = stops(spares)
      Thread.sleep(17_000) // one look more
      assertEquals("again although it was done", tries, stops(spares))
      assertEquals("the film was held with it", 0, stops(""))
      assertTrue("the film's service went", runs())
      assertEquals("Playing", title())
      // the film ends as well: a file to keep that was watched does not go on without a service
      device.runOnMainSync { work.playing(false, 1); work.clock = { clock() + 33 * 60_000 } }
      until("the service stayed") { !runs() }
      assertEquals(1, stops(""))
      back()
    } finally { work.clock = clock }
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
    button("Stop")
    until("the bridge was not told") { FakeBridge.seen.any { it.endsWith("/downloads/stop") } }
    until("stop did not end it") { !runs() }
    back()
  }
}
