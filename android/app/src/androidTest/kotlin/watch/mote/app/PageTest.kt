package watch.mote.app

import android.app.ActivityManager
import android.content.Intent
import android.net.Uri
import android.webkit.WebSettings
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import watch.mote.core.Page

/** What only a real WebView can show: the page from the APK, what reaches it, what does not reach its frames, and loopback. */
@RunWith(AndroidJUnit4::class)
class PageTest : OnScreen() {
  @Test fun thePageKnowsTheBridge() {
    assertEquals(
      """"1 ${FakeBridge.port} ${FakeBridge.token} ${BuildConfig.CHANNEL} ${BuildConfig.VERSION_NAME} [save now]"""",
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
    assertTrue(FakeBridge.seen.toString(), "127.0.0.1:${FakeBridge.port} ${Page.ORIGIN} /${FakeBridge.token}/ping" in FakeBridge.seen)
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

  @Test fun aBridgeThatBreaksDownTakesThePageWithItAndWaitsForAPress() {
    val old = screen.web!!
    val token = FakeBridge.token
    val starts = FakeBridge.starts
    FakeBridge.breakDown()
    until("the page stayed") { screen.web == null }
    device.waitForIdleSync()
    assertFalse("the page is still on the screen", old.isAttachedToWindow)
    Thread.sleep(3000)
    assertEquals("it started by itself", starts, FakeBridge.starts)
    assertEquals(listOf(screen.getString(R.string.bridge_gone), screen.getString(R.string.start_again)), words())
    press(R.string.start_again)
    until("no page after start again") { loaded() }
    assertNotEquals(token, FakeBridge.token)
    assertEquals("\"${FakeBridge.token}\"", now("moteHost.token"))
  }

  @Test fun thereIsOneScreenAndAnIntentChangesNothing() {
    val web = screen.web
    val hostile = listOf("https://example.org/", "magnet:?xt=urn:btih:" + "a".repeat(40), "javascript:alert(1)", "${Page.HOME}#b=1.${FakeBridge.token}", "content://a/b")
    for (address in hostile) {
      val i = Intent(Intent.ACTION_VIEW, Uri.parse(address), device.targetContext, MainActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_MULTIPLE_TASK).putExtra(Intent.EXTRA_TEXT, address)
      device.targetContext.startActivity(i)
      Thread.sleep(700)
    }
    assertEquals(web, screen.web)
    assertEquals("\"${Page.HOME}\"", now("location.href"))
    val tasks = device.targetContext.getSystemService(ActivityManager::class.java).appTasks
    assertEquals(1, tasks.size)
    assertEquals(1, tasks[0].taskInfo.numActivities)
  }

  @Test fun theWebViewReachesNoFiles() {
    var open = listOf(true)
    var mixed = -1
    device.runOnMainSync { // no assertion in here: it would end the app
      val s = screen.web!!.settings
      open = listOf(s.allowFileAccess, s.allowContentAccess, s.supportMultipleWindows(), s.javaScriptCanOpenWindowsAutomatically)
      mixed = s.mixedContentMode
    }
    assertEquals(listOf(false, false, false, false), open)
    assertEquals(WebSettings.MIXED_CONTENT_NEVER_ALLOW, mixed)
    // no camera and no microphone before the step that asks the user for one
    assertEquals("\"none\"", later("navigator.mediaDevices.getUserMedia({ video: true }).then(() => 'camera', () => 'none')"))
  }

  @Test fun theLogNamesNoAddress() {
    later("fetch(`http://127.0.0.1:\${moteHost.port}/\${moteHost.token}/none`, { headers: { 'x-odd': '1' } }).then(() => 'answered')") // the WebView complains about this one
    now("console.error(`see http://127.0.0.1:\${moteHost.port}/\${moteHost.token}/log-probe`); 0")
    Thread.sleep(1000)
    val log = shell("logcat -d")
    assertTrue("nothing was logged, so this shows nothing", "see (address)" in log)
    assertFalse(FakeBridge.token in log)
    assertFalse("log-probe" in log)
  }

  @Test fun nothingLeadsThePageAway() {
    for (to in listOf("file:///system/etc/hosts", "http://127.0.0.1:${FakeBridge.port}/${FakeBridge.token}/ping", "about:blank", "blob:${Page.ORIGIN}/1", "data:text/html,a", "content://a/b", "${Page.HOME}js/app.js")) {
      now("location.href = '$to'; 0")
      Thread.sleep(1000)
      assertEquals(to, "\"${Page.HOME}\"", now("location.href"))
    }
  }
}
