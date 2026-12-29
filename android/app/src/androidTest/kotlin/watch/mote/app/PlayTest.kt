package watch.mote.app

import android.os.Bundle
import android.util.Base64
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import watch.mote.core.Background
import watch.mote.core.Page
import java.net.HttpURLConnection
import java.net.Socket
import java.net.URL
import java.security.MessageDigest

/** Made-up films from android/films.py, through the real bridge: do they play, and play on whatever the user does? android/playing.sh runs it. */
@RunWith(AndroidJUnit4::class)
class PlayTest : OnScreen() {
  private val bad = ArrayList<String>()
  private val routes = HashMap<String, String>()

  private fun say(line: String) = device.sendStatus(0, Bundle().apply { putString("stream", "\n$line") })

  /** One check: what it found, or how it failed. The others go on. */
  private fun check(what: String, of: () -> String): Boolean {
    val got = try { of() } catch (e: Throwable) {
      bad += what
      say("FAILED  $what: ${e.message?.take(300)}; the page: ${now("(document.querySelector('.theater') || document.body).innerText.slice(0, 700)")}; the video: ${now(VIDEO)}")
      shell("timeout 20 screencap -p /data/local/tmp/play-${bad.size}.png")
      return false
    }
    say("ok      $what: $got")
    return true
  }

  private fun fromRunner(path: String): ByteArray = Socket("10.0.2.2", 8081).use {
    it.getOutputStream().write("GET $path HTTP/1.0\r\n\r\n".toByteArray())
    val all = it.getInputStream().readBytes()
    all.copyOfRange(String(all, Charsets.ISO_8859_1).indexOf("\r\n\r\n") + 4, all.size)
  }

  private fun time() = now("document.querySelector('video')?.currentTime ?? -1").toDouble()

  private fun goesOn(): String {
    val from = time()
    val drawn = drawn()
    until("it stands still at $from") { time() > from + 1.5 }
    until("no new picture after $drawn, width ${now("document.querySelector('video').videoWidth")}", 10) { drawn() > drawn + 5 }
    return "$from to ${time()}, pictures $drawn to ${drawn()}"
  }

  /** Pictures on the screen so far; none without a width. */
  private fun drawn() = now("(v => v?.videoWidth ? v.getVideoPlaybackQuality().totalVideoFrames : 0)(document.querySelector('video'))").toInt()

  private fun play(ext: String, seconds: Long = 60) {
    open(ext)
    tap("document.querySelector('.row .go')")
    until("it does not play", seconds) { time() > 2 }
  }

  /** Opens a film as from a .torrent file. */
  private fun open(ext: String) {
    now("location.hash = '#/'; 0")
    Thread.sleep(500)
    val known = routes[ext]
    if (known != null) now("location.hash = '$known'; 0") else now(
      """(() => {
        const bytes = Uint8Array.from(atob('${Base64.encodeToString(fromRunner("/$ext.torrent"), Base64.NO_WRAP)}'), c => c.charCodeAt(0))
        const files = new DataTransfer()
        files.items.add(new File([bytes], 'film.torrent'))
        const input = document.querySelector('#file-input')
        input.files = files.files
        input.dispatchEvent(new Event('change'))
      })()""",
    )
    until("the torrent did not open") { now("/^#\\/t\\/[0-9a-f]{40}/.test(location.hash) && !!document.querySelector('.row .go')") == "true" }
    routes[ext] = now("location.hash").trim('"')
  }

  /** What the bridge says to a player, asked as the page would. */
  private fun answers(): String {
    val src = now("document.querySelector('video')?.src || ''").trim('"')
    if (src.isEmpty()) return "no address"
    return listOf(null, "bytes=0-99", "bytes=1000-", "bytes=99999999-").joinToString(" | ") { range ->
      val c = URL(src).openConnection() as HttpURLConnection
      c.setRequestProperty("Origin", Page.ORIGIN)
      if (range != null) c.setRequestProperty("Range", range)
      c.connectTimeout = 10_000
      c.readTimeout = 10_000
      try {
        "${range ?: "whole"}: ${c.responseCode} " + listOf("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Access-Control-Allow-Origin").joinToString { "$it=${c.getHeaderField(it)}" }
      } finally { c.disconnect() }
    }
  }

