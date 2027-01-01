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
  private val hash = ("c" + System.nanoTime().toString(16)).padEnd(40, 'c') // the library stays from test to test
  private val short get() = hash.take(12)

  private fun give(intent: Intent) {
    device.runOnMainSync { device.callActivityOnNewIntent(screen, intent) }
  }

  private val question = "(document.querySelector('#modal:not([hidden]) h3')?.textContent ?? '')"

  /** The one question; before the press nothing is there. */
  private fun asked(name: String, hash: String? = null) {
    until("no question for $name, but ${now(question)}") { now(question) == "\"Open $name?\"" }
    if (hash != null) assertEquals("it is in the library already", "false", known(hash))
  }

  private fun known(hash: String) = later("import('${Page.ORIGIN}/js/library.js').then(m => m.all().some(e => e.h === '$hash'))")
  private fun yes() {
    until("\"open\" stays off", 5) { now("$OPEN?.disabled") == "false" }
    now("$OPEN.click(); 0")
  }

  private fun opened(hash: String) = until("the title did not open; the page is at ${now("location.hash")}") { now("location.hash") == "\"#/t/$hash\"" }

  private fun home() {
    now("location.hash = '#/'; 0")
    Thread.sleep(500)
  }

  /** As another app asks for it: through the system, which finds Mote by its filters. */
  @Test fun aMagnetLinkOpensItsTitle() {
    shell("am start -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d magnet:?xt=urn:btih:$hash -p ${device.targetContext.packageName}")
    asked(short, hash)
    yes()
    opened(hash)
    assertTrue(now("location.href").startsWith("\"${Page.HOME}#"))
  }

  @Test fun sharedTextOpensWhatItNames() {
    give(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "look at this: magnet:?xt=urn:btih:$hash and that"))
    asked(short, hash)
    yes()
    opened(hash)
  }

  /** A link with "play at once" from an app in front: a question, nothing before the answer, and no player after it. */
  @Test fun aSharedLinkNeverPlays() {
    home()
    val link = later("import('${Page.ORIGIN}/js/codec.js').then(m => m.encodeLink({ hash: '$hash', name: 'A\\u202e made-up film', file: 0, play: true }))").trim('"')
    give(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "https://mote.watch/#$link"))
    asked("A made-up film", hash)
    assertEquals("\"#/\"", now("location.hash"))
    yes()
    opened(hash)
    Thread.sleep(3000)
    assertEquals("true", now("document.querySelector('#theater').hidden && !document.querySelector('video')?.src"))
  }

  /** One place: the newest is asked for, and "cancel" leaves nothing. */
  @Test fun aNewerOneTakesThePlace() {
    home()
    for (c in listOf("1", "2", "3")) give(Intent(Intent.ACTION_VIEW, Uri.parse("magnet:?xt=urn:btih:${c + hash.drop(1)}")))
    asked("3" + short.drop(1), "3" + hash.drop(1))
    now("[...document.querySelectorAll('#modal button')].find(b => b.textContent === 'cancel').click(); 0")
    Thread.sleep(1000)
    assertEquals("\"\"", now(question))
    for (c in listOf("1", "2", "3")) assertEquals("false", known(c + hash.drop(1)))
    assertEquals("\"#/\"", now("location.hash"))
  }

  /** The question changes under the finger that was about to press the one before it. */
  @Test fun aPressRightAfterASwapOpensNothing() {
    home()
    val other = "e" + hash.drop(1)
    give(Intent(Intent.ACTION_VIEW, Uri.parse("magnet:?xt=urn:btih:$hash")))
    asked(short)
    until("\"open\" stays off", 5) { now("$OPEN?.disabled") == "false" }
    now("""(() => {
      const box = document.querySelector('#modal')
      new MutationObserver((_, o) => { o.disconnect(); window.__at = $OPEN.disabled; $OPEN.click() }).observe(box, { childList: true })
      window.__at = null
    })()""")
    give(Intent(Intent.ACTION_VIEW, Uri.parse("magnet:?xt=urn:btih:$other")))
    asked(other.take(12), other)
    until("no swap was seen") { now("window.__at") == "true" }
    assertEquals("the press counted", "\"#/\"", now("location.hash"))
    assertEquals("\"Open ${other.take(12)}?\"", now(question))
    yes()
    opened(other)
  }

  /** An app whose file never ends holds the place for half a minute, no longer. */
  @Test fun anEndlessFileLosesItsTurn() {
    home()
    val bytes = ByteArrayOutputStream().also { out -> GZIPOutputStream(out).use { it.write("{}".toByteArray()) } }.toByteArray()
    give(Intent(Intent.ACTION_VIEW, Uri.parse("content://watch.mote.test.endless/a")))
    Thread.sleep(2000)
    file(bytes) { give(Intent(Intent.ACTION_VIEW, it)) }
    assertEquals("a second one was read beside it", "\"\"", now(question))
    Thread.sleep(30_000)
    file(bytes) {
      give(Intent(Intent.ACTION_VIEW, it))
      asked("a library file")
    }
  }

  @Test fun fromTheDocumentationThePageComesBack() {
    device.runOnMainSync { screen.web!!.loadUrl(Page.HOME + "docs/") }
    until("no documentation") { now("location.pathname + document.readyState") == "\"/docs/complete\"" }
    give(Intent(Intent.ACTION_VIEW, Uri.parse("magnet:?xt=urn:btih:$hash")))
    until("the page did not come back") { now("location.pathname") == "\"/\"" }
    asked(short)
    yes()
    opened(hash)
  }

  /** A code from the browser's page: the system finds Mote by its filter, and nothing is used before the press. */
  @Test fun aConnectCodeIsAskedAbout() {
    home()
    val key = System.nanoTime().toString(16).padStart(32, '0')
    shell("am start -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d mote:#c=192.168.1.5.6683.p$key~~~RGVzaw -p ${device.targetContext.packageName}")
    until("no question for the code, but ${now(question)}") { now(question) == "\"connect to Desk?\"" }
    assertTrue(now("document.querySelector('#modal').textContent").contains("Opened from another app"))
    assertEquals("the code is in the page's address", "\"${Page.HOME}#/\"", now("location.href"))
    assertFalse("the code is in the device's log", shell("logcat -d").contains(key))
    now("[...document.querySelectorAll('#modal button')].find(b => b.textContent === 'cancel').click(); 0")
    Thread.sleep(1000)
    assertEquals("\"\"", now(question))
  }

  /**
   * The page's own address for the app, read as a browser reads it. It names the released app: the build under test has its own
   * id (".debug"), so only that name is changed here.
   */
  @Test fun theIntentOfThePageOpensTheQuestion() {
    home()
    val key = System.nanoTime().toString(16).padStart(32, '0')
    val link = later("import('${Page.ORIGIN}/js/connect.js').then(m => m.appLink(m.parseConnect('#c=192.168.1.5.6683.p$key~~~RGVzaw')))").trim('"')
    val named = ";package=watch.mote.app;"
    assertTrue(link, link.startsWith("intent:#c=") && named in link)
    val intent = Intent.parseUri(link.replace(named, ";package=${device.targetContext.packageName};"), Intent.URI_INTENT_SCHEME)
    assertEquals("mote:#c=192.168.1.5.6683.p$key~~~RGVzaw", intent.dataString)
    // as Chrome sends it
    intent.addCategory(Intent.CATEGORY_BROWSABLE)
    intent.component = null
    intent.selector = null
    device.targetContext.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    until("no question for the code, but ${now(question)}") { now(question) == "\"connect to Desk?\"" }
    assertFalse("the code is in the device's log", shell("logcat -d").contains(key))
    now("[...document.querySelectorAll('#modal button')].find(b => b.textContent === 'cancel').click(); 0")
  }

  /** Links that carry a key open no dialog, a web page none, a file by its path nothing. */
  @Test fun nothingElseGetsIn() {
    home()
    val dialogs = now("document.querySelectorAll('dialog[open], [role=dialog]').length")
    val key = "0".repeat(32)
    val texts = listOf("https://mote.watch/#b=43117.$key", "https://mote.watch/#j=192.168.1.5.43117.$key", "https://mote.watch/#p=$key", "hello", "", "a".repeat(20000))
    for (t in texts) give(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, t))
    for (a in listOf("https://example.org/", "file:///data/data/${device.targetContext.packageName}/files/place", "javascript:window.__ran = 1", "mote:#c=nonsense", "mote:#b=43117.$key", "http://127.0.0.1:1/", "content://no.such.app/a")) {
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
    asked("a library file")
    yes()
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

  private companion object {
    const val OPEN = "document.querySelector('#handed-open')"
  }
}
