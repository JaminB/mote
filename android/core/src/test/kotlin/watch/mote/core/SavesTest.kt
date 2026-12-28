package watch.mote.core

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.Base64

private val HASH = "0123456789abcdef0123456789abcdef01234567"

class CallTest {
  @Test fun `reads a call of the top window only`() {
    val c = Call.read("""{"id":7,"do":"save.file","args":{"a":1}}""", true)!!
    assertEquals(listOf(7L, "save.file", mapOf("a" to 1L)), listOf(c.id, c.what, c.args))
    assertEquals(emptyMap<String, Any?>(), Call.read("""{"id":7,"do":"x"}""", true)!!.args)
    assertNull(Call.read("""{"id":7,"do":"x"}""", false))
  }

  @Test fun `anything odd is no call`() {
    for (t in listOf(null, "", "[]", "{}", """{"id":"7","do":"x"}""", """{"id":0,"do":"x"}""", """{"id":7}""", """{"id":7,"do":1}""", """{"id":7,"do":"x","args":[]}""", """{"id":7,"do":"x","args":null}""", "x".repeat(70000))) {
      assertNull(t, Call.read(t, true))
    }
  }

  @Test fun `answers and events`() {
    val c = Call(7, "x", emptyMap())
    assertEquals("""{"id":7,"ok":true,"value":null}""", c.ok(null))
    assertEquals("""{"id":7,"ok":false,"error":"busy"}""", c.refused("busy"))
    assertEquals("""{"event":"save","value":{"id":1}}""", Call.event("save", mapOf("id" to 1)))
  }
}

class SavesTest {
  private val asked = ArrayList<Save>()
  private val copies = ArrayList<Pair<Save, String>>()
  private val said = ArrayList<String>()
  private val saves = Saves({ asked += it }, { s, where -> copies += s to where }) { said += it }
  private fun call(what: String, vararg args: Pair<String, Any?>) = Json.readObject(saves.call(Call(1, what, mapOf(*args))))!!
  private fun file(name: String = "a.mp4") = call("save.file", "hash" to HASH, "index" to 2L, "name" to name)
  private fun event(id: Long, phase: String, done: Long? = null, error: String? = null) =
    """{"event":"save","value":{"id":$id,"phase":"$phase","done":$done,"error":${error?.let { "\"$it\"" }}}}"""

  @Test fun `a file goes where the user said`() {
    assertEquals(1L, file()["value"])
    assertEquals(Save.Part(HASH, 2), asked[0].part)
    assertEquals("a.mp4", asked[0].name)
    assertEquals(emptyList<String>(), said)
    assertTrue(saves.chosen("there"))
    assertEquals(listOf(asked[0] to "there"), copies)
    assertEquals(1, saves.writing)
    saves.progress(asked[0], 5)
    saves.finished(asked[0], null)
    saves.finished(asked[0], "read")
    saves.progress(asked[0], 6)
    assertEquals(listOf(event(1, "saving"), event(1, "saving", 5), event(1, "saved")), said)
  }

  @Test fun `what the page names is only ever a file of a torrent`() {
    for (args in listOf(
      mapOf("hash" to HASH.uppercase(), "index" to 0L, "name" to "a"), mapOf("hash" to "$HASH/../x", "index" to 0L, "name" to "a"), mapOf("hash" to HASH, "index" to -1L, "name" to "a"),
      mapOf("hash" to HASH, "index" to 1_000_001L, "name" to "a"), mapOf("hash" to HASH, "index" to "0", "name" to "a"), mapOf("hash" to HASH, "index" to 0L), mapOf("index" to 0L, "name" to "a"),
    )) assertEquals(args.toString(), "refused", call("save.file", *args.toList().toTypedArray())["error"])
    assertEquals("unknown", call("save.place", "where" to "/")["error"])
    assertEquals(0, asked.size)
    assertEquals("http://127.0.0.1:43117/${"ab".repeat(16)}/t/$HASH/2", Pairing(43117, "ab".repeat(16)).address(Save.Part(HASH, 2)))
  }

  @Test fun `one question at a time, and not too many copies`() {
    file()
    assertEquals("busy", file()["error"])
    assertTrue(saves.chosen(null)) // the user went back
    assertEquals(event(1, "cancelled"), said.single())
    assertFalse(saves.chosen("late"))
    repeat(Saves.MOST) { file(); saves.chosen("x$it") }
    assertEquals("busy", file()["error"])
    assertEquals("busy", call("save.begin", "name" to "a", "size" to 1L)["error"])
    saves.finished(asked.last(), "write")
    assertEquals(event(asked.last().id, "failed", error = "write"), said.last())
    assertEquals(true, file()["ok"])
  }

  @Test fun `two copies never write in one place`() {
    file(); saves.chosen("x")
    file(); assertTrue(saves.chosen("x"))
    assertEquals(event(2, "failed", error = "busy"), said.last())
    assertEquals(1, copies.size)
    saves.finished(asked[0], "lost")
    assertEquals(event(1, "failed", error = "lost"), said.last())
    file(); saves.chosen("x")
    assertEquals(2, copies.size)
  }