  @Test fun playing() {
    until("no bridge") { now("document.querySelector('#mode .mtext')?.textContent") == "\"bridge\"" }
    // a new installation: no torrent runs before the owner has chosen how they connect
    val gate = "`http://127.0.0.1:\${moteHost.port}/\${moteHost.token}/gate`"
    assertEquals("\"choose\"", later("fetch($gate).then(r => r.json()).then(g => g.why)"))
    assertEquals("\"direct\"", later("fetch($gate, { method: 'PUT', body: '{\"off\":true}' }).then(r => r.json()).then(g => g.way || g.error)"))
    for ((ext, type, codecs) in listOf(Triple("mp4", "video/mp4", "avc1.42C01E, mp4a.40.2"), Triple("webm", "video/webm", "vp8, opus"))) {
      check("$ext, without Mote") {
        val got = later(
          """new Promise(ok => {
            const v = document.createElement('video')
            v.src = URL.createObjectURL(new Blob([Uint8Array.from(atob('${Base64.encodeToString(fromRunner("/$ext"), Base64.NO_WRAP)}'), c => c.charCodeAt(0))], { type: '$type' }))
            v.style.cssText = 'position:fixed;inset:0;width:100%;z-index:2147483647'
            document.body.append(v)
            const said = v.play().then(() => 'started', e => e.name + ' ' + e.message)
            setTimeout(async () => {
              const can = await navigator.mediaCapabilities.decodingInfo({ type: 'file', video: { contentType: '$type; codecs="${codecs.substringBefore(',')}"', width: 320, height: 176, bitrate: 60000, framerate: 10 } }).then(i => 'supported ' + i.supported + ', smooth ' + i.smooth + ', hardware ' + i.powerEfficient, e => e.message)
              const out = [v.currentTime, v.error ? 'error ' + v.error.code + ' ' + v.error.message : 'no error', await said, 'canPlayType ' + (v.canPlayType('$type; codecs="$codecs"') || 'no'), 'capabilities: ' + can]
              v.remove()
              ok(out.join('; '))
            }, 6000)
          })""",
        ).trim('"')
        if ((got.substringBefore(';').toDoubleOrNull() ?: 0.0) < 2) throw AssertionError(got)
        got
      }
    }
    if (!check("mp4, in Mote") { play("mp4"); goesOn() }) say("        the bridge: ${answers()}")
    if (!check("webm, in Mote") { play("webm"); goesOn() }) say("        the bridge: ${answers()}")
    for ((what, out, back) in listOf(
      Triple("the screen is off for 12 s", "input keyevent KEYCODE_SLEEP", "input keyevent KEYCODE_WAKEUP"),
      Triple("another app is in front for 12 s", "input keyevent KEYCODE_HOME", "am start -n watch.mote.app.debug/watch.mote.app.MainActivity"),
    )) check(what) {
      now("document.querySelector('video').loop = true; document.querySelector('video').currentTime = 1; 0")
      val web = screen.web
      goesOn()
      val at = time()
      shell(out)
      Thread.sleep(2000)
      val service = shell("dumpsys activity services watch.mote.app.debug/watch.mote.app.WorkService").lines().filter { "isForeground" in it }.joinToString { it.trim() }
      if ("HOME" in out) { shell("cmd statusbar expand-notifications"); Thread.sleep(1500); shell("timeout 20 screencap -p /data/local/tmp/play-note.png"); shell("cmd statusbar collapse") }
      Thread.sleep(10_000)
      val off = time()
      shell(back)
      shell("wm dismiss-keyguard")
      until("it did not come back") { screen.hasWindowFocus() }
      assertEquals(web, screen.web)
      assertTrue("it stood still out of sight: $at to $off, $service", off - at > 9)
      "before $at, out of sight $off, paused ${now("document.querySelector('video').paused")}, $service; then ${goesOn()}"
    }
    tap("document.querySelector('.theater video')")
    Thread.sleep(700)
    shell("timeout 20 screencap -p /data/local/tmp/play-controls.png")
    if (now("document.querySelector('video').paused") == "true") now("document.querySelector('video').play(); 0")
    check("full screen") {
      now("""(() => { const b = document.createElement('button'); b.id = 'big'; b.style.cssText = 'position:absolute;left:25%;top:40%;width:50%;height:20%;z-index:9'
        b.onclick = () => document.querySelector('video').requestFullscreen(); document.querySelector('.theater').append(b) })()""")
      tap("document.querySelector('#big')")
      until("no full screen") { now("!!document.fullscreenElement") == "true" }
      Thread.sleep(1500)
      shell("timeout 20 screencap -p /data/local/tmp/play-full.png")
      val on = goesOn()
      shell("input keyevent KEYCODE_BACK")
      until("back did not leave it") { now("!!document.fullscreenElement") == "false" }
      now("document.querySelector('#big').remove(); 0")
      "it goes on $on; after back ${goesOn()}"
    }
    check("save, in Android's own dialog") { saved() }
    check("back leaves the player") {
      shell("input keyevent KEYCODE_BACK")
      until("it is still there") { now("document.querySelector('#theater').hidden") == "true" }
      now("location.hash")
    }
    check("AC-3 sound, converted") {
      val from = System.nanoTime()
      play("mkv", 200)
      until("the sound was not converted") { now("[...document.querySelectorAll('button')].some(b => b.textContent === 'audio fixed')") == "true" }
      "after ${(System.nanoTime() - from) / 1_000_000_000} s; " + goesOn()
    }
    check("subtitles from the plugin") { subtitles() }
    shell("timeout 20 screencap -p /data/local/tmp/play-subtitles.png")
    check("the phone is turned") {
      val web = screen.web
      val wide = "innerWidth > innerHeight"
      shell("settings put system accelerometer_rotation 0")
      shell("settings put system user_rotation 1")
      until("the page did not turn") { now(wide) == "true" }
      assertEquals(web, screen.web)
      val on = goesOn()
      shell("timeout 20 screencap -p /data/local/tmp/play-wide.png")
      shell("settings put system user_rotation 0")
      until("the page did not turn back") { now(wide) == "false" }
      on
    }
    check("a download that gets nothing ends, and the film beside it goes on") { held() }
    assertEquals(emptyList<String>(), bad)
  }

