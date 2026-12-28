package watch.mote.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

private const val TOKEN = "0123456789abcdef0123456789abcdef"

/** Stands in for the native library, in these tests only. */
private class FakeLib(var answers: List<String> = emptyList()) : BridgeLib {
  val calls = ArrayList<String>()
  val configs = ArrayList<String>()
  var state = "stopped"
  private var n = 0

  override fun start(config: String): String {
    calls += "start"
    configs += config
    val a = answers.getOrNull(n++) ?: running(40000 + n)
    if ("\"ok\":true" in a) state = "running"
    return a
  }
  var stops: String = """{"v":1,"ok":true}"""
  override fun stop(): String { calls += "stop"; if ("false" in stops) return stops; state = "stopped"; return """{"v":1,"ok":true}""" }
  val changes = ArrayDeque<String>()
  override fun waitForChange(seq: Long) = changes.removeFirstOrNull()?.also { calls += "after $seq" }
  override fun status() = """{"v":1,"seq":1,"state":"$state","port":null,"error":$error}"""
  var error = "null"
}

private fun running(port: Int) = """{"v":1,"ok":true,"port":$port,"token":"$TOKEN","bridge":"0.10.2"}"""
private fun failed(code: String) = """{"v":1,"ok":false,"error":{"code":"$code","message":"words"}}"""

class BridgeTest {
  private val config = BridgeConfig("/d", "/c", "/k", "Phone")
  private fun keeper(lib: BridgeLib) = BridgeKeeper({ lib }, { config })

  @Test fun `a pairing has a port and a token of the one form, and never prints them`() {
    assertEquals("Pairing(hidden)", Pairing(1024, TOKEN).toString())
    for ((port, token) in listOf(1023 to TOKEN, 65536 to TOKEN, 43117 to TOKEN.uppercase(), 43117 to TOKEN.drop(1), 43117 to "$TOKEN\n", 43117 to "")) {
      assertThrows(IllegalArgumentException::class.java) { Pairing(port, token) }
    }
  }

  @Test fun `the configuration has the interface's keys`() {
    assertEquals(
      mapOf("v" to 1L, "origin" to "https://appassets.androidplatform.net", "site" to "https://mote.watch", "data" to "/d", "cache" to "/c", "keep" to "/k", "name" to "Phone"),
      Json.readObject(config.json()),
    )
    assertFalse("name" in Json.readObject(config.copy(name = " \n ").json())!!)
  }

  @Test fun `a device's name is one short line`() {
    assertNull(BridgeConfig.cleanName(null))
    assertEquals("a b", BridgeConfig.cleanName("\u0000a \n\t b\u007f"))
    assertEquals("x".repeat(32), BridgeConfig.cleanName("x".repeat(33)))
    assertEquals("x".repeat(31), BridgeConfig.cleanName("x".repeat(31) + "\ud83d\ude00")) // no half of a pair
  }

  @Test fun `reads the library's answer to a start`() {
    val r = Started.read(running(43117)) as Started.Running
    assertEquals(43117, r.pairing.port)
    assertEquals(TOKEN, r.pairing.token)
    assertEquals(Started.Failed("busy", "words"), Started.read(failed("busy")))
    assertEquals(Started.Failed("panic", ""), Started.read(null))
    assertEquals(Started.Failed("busy", ""), Started.read("""{"v":1,"ok":false,"error":{"code":"busy"}}"""))
  }

  @Test fun `an answer it does not understand is a failure without its text`() {
    for (bad in listOf(
      "", "no", "{}", """{"v":2,"ok":true,"port":43117,"token":"$TOKEN"}""", """{"v":1,"ok":true,"port":80,"token":"$TOKEN"}""",
      """{"v":1,"ok":true,"port":"43117","token":"$TOKEN"}""", """{"v":1,"ok":true,"port":43117}""", """{"v":1,"ok":true,"port":43117,"token":"short"}""",
      """{"v":1,"ok":true,"port":4294967297,"token":"$TOKEN"}""", """{"v":1,"ok":false}""", """{"v":1,"ok":false,"error":{"message":"a"}}""", """{"v":1,"port":43117,"token":"$TOKEN"}""",
    )) assertEquals(bad, Started.Failed("answer", ""), Started.read(bad))
  }

