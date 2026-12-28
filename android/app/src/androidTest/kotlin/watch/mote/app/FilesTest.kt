package watch.mote.app

import android.app.Activity
import android.app.Instrumentation
import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.provider.MediaStore
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import watch.mote.core.Page
import java.util.concurrent.CopyOnWriteArrayList

/** Files in and out, full screen and the back button. Android's own dialogs are answered here, never shown. */
@RunWith(AndroidJUnit4::class)
class FilesTest : OnScreen() {
  private class Dialogs : Instrumentation.ActivityMonitor() {
    val seen = CopyOnWriteArrayList<String>()
    @Volatile var answer: Uri? = null
    override fun onStartActivity(intent: Intent): Instrumentation.ActivityResult? {
      if (intent.component?.className == MainActivity::class.java.name) return null
      seen += "${intent.action?.substringAfterLast('.')} ${intent.type} ${intent.getStringExtra(Intent.EXTRA_TITLE)}"
      return Instrumentation.ActivityResult(if (answer == null) Activity.RESULT_CANCELED else Activity.RESULT_OK, Intent().setData(answer))
    }
  }

  private val dialogs = Dialogs()
  private val made = ArrayList<Uri>()
  private val resolver get() = device.targetContext.contentResolver
  @Before fun watch() = device.addMonitor(dialogs)
  @After fun unwatch() {
    device.removeMonitor(dialogs)
    made.forEach { resolver.delete(it, null, null) }
  }