  /** The bridge's list: "<why> <status> <have> <length>" of a torrent's only file, by the start of its name. */
  private fun listed(name: String) =
    later("fetch(`http://127.0.0.1:\${moteHost.port}/\${moteHost.token}/downloads`).then(r => r.json()).then(d => d.items.filter(t => t.name.startsWith('$name')).map(t => t.files[0]).map(f => [f.why, f.status, f.have, f.length].join(' ')).join())").trim('"')

  // The real bridge's "stop everything" holds what is watched as well: the film would run empty. The clock is Mote's own, moved on by half an hour.
  private fun held(): String {
    val work = (device.targetContext.applicationContext as MoteApp).work
    open("lost")
    val hash = routes["lost"]!!.substringAfterLast('/')
    later("import('${Page.ORIGIN}/js/bridge.js').then(m => m.setMode('$hash', 0, 'keep')).then(() => 1)")
    until("nothing is to be kept: ${listed("Fifth")}") { listed("Fifth").startsWith("keep ") }
    play("slow")
    until("the app has not seen the download") { work.state.doing.fetching.files > 0 }
    val clock = work.clock
    shell("input keyevent KEYCODE_SLEEP")
    try {
      until("no service", 10) { Background.Kind.DOWNLOAD in work.state.kinds && "isForeground=true" in shell("dumpsys activity services watch.mote.app.debug/watch.mote.app.WorkService") }
      val at = time()
      device.runOnMainSync { work.clock = { clock() + 31 * 60_000 }; work.playing(true, at.toLong() + 1) }
      until("the download goes on: ${listed("Fifth")}") { " paused " in listed("Fifth") }
      val first = listed("Sixth")
      Thread.sleep(45_000)
      val later = listed("Sixth")
      val off = time()
      val have = { s: String -> s.split(' ')[2].toLong() }
      assertTrue("the film was held, too: $first, then $later", first.startsWith("watching ") && " paused " !in later && have(later) > have(first) + 5_000_000)
      assertTrue("the film stood still: $at to $off", off - at > 40)
      return "$at to $off; the film: $first, then $later"
    } finally {
      work.clock = clock
      shell("input keyevent KEYCODE_WAKEUP")
      shell("wm dismiss-keyguard")
      until("it did not come back") { screen.hasWindowFocus() }
    }
  }

