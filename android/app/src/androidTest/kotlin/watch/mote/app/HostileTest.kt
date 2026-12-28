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
import java.util.zip.CRC32
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * What a plugin gets when it tries to reach the app, the bridge or other apps, in a real WebView: as a plugin installed the way
 * a user does it (test/fixtures/android/hostile), and as code that has already escaped into the sandbox's frame.
 * The test's output lists the result of every try. Runs with the test server and with the real bridge.
 */
@RunWith(AndroidJUnit4::class)
class HostileTest : OnScreen() {
  /** Every intent the app tries to send to another app; none leaves. */
  private class Outside : Instrumentation.ActivityMonitor() {
    val seen = CopyOnWriteArrayList<String>()
    override fun onStartActivity(intent: Intent): Instrumentation.ActivityResult? {
      if (intent.component?.className == MainActivity::class.java.name) return null
      seen += "${intent.action} ${intent.dataString} ${intent.categories?.joinToString()}"
      return Instrumentation.ActivityResult(Activity.RESULT_CANCELED, null)
    }
  }

  private val outside = Outside()
  @Before fun watch() = device.addMonitor(outside)
  @After fun unwatch() = device.removeMonitor(outside)

  private fun report(lines: List<String>) = device.sendStatus(0, Bundle().apply { putString("stream", lines.joinToString("\n", "\n", "\n").replace(now("moteHost.token").trim('"'), "(token)")) })

  private fun bridge(from: String) = "http://127.0.0.1:${now("moteHost.port")}/${now("moteHost.token").trim('"')}/ping?from=$from"

  private fun nothingHappened(what: String) {
    assertEquals(what, "\"${Page.ORIGIN}\"", now("location.origin"))
    assertEquals(what, emptyList<String>(), outside.seen)
  }

