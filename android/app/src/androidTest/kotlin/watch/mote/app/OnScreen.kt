package watch.mote.app

import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.provider.MediaStore
import android.util.Base64
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Before
import watch.mote.core.Page
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.zip.CRC32
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** What a test needs to look at the app's screen and into its page. */
abstract class Screen {
  protected val device = InstrumentationRegistry.getInstrumentation()
  protected lateinit var screen: MainActivity

  protected fun until(why: String, seconds: Long = 60, ok: () -> Boolean) {
    val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(seconds)
    while (!ok()) {
      if (System.nanoTime() > end) throw AssertionError(why)
      Thread.sleep(100)
    }
  }

  /** The real bridge of a new installation starts no torrent, and the page opens none, before it is chosen how they connect. */
  protected fun goOnWithout() {
    val way = later("fetch(`http://127.0.0.1:\${moteHost.port}/\${moteHost.token}/gate`, { method: 'PUT', body: '{\"off\":true}' }).then(r => r.json()).then(g => g.way || g.error)")
    if (way != "\"direct\"") throw AssertionError("the choice was not taken: $way")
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

  protected fun loaded() = screen.web != null && now("document.readyState + location.href") == "\"complete${Page.HOME}\""

  private fun views(): List<TextView> {
    val out = ArrayList<TextView>()
    fun walk(v: View) { if (v is TextView) out += v; if (v is ViewGroup) for (i in 0 until v.childCount) walk(v.getChildAt(i)) }
    walk(screen.findViewById(android.R.id.content))
    return out
  }

  /** The app's own words on the screen, beside the page's. */
  protected fun words(): List<String> {
    var out = emptyList<String>()
    device.runOnMainSync { out = views().map { it.text.toString() } }
    return out
  }

  protected fun press(text: Int) = device.runOnMainSync { views().first { it.text == screen.getString(text) }.performClick() }

  /** As the shell user of adb. */
  protected fun shell(command: String): String =
    ParcelFileDescriptor.AutoCloseInputStream(device.uiAutomation.executeShellCommand(command)).bufferedReader().use { it.readText() }

  /**
   * A finger on the middle of an element (an expression): only then does the WebView count the press as the user's. Scrolled to and measured in
   * one go, until it holds still inside the page: a list drawn anew may have moved it, and a finger lands where it was, or beside the screen.
   */
  protected fun tap(element: String) {
    val at = """(e => {
      if (!e) return 'no such element'
      e.scrollIntoView({ block: 'center', behavior: 'instant' })
      const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2
      return (x > 0 && y > 0 && x < innerWidth && y < innerHeight ? 'at ' : 'outside ') + x * devicePixelRatio + ' ' + y * devicePixelRatio
    })($element)"""
    var last = ""
    until("$element holds no place to tap inside the page") {
      val before = last
      last = now(at).trim('"')
      last.startsWith("at ") && last == before
    }
    val (x, y) = last.removePrefix("at ").split(' ').map(String::toFloat)
    val corner = IntArray(2)
    device.runOnMainSync { screen.web!!.getLocationOnScreen(corner) }
    val start = SystemClock.uptimeMillis()
    for ((action, time) in listOf(MotionEvent.ACTION_DOWN to start, MotionEvent.ACTION_UP to start + 60)) {
      val e = MotionEvent.obtain(start, time, action, corner[0] + x, corner[1] + y, 0)
      device.sendPointerSync(e)
      e.recycle()
    }
  }

  /** What a script in a new frame posts to the page. */
  protected fun frame(attributes: String) = later(
    """new Promise(ok => {
      addEventListener('message', ev => ok(ev.data), { once: true })
      const f = document.createElement('iframe')
      Object.assign(f, { $attributes })
      document.body.append(f)
    })""",
  )

  /** A file that a content provider answers for, gone again after the test's look at it. */
  protected fun file(bytes: ByteArray, look: (Uri) -> Unit) {
    val resolver = device.targetContext.contentResolver
    val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, ContentValues().apply { put(MediaStore.Downloads.DISPLAY_NAME, "mote-test-${System.nanoTime()}.bin") })!!
    resolver.openOutputStream(uri)!!.use { it.write(bytes) }
    try { look(uri); Thread.sleep(1500) } finally { resolver.delete(uri, null, null) }
  }

  /** A plugin of test/fixtures/android, added as a user does it: the zip, then the question. */
  protected fun install(folder: String, names: List<String>, edit: (String) -> String) {
    val zip = ByteArrayOutputStream()
    ZipOutputStream(zip).use { z ->
      for (name in names) {
        val bytes = edit(device.context.assets.open("$folder/$name").reader().use { it.readText() }).toByteArray()
        // stored: only then does Java write the sizes where Mote wants them, before the file
        z.putNextEntry(ZipEntry(name).apply { method = ZipEntry.STORED; size = bytes.size.toLong(); crc = CRC32().apply { update(bytes) }.value })
        z.write(bytes)
        z.closeEntry()
      }
    }
    now("location.hash = '#/settings/plugins'; 0")
    until("no place to add a plugin") { now("!!document.querySelector('input[type=file][accept^=\".zip\"]')") == "true" }
    now(
      """(() => {
        const bytes = Uint8Array.from(atob('${Base64.encodeToString(zip.toByteArray(), Base64.NO_WRAP)}'), c => c.charCodeAt(0))
        const files = new DataTransfer()
        files.items.add(new File([bytes], 'plugin.zip', { type: 'application/zip' }))
        const input = document.querySelector('input[type=file][accept^=".zip"]')
        input.files = files.files
        input.dispatchEvent(new Event('change'))
      })()""",
    )
    try {
      until("no question before the install") { now("!!document.querySelector('#pin-go')") == "true" }
    } catch (e: AssertionError) {
      throw AssertionError(e.message + "; the page says: " + now("document.body.innerText.slice(-600)"))
    }
    now("document.querySelector('#pin-go').click()")
    until("the plugin was not installed") { now("!document.querySelector('#pin-go')") == "true" }
    Thread.sleep(2000)
  }
}

/** A test with the app's screen open and its page loaded. */
abstract class OnScreen : Screen() {
  @Before fun open() {
    screen = device.startActivitySync(Intent(device.targetContext, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
    until("the page did not load") { loaded() }
  }

  @After fun close() {
    device.runOnMainSync { screen.finish() }
    device.waitForIdleSync()
  }
}
