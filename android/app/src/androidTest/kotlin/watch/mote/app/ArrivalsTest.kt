package watch.mote.app

import android.content.Intent
import android.net.Uri
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import watch.mote.core.Page
import java.io.ByteArrayOutputStream
import java.util.zip.GZIPOutputStream

/** Links, text and files from other apps, as the system hands them over; the page is Mote's own. */
@RunWith(AndroidJUnit4::class)
class ArrivalsTest : OnScreen() {
  private val hash = "c".repeat(40)

  private fun give(intent: Intent) {
    device.runOnMainSync { device.callActivityOnNewIntent(screen, intent) }
  }

  private fun opened(hash: String) = until("the title did not open; the page is at ${now("location.hash")}") { now("location.hash") == "\"#/t/$hash\"" }

  private fun home() {
    now("location.hash = '#/'; 0")
    Thread.sleep(500)
  }

  /** As another app asks for it: through the system, which finds Mote by its filters. */
  @Test fun aMagnetLinkOpensItsTitle() {
    shell("am start -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d magnet:?xt=urn:btih:$hash -p ${device.targetContext.packageName}")
    opened(hash)
    assertTrue(now("location.href").startsWith("\"${Page.HOME}#"))
  }

  @Test fun sharedTextOpensWhatItNames() {
    give(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "look at this: magnet:?xt=urn:btih:$hash and that"))
    opened(hash)
  }

  @Test fun fromTheDocumentationThePageComesBack() {
    device.runOnMainSync { screen.web!!.loadUrl(Page.HOME + "docs/") }
    until("no documentation") { now("location.pathname + document.readyState") == "\"/docs/complete\"" }
    give(Intent(Intent.ACTION_VIEW, Uri.parse("magnet:?xt=urn:btih:$hash")))
    until("the page did not come back") { now("location.pathname") == "\"/\"" }
    opened(hash)
  }

  /** Links that carry a key open no dialog, a web page none, a file by its path nothing. */
  @Test fun nothingElseGetsIn() {
    home()
    val dialogs = now("document.querySelectorAll('dialog[open], [role=dialog]').length")
    val key = "0".repeat(32)
    val texts = listOf("https://mote.watch/#b=43117.$key", "https://mote.watch/#j=192.168.1.5.43117.$key", "https://mote.watch/#p=$key", "hello", "", "a".repeat(20000))
    for (t in texts) give(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, t))
    for (a in listOf("https://example.org/", "file:///data/data/${device.targetContext.packageName}/files/place", "javascript:window.__ran = 1", "http://127.0.0.1:1/", "content://no.such.app/a")) {
      give(Intent(Intent.ACTION_VIEW, Uri.parse(a)))
    }
    give(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, 3))
    give(Intent(Intent.ACTION_SEND))
    give(Intent(Intent.ACTION_VIEW))
    Thread.sleep(2000)
    assertEquals("\"${Page.HOME}#/\"", now("location.href"))
    assertEquals(dialogs, now("document.querySelectorAll('dialog[open], [role=dialog]').length"))
    assertEquals("true", now("window.__ran === undefined"))
    assertFalse(screen.isFinishing)
  }

  /** By what is in it, whatever its name and type; the page shows it before anything is taken over. */
  @Test fun aLibraryFileOpensInItsPlace() {
    home()
    val bytes = ByteArrayOutputStream().also { out -> GZIPOutputStream(out).use { it.write("{\"v\":2,\"items\":{}}".toByteArray()) } }.toByteArray()
    file(bytes) { give(Intent(Intent.ACTION_VIEW).setDataAndType(it, "application/x-bittorrent")) }
    until("the file did not open; the page is at ${now("location.hash")}") { now("location.hash") == "\"#/settings/backup\"" }
  }

  @Test fun aFileOfAnotherKindIsNotTaken() {
    home()
    for (bytes in listOf("<html>", "", "d")) file(bytes.toByteArray()) {
      give(Intent(Intent.ACTION_VIEW).setDataAndType(it, "application/x-bittorrent"))
      Thread.sleep(1500)
    }
    assertEquals("\"#/\"", now("location.hash"))
  }

  /** The recents bring back the intent that Mote was once started with. */
  @Test fun anOldIntentIsNotOpenedAgain() {
    home()
    give(Intent(Intent.ACTION_VIEW, Uri.parse("magnet:?xt=urn:btih:$hash")).addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY))
    Thread.sleep(2000)
    assertEquals("\"#/\"", now("location.hash"))
  }
}