  private fun node(text: String): AccessibilityNodeInfo? =
    device.uiAutomation.rootInActiveWindow?.findAccessibilityNodeInfosByText(text)?.firstOrNull { it.isClickable && it.isEnabled && it.text?.toString().equals(text, true) }

  private fun saved(): String {
    val webm = fromRunner("/webm")
    val download = "[...document.querySelectorAll('.theater button')].find(b => b.getAttribute('aria-label') === 'Download')"
    tap(download)
    until("no dialog of Android") { node("Save") != null }
    shell("timeout 20 screencap -p /data/local/tmp/play-place.png")
    shell("input keyevent KEYCODE_BACK")
    until("the dialog stayed") { screen.hasWindowFocus() }
    Thread.sleep(500)
    tap(download)
    until("no dialog of Android the second time") { node("Save") != null }
    node("Save")!!.performAction(AccessibilityNodeInfo.ACTION_CLICK)
    until("the page did not say that it is saved") { now("document.body.innerText.includes('Saved ')") == "true" }
    shell("timeout 20 screencap -p /data/local/tmp/play-saved.png")
    val listed = shell("find /sdcard/Download -name Other* -type f").trim() // not the bridge's own cache
    assertEquals("one file: $listed", 1, listed.lines().size)
    val sum = MessageDigest.getInstance("SHA-256").digest(webm).joinToString("") { "%02x".format(it) }
    val got = shell("sha256sum $listed")
    assertTrue("listed: $listed; other bytes: $got, wanted $sum", sum in got)
    return "$listed, ${webm.size} bytes, the same"
  }

  private fun subtitles(): String {
    install("subtitles", listOf("plugin.json", "main.js", "lib/lang.js", "lib/terms.js", "lib/rank.js", "lib/providers.js", "lib/remember.js", "lib/queue.js", "lib/panel.js", "README.md")) { it }
    // the subtitle sites, answered here: what the bridge would bring from them
    now(
      """(() => {
        const real = window.fetch
        window.__asked = []
        const answers = {
          'v3-cinemeta.strem.io': JSON.stringify({ metas: [{ id: 'tt0000001', name: 'Other Film', releaseInfo: '2021' }] }),
          'opensubtitles-v3.strem.io': JSON.stringify({ subtitles: [{ id: '1', lang: 'eng', url: 'https://subs5.strem.io/en/made-up', subtitleFileName: 'made-up.srt', movieReleaseName: 'Other.Film.2021' }] }),
          'subs5.strem.io': '1\n00:00:00,000 --> 00:00:39,000\nMade-up words\n'
        }
        window.fetch = (url, init) => {
          if (!String(url).endsWith('/fetch')) return real(url, init)
          const to = JSON.parse(init.body).url
          window.__asked.push(to)
          return Promise.resolve(new Response(answers[new URL(to).hostname] ?? '', { headers: { 'x-mote-status': '200', 'x-mote-url': to, 'x-mote-content-type': 'text/plain' } }))
        }
      })()""",
    )
    play("webm")
    val button = "[...document.querySelectorAll('button')].find(b => b.title.startsWith('subtitles ('))"
    until("no subtitles button") { now("!!$button") == "true" }
    tap(button)
    val use = "[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'use')"
    until("the plugin found nothing") { now("!!$use") == "true" }
    tap(use)
    until("no words on the film") {
      now("[...(document.querySelector('video')?.textTracks || [])].some(t => t.mode === 'showing' && [...(t.activeCues || [])].some(c => c.text.includes('Made-up words')))") == "true"
    }
    tap("[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'close')")
    return "asked ${now("window.__asked.length")} times; ${goesOn()}"
  }

  private companion object {
    const val VIDEO = "(v => v && [v.currentTime, 'paused ' + v.paused, 'ready ' + v.readyState, v.error ? 'error ' + v.error.code + ' ' + v.error.message : 'no error'].join('; '))(document.querySelector('video'))"
  }
}
