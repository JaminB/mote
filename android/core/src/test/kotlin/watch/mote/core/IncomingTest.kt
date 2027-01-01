package watch.mote.core

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.InputStream
import java.util.Base64

class IncomingTest {
  private val view = "android.intent.action.VIEW"
  private val send = "android.intent.action.SEND"
  private val magnet = "magnet:?xt=urn:btih:" + "a".repeat(40)

  @Test fun `a start is nothing`() {
    for (action in listOf(null, "", "android.intent.action.MAIN", "android.intent.action.EDIT")) assertEquals(Incoming.Nothing, Incoming.of(action, magnet, magnet))
  }

  @Test fun `a magnet link, shared text and a file`() {
    assertEquals(Incoming.Text(magnet), Incoming.of(view, magnet, null))
    assertEquals(Incoming.Text("MAGNET:?dn=%23"), Incoming.of(view, "MAGNET:?dn=%23", "other"))
    assertEquals(Incoming.Text("look: $magnet"), Incoming.of(send, "content://a/b", "look: $magnet"))
    assertEquals(Incoming.File("content://a/b"), Incoming.of(view, "content://a/b", null))
  }

  private val code = "mote:#c=192.168.1.20.6683.p${"0".repeat(32)}~${"f".repeat(32)}~ab-c_d.ef.gh&h=ij~RGVzaw"

  @Test fun `a connect code comes from VIEW alone, and does not print itself`() {
    assertEquals(Incoming.Code(code), Incoming.of(view, code, null))
    assertEquals("Code", Incoming.of(view, code, null).toString())
    assertEquals(Incoming.Text(code), Incoming.of(send, null, code)) // shared text is the page's other words: a key there opens nothing
    val longest = code + "a".repeat(Incoming.MAX_CODE - code.length)
    assertEquals(Incoming.Code(longest), Incoming.of(view, longest, null))
  }

  @Test fun `a damaged or overlong code is refused`() {
    for (data in listOf(
      "mote:", "mote:#c=", "mote:c=abc", "mote:#j=abc", "mote:#b=1", "MOTE:#c=abc", " $code", "$code ", "$code\n", "$code%20", "$code#", "$code\u0000",
      "mote://x/#c=abc", code + "a".repeat(Incoming.MAX_CODE + 1 - code.length),
    )) assertEquals(data, Incoming.Refused, Incoming.of(view, data, code))
  }

  @Test fun `other addresses are refused, a file's above all`() {
    for (data in listOf(
      null, "", "magnet:", "magnet:?", "magnet:?a b", "magnet:?a\u0000", "magnet:?a\nb", "magnet:?<a>", " $magnet", "file:///data/data/watch.mote.app/files/place", "FILE:///a",
      "content:a", "http://127.0.0.1:43117/", "https://mote.watch/#b=43117.${"0".repeat(32)}", "javascript:alert(1)", "intent://a#Intent;end", Page.HOME,
    )) assertEquals("$data", Incoming.Refused, Incoming.of(view, data, magnet))
  }

  @Test fun `a link to a bridge never gets to the page`() {
    for (t in listOf("https://mote.watch/#b=43117.${"0".repeat(32)}", "a %23b%3D1", "#B=1", "#b%3d1")) assertEquals(t, Incoming.Refused, Incoming.of(send, null, t))
    assertEquals(Incoming.Refused, Incoming.of(view, "$magnet#b=1", null))
  }

  @Test fun `no text, too much of it, and too much once it is written`() {
    for (t in listOf(null, "", " \n")) assertEquals(Incoming.Refused, Incoming.of(send, null, t))
    assertEquals(Incoming.Text("a".repeat(Incoming.MAX_TEXT)), Incoming.of(send, null, "a".repeat(Incoming.MAX_TEXT)))
    assertEquals(Incoming.Refused, Incoming.of(send, null, "a".repeat(Incoming.MAX_TEXT + 1)))
    assertEquals(Incoming.Refused, Incoming.of(send, null, "<".repeat(Incoming.MAX_TEXT)))
    assertEquals(Incoming.Refused, Incoming.of(view, "magnet:?" + "a".repeat(Incoming.MAX_TEXT), null))
  }

  private fun pieces(bytes: ByteArray) = Incoming.read(bytes.inputStream())!!
  private fun kind(bytes: ByteArray) = Incoming.kind(pieces(bytes))