  @Test fun `one bridge for all who need it, stopped after the last`() {
    val lib = FakeLib()
    val k = keeper(lib)
    val a = k.open("first") as Started.Running
    val b = k.open("second") as Started.Running // a new screen opens before the old one is gone
    assertSame(a.pairing, b.pairing)
    k.close("first")
    k.close("first")
    k.close("stranger")
    assertTrue(k.alive())
    k.close("second")
    assertFalse(k.alive())
    assertEquals(listOf("start", "stop"), lib.calls)
    assertNotSame(a.pairing, (k.open("third") as Started.Running).pairing)
  }

  @Test fun `a restart from the page keeps the pairing, a bridge that broke down is started again`() {
    val lib = FakeLib()
    val k = keeper(lib)
    val a = k.open("x") as Started.Running
    lib.state = "restarting"
    assertSame(a.pairing, (k.open("x") as Started.Running).pairing)
    assertNull(k.failure())
    lib.state = "failed"
    assertNull(k.failure())
    lib.error = """{"code":"storage","message":"words"}"""
    assertEquals(Started.Failed("storage", "words"), k.failure())
    assertFalse(k.alive())
    assertNotSame(a.pairing, (k.open("x") as Started.Running).pairing)
  }

  @Test fun `one whose token nobody has is stopped first`() {
    val lib = FakeLib(listOf(failed("running")))
    assertTrue(keeper(lib).open("x") is Started.Running)
    assertEquals(listOf("start", "stop", "start"), lib.calls)
  }

  @Test fun `a stop that fails is told, and nothing is tried in a loop`() {
    val lib = FakeLib(listOf(failed("running"), failed("running")))
    lib.stops = failed("busy")
    val k = keeper(lib)
    assertEquals(Started.Failed("busy", "words"), k.open("x"))
    assertEquals(listOf("start", "stop"), lib.calls)
    lib.stops = """{"v":1,"ok":true}"""
    assertTrue(k.open("x") is Started.Running) // the user pressed "try again"
  }

  @Test fun `a bridge hangs when it does not come to its end within some looks`() {
    val lib = FakeLib()
    val k = keeper(lib)
    val storage = Started.Failed("storage", "words")
    var pauses = 0
    val pause = { pauses++; Unit }
    assertFalse(k.hangs(storage, pause)) // none yet
    k.open("x")
    assertNull(k.close("y"))
    lib.stops = failed("storage")
    assertEquals(storage, k.close("x"))
    assertFalse(k.hangs(storage, pause)) // given up, but ended
    lib.state = "stopping"
    assertFalse(k.hangs(Started.Failed("busy", "words"), pause))
    assertEquals(0, pauses)
    for (code in listOf("storage", "hung")) assertTrue(k.hangs(Started.Failed(code, "words"), pause))
    pauses = 0
    assertFalse(k.hangs(Started.Failed("hung", "")) { if (++pauses == 3) lib.state = "stopped" }) // it only took its time
    assertEquals(3, pauses)
    lib.stops = ""
    k.open("x")
    assertNull(k.close("x"))
  }

  @Test fun `one that failed and left a thread behind hangs too, until that thread ends`() {
    val lib = FakeLib(listOf(failed("hung")))
    val k = keeper(lib)
    val hung = Started.Failed("hung", "words")
    lib.state = "failed"
    lib.stops = failed("hung")
    assertEquals(hung, k.open("x"))
    var pauses = 0
    assertTrue(k.hangs(hung) { pauses++ })
    assertEquals(20, pauses)
    pauses = 0
    assertFalse(k.hangs(hung) { if (++pauses == 2) lib.stops = """{"v":1,"ok":true}""" })
    assertEquals(2, pauses)
    assertTrue(k.open("x") is Started.Running)
  }