  private fun document(text: String = ""): Uri {
    val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, ContentValues().apply { put(MediaStore.Downloads.DISPLAY_NAME, "mote-test-${System.nanoTime()}.txt") })!!
    made += uri
    resolver.openOutputStream(uri)!!.use { it.write(text.toByteArray()) }
    return uri
  }

  private fun text(uri: Uri) = resolver.openInputStream(uri)!!.reader().use { it.readText() }

  /** Something of the page to press. js: what a press does. */
  private fun button(js: String, tag: String = "button", more: String = "") = now(
    """(() => {
      document.querySelector('#press')?.remove()
      const b = document.createElement('$tag')
      Object.assign(b, { id: 'press' $more })
      b.style.cssText = 'position:fixed;left:25%;top:40%;width:50%;height:20%;z-index:2147483647;background:#fff'
      b.addEventListener('click', () => { $js })
      document.body.append(b)
    })()""",
  )
  private fun press() = tap("document.querySelector('#press')")

  @Test fun theUserPicksAFileForThePage() {
    button("", "input", ", type: 'file'")
    now("window.__got = 'nothing'; document.querySelector('#press').addEventListener('change', async ev => { window.__got = ev.target.files.length + ' ' + await ev.target.files[0].text() }); 0")
    press() // the user goes back
    until("no dialog") { dialogs.seen.size == 1 }
    Thread.sleep(1000)
    assertEquals("\"nothing\"", now("window.__got"))
    dialogs.answer = document("a made-up torrent")
    press() // and it can be asked for again
    until("no file came") { now("window.__got") == "\"1 a made-up torrent\"" }
    assertEquals(listOf("OPEN_DOCUMENT */* null", "OPEN_DOCUMENT */* null"), dialogs.seen)
  }

  @Test fun anAddressThatIsNoDocumentIsNoFile() {
    button("", "input", ", type: 'file'")
    dialogs.answer = Uri.parse("file:///data/data/watch.mote.app.debug/files/place")
    now("window.__got = 'nothing'; document.querySelector('#press').addEventListener('change', () => { window.__got = 'a file' }); 0")
    press()
    until("no dialog") { dialogs.seen.isNotEmpty() }
    Thread.sleep(1500)
    assertEquals("\"nothing\"", now("window.__got"))
  }

  /** The page's own saver. -> what it came to: "true", "false" or the error's word */
  private fun save(call: String): String {
    val key = "k" + System.nanoTime()
    now("import('${Page.ORIGIN}/js/host.js').then(m => { window.__saver = m.createSaver(m.channelFor(window, 'save')); return $call }).then(v => { window.$key = String(v) }, e => { window.$key = e.message }); 0")
    until("no answer to $call") { now("window.$key !== undefined") == "true" }
    return now("window.$key").trim('"')
  }

  private fun film(letter: String) = "__saver.file({ hash: '${letter.repeat(40)}', index: 2, name: '../made/up.mp4' })"

  @Test fun aFilmIsSavedWhereTheUserSaid() {
    val to = document()
    dialogs.answer = to
    assertEquals("true", save(film("a")))
    assertEquals("CREATE_DOCUMENT application/octet-stream _made_up.mp4", dialogs.seen.single())
    assertTrue("not the same bytes", text(to) == FakeBridge.FILM)
    dialogs.answer = null
    assertEquals("false", save(film("a")))
  }

  @Test fun halfAFilmIsNotSaid() {
    dialogs.answer = document()
    assertEquals("read", save(film("b")))
    assertEquals("read", save(film("c"))) // the bridge has none
    dialogs.answer = Uri.parse("content://nobody.has.this/1")
    assertEquals("write", save(film("a")))
  }

  @Test fun onlyWhatTheDialogMadeIsTakenAwayAgain() {
    val real = Files.delete
    val gone = CopyOnWriteArrayList<Uri>()
    Files.delete = { _, uri -> gone += uri }
    try {
      val made = document()
      dialogs.answer = made
      assertEquals("read", save(film("c")))
      assertEquals(listOf(made), gone)
      val older = document("something the user had")
      dialogs.answer = older
      assertEquals("read", save(film("c"))) // the bridge has none
      assertEquals("write", save(film("d"))) // no room
      assertEquals("something the user had", text(older))
      assertEquals("lost", save(film("b"))) // it broke off: that is said, and the file stays where it was
      Files.discard(device.targetContext, document("and another"))
      Thread.sleep(1500)
      assertEquals(listOf(made), gone)
      Files.discard(device.targetContext, made)
      until("an empty file nobody waits for stayed") { gone.size == 2 }
    } finally { Files.delete = real }
  }

  @Test fun aBackupOfThePageIsSaved() {
    val to = document()
    dialogs.answer = to
    assertEquals("true", save("__saver.bytes(new TextEncoder().encode('library '.repeat(20000)), 'library.mote')"))
    assertTrue("not the same bytes", text(to) == "library ".repeat(20000))
    assertEquals("refused", save("__saver.bytes(new Uint8Array(0), 'x')"))
  }

  private fun back() = shell("input keyevent KEYCODE_BACK")
  private fun full() = now("!!document.fullscreenElement") == "true"

  @Test fun fullScreenAndOutAgain() {
    button("document.body.requestFullscreen()")
    val high = now("innerHeight").toInt()
    press()
    until("no full screen") { full() }
    until("the system's bars are still there") { now("innerHeight").toInt() > high }
    val here = now("location.href")
    back()
    until("back did not leave it") { !full() }
    assertEquals(here, now("location.href"))
    until("the bars did not come back") { now("innerHeight").toInt() == high }
    press()
    until("no full screen the second time") { full() }
    now("document.exitFullscreen(); 0")
    until("the page did not leave it") { !full() && now("innerHeight").toInt() == high }
    assertTrue(loaded())
  }

  @Test fun backClosesWhatIsOpenThenGoesBackThenLeaves() {
    now("location.hash = '#/movies'; 0")
    until("no movies") { now("history.state?.moteN") == "1" }
    now("document.querySelector('#btn-open').click(); 0")
    until("no dialog of the page") { now("document.querySelector('#modal').hidden") == "false" }
    back()
    until("back did not close the dialog") { now("document.querySelector('#modal').hidden") == "true" }
    assertEquals("\"#/movies\"", now("location.hash"))
    back()
    until("back did not go back") { now("location.hash").trim('"') in listOf("", "#/") }
    button("location.href = '/docs/'") // with a press: back passes over a page that nobody touched
    press()
    until("no documentation") { now("document.readyState + location.pathname") == "\"complete/docs/\"" }
    back()
    until("back did not leave the documentation") { now("document.readyState + location.pathname") == "\"complete/\"" }
    val web = screen.web
    until("the app is not in front") { screen.hasWindowFocus() }
    back()
    until("the app stayed in front") { !screen.hasWindowFocus() }
    assertFalse("it ended", screen.isFinishing || screen.isDestroyed)
    device.targetContext.startActivity(Intent(device.targetContext, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    until("it did not come back") { screen.hasWindowFocus() }
    assertEquals(web, screen.web)
    assertEquals("\"${Page.ORIGIN}\"", now("location.origin"))
  }
}
