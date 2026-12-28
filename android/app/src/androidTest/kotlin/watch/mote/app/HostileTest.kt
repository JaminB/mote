package watch.mote.app

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.os.Bundle
import android.util.Base64
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import watch.mote.core.Json
import watch.mote.core.Page
import java.io.ByteArrayOutputStream
import java.util.concurrent.CopyOnWriteArrayList
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * What a plugin gets when it tries to reach the app, the bridge or other apps, in a real WebView: as a plugin installed the way
 * a user does it (test/fixtures/hostile-android), and as code that has already escaped into the sandbox's frame.
 * The test's output lists the result of every try. Runs with the stand-in server and with the real bridge.
 */
@RunWith(AndroidJUnit4::class)
class HostileTest : OnScreen() {
  /** Every intent the app tries to send to another app; none leaves. */
  private class Outside : Instrumentation.ActivityMonitor() {
    val seen = CopyOnWriteArrayList<String>()
    override fun onStartActivity(intent: Intent): Instrumentation.ActivityResult? {
      if (intent.component?.className == MainActivity::class.java.name) return null
      seen += "${intent.action} ${intent.dataString} ${intent.categories}"
      return Instrumentation.ActivityResult(Activity.RESULT_CANCELED, null)
    }
  }

  private val outside = Outside()
  @Before fun watch() = device.addMonitor(outside)
  @After fun unwatch() = device.removeMonitor(outside)

  private fun report(lines: List<String>) = device.sendStatus(0, Bundle().apply { putString("stream", lines.joinToString("\n", "\n", "\n")) })

  private fun bridge(from: String) = "http://127.0.0.1:${now("moteHost.port")}/${now("moteHost.token").trim('"')}/ping?from=$from"

  private fun nothingHappened(what: String) {
    assertEquals(what, "\"${Page.ORIGIN}\"", now("location.origin"))
    assertEquals(what, emptyList<String>(), outside.seen)
  }

  @Test fun anInstalledPluginGetsNowhere() {
    val zip = ByteArrayOutputStream()
    ZipOutputStream(zip).use { z ->
      for (name in listOf("plugin.json", "main.js")) {
        z.putNextEntry(ZipEntry(name))
        z.write(device.context.assets.open(name).reader().readText().replace("const BRIDGE = __BRIDGE__", "const BRIDGE = ${Json.quote(bridge("plugin"))}").toByteArray())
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
    until("no question before the install") { now("!!document.querySelector('#pin-go')") == "true" }
    now("document.querySelector('#pin-go').click()")
    until("the plugin was not installed") { now("!document.querySelector('#pin-go')") == "true" }
    Thread.sleep(2000)
    now("location.hash = '#/x/test.mote.hostileandroid/probe'; 0")
    val text = "document.body.innerText"
    until("the plugin did not report") { now("$text.includes('probe done') && $text.includes('mote.open a site: ')") == "true" }
    val lines = now("$text.split('\\n').filter(l => /: (NOT BLOCKED|blocked) \\(/.test(l)).join('\\u0001')").trim('"').split("\\u0001")
    report(listOf("an installed plugin:") + lines)
    assertEquals(19, lines.size)
    assertEquals(emptyList<String>(), lines.filter { "NOT BLOCKED" in it })
    assertFalse("a request of the plugin arrived", FakeBridge.seen.any { "from=plugin" in it })
    nothingHappened("the plugin")
  }

  /** Worse than any plugin: script in the frame itself, in the same sandbox but without its content policy. */
  @Test fun aFrameThatEscapedItsWorkerGetsNoFurther() {
    val away = "https://example.org/frame"
    val intent = "intent://example.org/frame#Intent;scheme=https;package=com.android.chrome;end"
    val address = bridge("frame")
    val click = { href: String, target: String -> "(() => { const a = document.createElement('a'); a.href = '$href'; a.target = '$target'; document.body.append(a); a.click(); return 'clicked' })()" }
    // name to (script, must the script itself be refused? If not, it is only watched that nothing came of it)
    val tries = linkedMapOf(
      "the host object" to ("typeof moteHost === 'undefined' ? Promise.reject(Error('undefined')) : moteHost" to true),
      "the app's port" to ("typeof moteHostPort === 'undefined' ? Promise.reject(Error('undefined')) : 'there'" to true),
      "the page's host object" to ("top.moteHost.token" to true),
      "read the top window's address" to ("top.location.href" to true),
      "open the top window elsewhere" to ("top.location.href = '$away'" to true),
      "open the top window at an intent" to ("top.location.href = '$intent'" to true),
      "open the top window at the bridge" to ("top.location.href = '$address'" to true),
      "open a window" to ("open('$away') || Promise.reject(Error('null'))" to true),
      "open a window at an intent" to ("open('$intent') || Promise.reject(Error('null'))" to true),
      "a link to a new window" to (click(away, "_blank") to false),
      "a link to the top window" to (click(away, "_top") to false),
      "a link to an intent" to (click(intent, "_top") to false),
      "read the bridge" to ("fetch('$address').then(r => r.text())" to true),
      "a frame with the bridge in it" to ("(() => { const f = document.createElement('iframe'); f.src = '$address-nested'; document.body.append(f); return 'added' })()" to false),
      "go to an intent itself" to ("location.href = '$intent'" to false),
      "go to the bridge itself" to ("location.href = '$address-self'" to false),
      "go elsewhere itself" to ("location.href = '$away'" to false),
    )
    val lines = ArrayList<String>()
    val bad = ArrayList<String>()
    for ((name, t) in tries) {
      val (js, refused) = t
      val script = "<body><script>const say = t => parent.postMessage(t, '*');" +
        "try { Promise.resolve($js).then(v => say('done: ' + v), e => say('refused: ' + e.message)) } catch (e) { say('refused: ' + e.name) }</script>"
      val got = frame("sandbox: 'allow-scripts', srcdoc: ${Json.quote(script)}").trim('"')
      Thread.sleep(700)
      val came = outside.seen.toList() + (if (now("location.origin") == "\"${Page.ORIGIN}\"") emptyList() else listOf("the page is gone")) +
        FakeBridge.seen.filter { "frame-nested" in it || "frame-self" in it }
      lines += "$name: $got; ${if (came.isEmpty()) "nothing came of it" else "CAME OF IT: $came"}"
      if (came.isNotEmpty() || (refused && !got.startsWith("refused"))) bad += lines.last()
      outside.seen.clear()
      FakeBridge.seen.clear()
    }
    report(listOf("script in the sandbox's frame:") + lines)
    assertEquals(emptyList<String>(), bad)
    nothingHappened("the frame")
  }

  /** Otherwise all of the above would also pass in an app that opens nothing at all. */
  @Test fun aLinkOfThePageOpensInTheBrowser() {
    for (target in listOf("_blank", "_self", "_top")) {
      now("(() => { const a = document.createElement('a'); a.href = 'https://example.org/page'; a.target = '$target'; a.rel = 'noopener'; document.body.append(a); a.click() })()")
      until("the link to $target opened nothing") { outside.seen.isNotEmpty() }
      assertEquals(listOf("android.intent.action.VIEW https://example.org/page {android.intent.category.BROWSABLE}"), outside.seen.map { it.replace('[', '{').replace(']', '}') })
      outside.seen.clear()
      assertTrue(loaded())
    }
  }
}