  @Test fun `what a file is, its bytes say`() {
    assertEquals("torrent", kind("d8:announce".toByteArray()))
    assertEquals("library", kind(byteArrayOf(0x1f, 0x8b.toByte(), 8)))
    for (b in listOf("", "d", "de", "<html>", "PK", "{}")) assertNull(b, kind(b.toByteArray()))
    assertNull(kind(byteArrayOf(0x1f, 0)))
  }

  @Test fun `a file is read whole or not at all`() {
    val bytes = ByteArray(200_000) { it.toByte() }
    val all = Incoming.read(bytes.inputStream(), 200_000)!!
    assertArrayEquals(bytes, all.from(0, 200_000))
    assertArrayEquals(bytes.copyOfRange(65_530, 65_550), all.from(65_530, 20))
    assertArrayEquals(bytes.copyOfRange(199_990, 200_000), all.from(199_990, 20))
    val drops = object : InputStream() { // as from a pipe: a few bytes at a time
      val from = bytes.inputStream()
      override fun read() = from.read()
      override fun read(b: ByteArray, off: Int, len: Int) = from.read(b, off, minOf(len, 777))
    }
    assertArrayEquals(bytes, Incoming.read(drops)!!.from(0, 200_000))
    assertNull(Incoming.read(bytes.inputStream(), 199_999))
    assertEquals(0, Incoming.read(ByteArray(0).inputStream())!!.size)
  }

  // the inbox

  private val inbox = Inbox { Base64.getEncoder().encodeToString(it) }
  private fun ask(what: String, vararg args: Pair<String, Any?>) = inbox.call(Call(1, what, mapOf(*args)))?.let { Json.readObject(it)!! }
  private fun value(m: Map<String, Any?>?) = m!!.also { assertEquals(true, it["ok"]) }["value"]
  private fun refused(m: Map<String, Any?>?) = assertEquals("refused", m!!["error"])

  @Test fun `text is given once, and a newer one takes the place of an older`() {
    assertNull(value(ask("take.next")))
    inbox.text("a")
    inbox.text("b")
    assertEquals(mapOf("text" to "b"), value(ask("take.next")))
    inbox.text("c")
    inbox.drop()
    assertNull(value(ask("take.next")))
  }

  @Test fun `a code is given once, by its own name`() {
    inbox.code(code)
    assertEquals(mapOf("code" to code), value(ask("take.next")))
    assertNull(value(ask("take.next")))
    inbox.code(code)
    inbox.text("a")
    assertEquals(mapOf("text" to "a"), value(ask("take.next")))
  }

  @Test fun `a file goes over in pieces that fit a message, once`() {
    val bytes = ByteArray(Inbox.PIECE * 2 + 5) { (it * 7).toByte() }
    inbox.file("torrent", pieces(bytes))
    val it = value(ask("take.next")) as Map<*, *>
    assertEquals(mapOf("id" to 1L, "kind" to "torrent", "size" to bytes.size.toLong()), it)
    var got = ByteArray(0)
    while (got.size < bytes.size) {
      val answer = inbox.call(Call(1, "take.part", mapOf("id" to 1L, "at" to got.size.toLong())))!!
      assertTrue(answer.length <= Json.MAX_LENGTH)
      got += Base64.getDecoder().decode(Json.readObject(answer)!!["value"] as String)
    }
    assertArrayEquals(bytes, got)
    refused(ask("take.part", "id" to 1L, "at" to 0L))
  }

  @Test fun `only the file that was given, and only what is in it`() {
    inbox.file("library", pieces(ByteArray(9)))
    refused(ask("take.part", "id" to 1L, "at" to 0L)) // not taken yet
    ask("take.next")
    for (args in listOf(listOf("id" to 2L, "at" to 0L), listOf("id" to 1L, "at" to -1L), listOf("id" to 1L, "at" to 9L), listOf("id" to 1L, "at" to Long.MAX_VALUE), listOf("id" to 1L), listOf("at" to 0L), listOf("id" to "1", "at" to "0"))) {
      refused(ask("take.part", *args.toTypedArray()))
    }
    ask("take.next") // the page asks for the next: the last one is over
    refused(ask("take.part", "id" to 1L, "at" to 0L))
  }

  @Test fun `other calls are not for it`() = assertNull(ask("take.all"))
}