  @Test fun `a copy ends when the user or the page's end says so`() {
    file(); saves.chosen("x")
    file(); saves.chosen("y")
    var stopped = 0
    asked[0].onCancel { stopped++ }
    call("save.cancel", "id" to 1L)
    call("save.cancel", "id" to 9L)
    call("save.cancel")
    assertTrue(asked[0].cancelled)
    assertFalse(asked[1].cancelled)
    saves.progress(asked[0], 1)
    saves.finished(asked[0], "cancelled")
    assertEquals(event(1, "cancelled"), said.last())
    val n = said.size
    file()
    saves.end()
    assertTrue(asked[1].cancelled)
    asked[1].onCancel { stopped++ } // too late to wait for it: at once
    assertEquals(2, stopped)
    saves.finished(asked[1], "cancelled")
    assertFalse(saves.chosen("x"))
    assertEquals(n, said.size)
  }

  @Test fun `all of them can be stopped at once`() {
    repeat(2) { file(); saves.chosen("x$it") }
    saves.stop()
    assertTrue(asked.all { it.cancelled })
  }

  @Test fun `the page's own bytes come in pieces, whole or not at all`() {
    val all = ByteArray(10) { it.toByte() }
    fun piece(from: Int, to: Int) = Base64.getEncoder().encodeToString(all.copyOfRange(from, to))
    val id = call("save.begin", "name" to "library.mote", "size" to 10L)["value"]
    assertEquals(true, call("save.put", "id" to id, "data" to piece(0, 4))["ok"])
    assertEquals(0, asked.size)
    assertEquals(true, call("save.put", "id" to id, "data" to piece(4, 10))["ok"])
    assertArrayEquals(all, asked.single().bytes)
    assertNull(asked.single().part)
    assertEquals("refused", call("save.put", "id" to id, "data" to piece(0, 1))["error"])
    saves.chosen(null)
    // too much, nothing, no base64: it is given up
    for (bad in listOf(piece(0, 10) + piece(0, 10), "", "!", null)) {
      val again = call("save.begin", "name" to "a", "size" to 10L)["value"]
      assertEquals("refused", call("save.put", "id" to again, "data" to bad)["error"])
      assertEquals("refused", call("save.put", "id" to again, "data" to piece(0, 1))["error"])
    }
    val gone = call("save.begin", "name" to "a", "size" to 1L)["value"]
    call("save.cancel", "id" to gone)
    assertEquals("refused", call("save.put", "id" to gone, "data" to piece(0, 1))["error"])
    for (size in listOf(0L, Saves.MAX_BYTES + 1, "1", null)) assertEquals("refused", call("save.begin", "name" to "a", "size" to size)["error"])
    assertEquals("refused", call("save.begin", "size" to 1L)["error"])
    assertEquals(1, asked.size)
  }

  @Test fun `a name is only a name`() {
    for ((from, to) in listOf(
      "a.mp4" to "a.mp4", "../../a/b.mp4" to "_.._a_b.mp4", "a\u202egpj.exe" to "agpj.exe", " .hidden" to "hidden", "a\n\u0000b" to "a b", "..." to "file", "" to "file",
      "x".repeat(200) + ".mp4" to "x".repeat(116) + ".mp4", "x".repeat(200) to "x".repeat(120), "x".repeat(119) + "\ud83d\ude00" to "x".repeat(119),
      // 3 and 4 bytes a letter: Android counts bytes
      "\u6620".repeat(100) + ".mp4" to "\u6620".repeat(78) + ".mp4", "\ud83d\ude00".repeat(60) + ".mp4" to "\ud83d\ude00".repeat(58) + ".mp4",
    )) assertEquals(from, to, Saves.fileName(from))
  }
}

class CopyTest {
  private val data = ByteArray(600_000) { (it % 251).toByte() }
  private fun run(from: InputStream = ByteArrayInputStream(data), to: OutputStream = ByteArrayOutputStream(), total: Long? = data.size.toLong(), cancelled: () -> Boolean = { false }) =
    Copy.run(from, to, total, cancelled) {}

  @Test fun `copies all of it and says how far it is`() {
    val out = ByteArrayOutputStream()
    val seen = ArrayList<Long>()
    var clock = 0L
    assertNull(Copy.run(ByteArrayInputStream(data), out, null, { false }, now = { clock += 200; clock }) { seen += it })
    assertArrayEquals(data, out.toByteArray())
    assertTrue(seen.toString(), seen.isNotEmpty() && seen.all { it in 1..data.size })
    assertNull(run())
  }

  @Test fun `half a file is no file`() {
    assertEquals("read", run(total = data.size + 1L))
    val breaks = object : InputStream() { override fun read(): Int = throw IOException("gone") }
    assertEquals("read", run(from = breaks))
    assertEquals("cancelled", run(from = breaks, cancelled = { true })) // the read ended because of it
    assertEquals("cancelled", run(cancelled = { true }))
  }

  @Test fun `a full disk is told apart`() {
    val full = object : OutputStream() { override fun write(b: Int): Unit = throw IOException("full") }
    assertEquals("write", run(to = full))
    val late = object : ByteArrayOutputStream() { override fun flush(): Unit = throw IOException("full") }
    assertEquals("write", run(to = late))
  }
}