  @Test fun `without a place for its files nothing starts`() {
    val lib = FakeLib()
    var why: Started.Failed? = Started.Failed("storage", "")
    val k = BridgeKeeper({ lib }, { val w = why; if (w != null) throw NoPlace(w); config })
    assertEquals(why, k.open("x"))
    assertFalse(k.hangs(why!!) { throw AssertionError("nothing to wait for") })
    assertEquals(emptyList<String>(), lib.calls)
    why = null
    assertTrue(k.open("x") is Started.Running)
  }

  @Test fun `a start that takes long is asked again with the very same configuration`() {
    val lib = FakeLib(listOf(failed("timeout"), failed("timeout")))
    var name = 0
    val k = BridgeKeeper({ lib }, { config.copy(name = "Phone ${name++}") })
    assertEquals(Started.Failed("timeout", "words"), k.open("x"))
    k.open("x")
    assertTrue(k.open("x") is Started.Running)
    assertEquals(1, lib.configs.toSet().size)
    assertEquals(listOf("start", "start", "start"), lib.calls)
    k.close("x")
    k.open("x")
    assertEquals(2, lib.configs.toSet().size) // a new start asks anew
  }

  @Test fun `reads the answer to a stop`() {
    assertNull(Started.stopped("""{"v":1,"ok":true}"""))
    assertEquals(Started.Failed("busy", "words"), Started.stopped(failed("busy")))
    assertEquals(Started.Failed("panic", ""), Started.stopped(null))
    assertEquals(Started.Failed("answer", ""), Started.stopped("no"))
  }

  @Test fun `each failure has its words`() {
    assertEquals(Started.Why.NO_LIBRARY, Started.why("library"))
    for (c in listOf("busy", "running", "stopped", "hung")) assertEquals(Started.Why.STILL_BUSY, Started.why(c))
    assertEquals(Started.Why.SLOW, Started.why("timeout"))
    assertEquals(Started.Why.STORAGE, Started.why("storage"))
    for (c in listOf("start", "panic", "config", "answer", "new")) assertEquals(Started.Why.OTHER, Started.why(c))
  }

  @Test fun `a failure is told and holds nothing`() {
    val lib = FakeLib(listOf(failed("start")))
    val k = keeper(lib)
    assertEquals(Started.Failed("start", "words"), k.open("x"))
    assertFalse(k.alive())
    assertTrue(k.open("x") is Started.Running)
  }

  @Test fun `says each time a bridge that ran is gone, and ends with the library`() {
    val lib = FakeLib()
    val k = keeper(lib)
    assertNull(k.failure())
    k.watch { throw AssertionError("nothing started yet") }
    k.open("x")
    lib.calls.clear()
    listOf("starting", "running", "restarting", "running", "failed", "starting", "running", "stopping", "stopped").forEachIndexed { i, s ->
      lib.changes += """{"v":1,"seq":${i + 1},"state":"$s","port":null,"error":null}"""
    }
    var gone = 0
    k.watch { gone++ }
    assertEquals(2, gone)
    assertEquals((listOf(-1) + (1..8)).map { "after $it" }, lib.calls)
    lib.changes += """{"v":1,"seq":1,"state":"running"}""" // then an answer nobody understands: as good as gone
    k.watch { gone++ }
    assertEquals(3, gone)
  }

  @Test fun `an APK without the library says so`() {
    val k = BridgeKeeper({ object : BridgeLib {
      override fun start(config: String): String = throw UnsatisfiedLinkError("x")
      override fun stop() = ""
      override fun status() = ""
      override fun waitForChange(seq: Long) = ""
    } }, { config })
    assertEquals(Started.Failed("library", ""), k.open("x"))
    assertFalse(k.alive())
  }
}
