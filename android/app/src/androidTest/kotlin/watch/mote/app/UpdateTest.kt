package watch.mote.app

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import watch.mote.core.Page

/** emulator.sh runs [before], installs another build over this one, then runs [after]. */
@RunWith(AndroidJUnit4::class)
class UpdateTest : OnScreen() {
  private val hash = "c".repeat(40)
  private fun library(js: String) = later("import('${Page.ORIGIN}/js/library.js').then(async m => { $js })")

  private val there = "\"Made-up.Film.2020.mp4 0\""
  private fun look() = library("const e = m.get('$hash'); return e ? e.n + ' ' + m.pref('autonext') : 'gone'")

  @Test fun before() {
    // written again until it stays: the page reads its library after it has loaded, and forgets what was put in before
    until("the library does not take it") {
      library("m.upsert('$hash', { n: 'Made-up.Film.2020.mp4', size: 5 }); m.setPref('autonext', 0); await m.flush(); return 1")
      Thread.sleep(3000)
      look() == there
    }
    Thread.sleep(10_000) // the WebView writes to disk some seconds later
  }

  @Test fun after() {
    var last = ""
    val end = System.nanoTime() + 30_000_000_000
    while (System.nanoTime() < end) { last = look(); if (last == there) break; Thread.sleep(300) } // the page may still be reading
    assertEquals(there, last)
  }
}
