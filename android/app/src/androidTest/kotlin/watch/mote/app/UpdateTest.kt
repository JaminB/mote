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

  @Test fun before() {
    assertEquals("null", library("return m.get('$hash') ?? null"))
    library("m.upsert('$hash', { n: 'Made-up.Film.2020.mp4', size: 5 }); m.setPref('autonext', 0); await m.flush(); return 1")
    Thread.sleep(10_000) // the WebView writes to disk some seconds later
  }

  @Test fun after() = assertEquals("\"Made-up.Film.2020.mp4 0\"", library("const e = m.get('$hash'); return e ? e.n + ' ' + m.pref('autonext') : 'gone'"))
}