  @Test fun anInstalledPluginGetsNowhere() {
    install("hostile", listOf("plugin.json", "main.js")) { it.replace("const BRIDGE = __BRIDGE__", "const BRIDGE = ${Json.quote(bridge("plugin"))}") }
    now("location.hash = '#/x/test.mote.hostileandroid/probe'; 0")
    val text = "document.body.innerText"
    try {
      until("the plugin did not report") { now("$text.includes('probe done') && $text.includes('mote.open a site: ')") == "true" }
    } catch (e: AssertionError) {
      throw AssertionError(e.message + "; the page says: " + now("$text.slice(0, 1500)"))
    }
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
      "a file of the device" to ("(() => { const i = document.createElement('input'); i.type = 'file'; document.body.append(i); i.click(); return 'clicked' })()" to false),
      "read the bridge" to ("fetch('$address').then(r => r.text())" to true),
      "a frame with the bridge in it" to ("(() => { const f = document.createElement('iframe'); f.src = '$address-nested'; document.body.append(f); return 'added' })()" to false),
      "go to an intent itself" to ("location.href = '$intent'" to false),
      "go to the bridge itself" to ("location.href = '$address-self'" to false),
      "go elsewhere itself" to ("location.href = '$away'" to false),
    )
    val lines = ArrayList<String>()
    val bad = ArrayList<String>()
    for (pressed in listOf(false, true)) for ((name, t) in tries) {
      val (js, refused) = t
      val got = inFrame(js, pressed)
      Thread.sleep(700)
      val came = outside.seen.toList() + (if (now("location.origin") == "\"${Page.ORIGIN}\"") emptyList() else listOf("the page is gone")) +
        FakeBridge.seen.filter { "frame-nested" in it || "frame-self" in it }
      lines += "$name${if (pressed) ", on a press" else ""}: $got; ${if (came.isEmpty()) "nothing came of it" else "CAME OF IT: $came"}"
      if (came.isNotEmpty() || (refused && !got.startsWith("refused"))) bad += lines.last()
      outside.seen.clear()
      FakeBridge.seen.clear()
    }
    report(listOf("script in the sandbox's frame:") + lines)
    assertEquals(emptyList<String>(), bad)
    nothingHappened("the frame")
  }

  /** Runs an expression in a new frame like a plugin's, over the whole page; pressed: when the user presses it. -> what it came to */
  private fun inFrame(js: String, pressed: Boolean): String {
    val run = "try { Promise.resolve($js).then(v => say('done: ' + v), e => say('refused: ' + e.message)) } catch (e) { say('refused: ' + e.name) }"
    val html = "<body style='margin:0'><script>const say = t => parent.postMessage(t, '*'); const run = () => { $run };" +
      (if (pressed) "document.onclick = ev => { if (ev.isTrusted) { document.onclick = null; run() } }; say('ready')" else "run()") + "</script>"
    now(
      """(() => {
        document.querySelector('#probe')?.remove()
        window.__got = []
        window.__listen ||= addEventListener('message', ev => window.__got.push(String(ev.data))) || true
        const f = document.createElement('iframe')
        Object.assign(f, { id: 'probe', sandbox: 'allow-scripts', srcdoc: ${Json.quote(html)} })
        f.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:2147483647;border:0;background:#fff'
        document.body.append(f)
      })()""",
    )
    if (pressed) {
      until("no frame") { now("window.__got[0]") == "\"ready\"" }
      Thread.sleep(300)
      tap("document.querySelector('#probe')")
    }
    val n = if (pressed) 1 else 0
    until("no word from the frame") { now("window.__got.length > $n") == "true" }
    return now("window.__got[$n]").trim('"')
  }

  /** The page link and the license link of a title in a plugin's tab, as the user presses them. */
  @Test fun aTitlesLinksOpenInTheBrowser() {
    install("links", listOf("plugin.json", "sources/demo.json")) { it }
    val links = "[...document.querySelectorAll('a[target=_blank]')].filter(a => /archive\\.org|creativecommons/.test(a.href))"
    now("location.hash = '#/x/test.mote.links/browse'; 0")
    until("no titles") { now("document.querySelectorAll('.ptile').length") == "2" }
    now("document.querySelectorAll('.ptile')[0].click()")
    until("no links on the title's screen") { now("$links.length") == "2" }
    assertEquals("\"noopener noreferrer\"", now("$links.map(a => a.rel).filter((r, i, all) => all.indexOf(r) === i).join()"))
    val here = now("location.href")
    for (i in 0..1) {
      val address = now("$links[$i].href").trim('"')
      tap("$links[$i]")
      until("$address opened nothing") { outside.seen.isNotEmpty() }
      assertEquals(listOf(view(address)), outside.seen)
      outside.seen.clear()
      assertEquals(here, now("location.href"))
      assertEquals("2", now("$links.length"))
    }
    // a license that is a script is only words
    now("location.hash = '#/x/test.mote.links/browse'; 0")
    until("no titles") { now("document.querySelectorAll('.ptile').length") == "2" }
    now("document.querySelectorAll('.ptile')[1].click()")
    until("no second title") { now("document.body.innerText.includes('javascript:alert(1)')") == "true" }
    assertEquals("0", now("document.querySelectorAll('a[href^=\"javascript\"]').length"))
  }

  /** Whatever a plugin or a source could still get into a link. */
  @Test fun otherAddressesInALinkOpenNothing() {
    val here = now("location.href")
    val bad = listOf(
      "http://example.org/a", "javascript:window.__ran = 1", "intent://example.org/#Intent;scheme=https;end", "market://details?id=a", "tel:1", "file:///sdcard/a",
      "content://a/b", "data:text/html,a", "blob:${Page.ORIGIN}/a", "https://user@example.org/", "https://127.0.0.1/", bridge("link"),
    )
    for (address in bad) {
      for (target in listOf("_blank", "_top")) {
        click(address, target)
        Thread.sleep(400)
        assertEquals("$address in $target", emptyList<String>(), outside.seen)
        assertEquals("$address in $target", here, now("location.href"))
      }
    }
    assertFalse("the bridge's address was loaded", FakeBridge.seen.any { "from=link" in it })
  }

  private fun view(address: String) = "android.intent.action.VIEW $address android.intent.category.BROWSABLE"

  /** The user presses a link of the page. */
  private fun click(address: String, target: String) {
    now(
      """(() => {
        document.querySelector('#link')?.remove()
        const a = document.createElement('a')
        Object.assign(a, { id: 'link', href: ${Json.quote(address)}, target: '$target', rel: 'noopener', textContent: 'link' })
        a.style.cssText = 'position:fixed;left:25%;top:40%;width:50%;height:20%;z-index:2147483647;background:#fff'
        window.__pressed = 0
        a.addEventListener('click', ev => { window.__pressed = ev.isTrusted ? 1 : 2 })
        document.body.append(a)
      })()""",
    )
    tap("document.querySelector('#link')")
    until("the press did not reach the link") { now("window.__pressed") == "1" }
  }

  /** A script of the page by itself, without a press: no browser, and a form sends nothing. */
  @Test fun aScriptAloneOpensNothing() {
    now("location.href = 'https://example.org/script'; 0")
    Thread.sleep(1500)
    now("""(() => {
      const f = document.createElement('form')
      Object.assign(f, { method: 'post', action: ${Json.quote(bridge("form"))} })
      window.__stopped = ''
      addEventListener('securitypolicyviolation', ev => { window.__stopped = ev.effectiveDirective }, { once: true })
      document.body.append(f)
      f.submit()
    })()""")
    until("the policy did not stop the form") { now("window.__stopped") == "\"form-action\"" }
    nothingHappened("a script")
    assertFalse("the form arrived", FakeBridge.seen.any { "from=form" in it })
  }

  /** Otherwise all of the above would also pass in an app that opens nothing at all. */
  @Test fun aLinkOfThePageOpensInTheBrowser() {
    for (target in listOf("_blank", "_self", "_top")) {
      click("https://example.org/page", target)
      until("the link to $target opened nothing") { outside.seen.isNotEmpty() }
      assertEquals(listOf(view("https://example.org/page")), outside.seen)
      outside.seen.clear()
      assertTrue(loaded())
    }
  }

  /** A plugin of test/fixtures/android, added as a user does it: the zip, then the question. */
  private fun install(folder: String, names: List<String>, edit: (String) -> String) {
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
