package watch.mote.updater

import com.sun.net.httpserver.HttpServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import watch.mote.core.Call
import watch.mote.core.Json
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.URI
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.Signature

/** Throwaway keys, a server on this computer, and a phone that writes down what it is asked. */
class UpdaterTest {
  @get:Rule val folder = TemporaryFolder()

  private fun pair(): KeyPair = KeyPairGenerator.getInstance("Ed25519").generateKeyPair()
  private val ours = pair()
  private val check = { text: ByteArray, signature: ByteArray -> Signature.getInstance("Ed25519").run { initVerify(ours.public); update(text); verify(signature) } }
  private val apk = "not really an app, but long enough to come in more than one piece. ".repeat(4000).toByteArray()

  private fun sum(b: ByteArray) = MessageDigest.getInstance("SHA-256").digest(b).joinToString("") { "%02x".format(it) }
  private fun signed(text: String, with: KeyPair = ours): ByteArray {
    val s = Signature.getInstance("Ed25519").run { initSign(with.private); update(text.toByteArray()); sign() }
    return ("ed25519 " + s.joinToString("") { "%02x".format(it) } + "\n" + text).toByteArray()
  }
  private fun text(version: String = "0.2.0", code: Int = 2000, size: Int = apk.size, sha: String = sum(apk), file: String = version, date: String = "2026-12-03") =
    "mote-app-manifest 1\nversion $version\ncode $code\ndate $date\nsize $size\nsha256 $sha mote-$file.apk\n"

  // the server: path -> code, headers, body
  private class Answer(val code: Int, val body: ByteArray = ByteArray(0), val to: String? = null)
  private val answers = HashMap<String, Answer>()
  private val asked = ArrayList<String>()
  private val agents = HashSet<String?>()
  private val server = HttpServer.create(InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 0)
  private val base get() = "http://127.0.0.1:${server.address.port}"

  @Before fun start() {
    server.createContext("/") { x ->
      x.use {
        asked += x.requestURI.path
        agents += x.requestHeaders.getFirst("User-Agent")
        val a = answers[x.requestURI.path] ?: Answer(404)
        a.to?.let { to -> x.responseHeaders.add("Location", to) }
        x.sendResponseHeaders(a.code, if (a.body.isEmpty()) -1 else a.body.size.toLong())
        if (a.body.isNotEmpty()) x.responseBody.write(a.body)
      }
    }
    server.start()
    offers(signed(text()))
  }

  @After fun stop() = server.stop(0)

  private fun offers(note: ByteArray, app: ByteArray = apk, version: String = "0.2.0") {
    answers["/app-latest/mote-app.manifest"] = Answer(200, note)
    answers["/app-v$version/mote-$version.apk"] = Answer(200, app)
  }

  private inner class Pretend : Phone {
    override var self = App("watch.mote.app", "0.1.0", 1000, setOf("k"))
    var inside: App? = App("watch.mote.app", "0.2.0", 2000, setOf("k"))
    var busy = false
    var allowed = true
    var asks = 0
    var answers: String? = null
    var breaks: Exception? = null
    val installed = ArrayList<ByteArray>()
    override fun look(file: java.io.File) = inside
    override fun busy() = busy
    override fun mayInstall() = allowed
    override fun ask() { asks++ }
    override fun install(size: Long, fill: (OutputStream) -> Boolean, ended: (String?) -> Unit) {
      breaks?.let { throw it }
      val to = ByteArrayOutputStream()
      if (fill(to)) installed += to.toByteArray()
      ended(answers)
    }
  }

  private val phone = Pretend()
  private val kept = HashMap<String, String>()
  private var now = 1_000_000_000_000L
  private val said = ArrayList<Map<String, Any?>>()
  private var waiting: ArrayList<() -> Unit>? = null // set: what is to run waits here

  private fun updater() = Updater(
    source = Source("$base/app-latest/mote-app.manifest", base) { it.host == "127.0.0.1" },
    check = check,
    phone = phone,
    memory = object : Memory {
      override fun get(key: String) = kept[key]
      override fun set(key: String, value: String) { kept[key] = value }
    },
    folder = folder.root.resolve("update"),
    run = { work -> waiting?.add(work) ?: work() },
    clock = { now },
    say = { said += it },
  )

  private val file get() = folder.root.resolve("update/update.apk")
  private fun Updater.ask(what: String, args: Map<String, Any?> = emptyMap()) = Json.readObject(call(Call(1, what, args))!!)!!
  private fun Updater.now() = state().let { listOf(it["phase"], it["version"], it["error"]) }
  private fun Updater.toReady() = apply { ask("update.check"); ask("update.install"); assertEquals(listOf("ready", "0.2.0", null), now()) }

  @Test fun `looks, fetches and installs, each only when asked`() {
    val u = updater()
    assertEquals(listOf("idle", null, null), u.now())
    u.ask("update.check")
    assertEquals(listOf("found", "0.2.0", null), u.now())
    assertEquals(apk.size.toLong(), u.state()["size"])
    assertEquals(listOf("/app-latest/mote-app.manifest"), asked)
    u.ask("update.install")
    assertEquals(listOf("ready", "0.2.0", null), u.now())
    assertEquals(emptyList<ByteArray>(), phone.installed)
    assertEquals(sum(apk), sum(file.readBytes()))
    u.ask("update.install")
    assertEquals(listOf(sum(apk)), phone.installed.map(::sum))
    assertEquals(setOf("checking", "found", "downloading", "ready"), said.map { it["phase"] }.toSet())
    assertTrue(said.mapNotNull { it["done"] as Double? }.let { it.isNotEmpty() && it == it.sorted() && it.last() == 1.0 })
    assertEquals(setOf<String?>("Mote"), agents)
    assertNull(u.call(Call(1, "save.file", emptyMap())))
  }

  @Test fun `takes no note but one that Mote signed`() {
    val good = text()
    for (bad in listOf(signed(good, pair()), good.toByteArray(), ByteArray(0), signed(good) + 'x'.code.toByte(), signed(good).copyOf(200), ByteArray(5000), "<html>".toByteArray())) {
      kept.clear()
      offers(bad)
      val u = updater()
      u.ask("update.check")
      assertEquals(listOf("failed", null, "signature"), u.now())
      assertNull(kept["note"])
      assertNull(u.state()["at"])
      u.ask("update.install")
      assertEquals("failed", u.now()[0])
    }
    assertEquals(emptyList<String>(), asked.filter { it.endsWith(".apk") })
  }

  @Test fun `a signed text that is no note for the app is none`() {
    fun read(t: String) = Note.read(signed(t), check)
    assertEquals("2026-12-03", read(text())!!.date)
    assertEquals("0.2.0", read(text() + "x-later something this app does not know\nx-2 b\n")!!.version) // room for later
    // as many bytes as the note may have, and one more (scripts/app-release.mjs has the same limit)
    fun long(size: Int) = generateSequence(text()) { it + "x-a " + "b".repeat(minOf(200, size - 137 - it.length - 5).coerceAtLeast(1)) + "\n" }.first { it.length + 137 >= size }
    assertEquals(listOf(4096, 4097), listOf(4096, 4097).map { signed(long(it)).size })
    assertEquals("0.2.0", read(long(4096))!!.version)
    assertNull(read(long(4097)))
    for (t in listOf(
      "mote-bridge-manifest 1\nversion 0.2.0\n", text() + "more\n", text().dropLast(1), "\n" + text(), text().replace("\n", "\r\n"),
      text(code = 2001), text(file = "0.3.0"), text(version = "0.02.0"), text(version = "0.2"), text(version = "0.0.0", code = 0), text(size = 0), text(date = "2026-02-30"), text(date = "2026-13-01"), text(date = "2026-1-01"), text(date = ""), text().replace("date 2026-12-03\n", ""),
      "x-a b\n" + text(), text() + "x-a\n", text() + "x-a b", text() + "x-A b\n", text() + "x-a \u00e9\n", text() + "x-a b\nmore\n", text(sha = "A".repeat(64)),
    )) assertNull(t, read(t))
    // the signature comes first: nothing else is looked at
    val asked = ArrayList<String>()
    assertNull(Note.read(signed(text())) { t, s -> asked += String(t); assertEquals(64, s.size); false })
    assertEquals(listOf(text()), asked)
  }

  @Test fun `the same or an older version is never offered, however well it is signed`() {
    for ((version, code, ends) in listOf(Triple("0.1.0", 1000, "latest"), Triple("0.0.9", 9, "failed"))) {
      kept.clear()
      offers(signed(text(version, code)), version = version)
      val u = updater()
      u.ask("update.check")
      u.ask("update.install")
      assertEquals(listOf(ends, null, if (ends == "failed") "old" else null), u.now())
      // a note from before this very version, as after an install by hand, is no answer
      assertEquals(if (ends == "failed") listOf(null, null, null) else listOf(now, version, "2026-12-03"), u.state().let { listOf(it["at"], it["named"], it["dated"]) })
    }
    assertEquals(emptyList<String>(), asked.filter { it.endsWith(".apk") })
  }

  @Test fun `an old note takes nothing back`() {
    val u = updater()
    u.ask("update.check")
    val at = u.state()["at"]
    offers(signed(text("0.1.0", 1000)), version = "0.1.0")
    now += 5000
    u.ask("update.check")
    assertEquals(listOf("failed", "0.2.0", "old"), u.now())
    assertEquals(at, u.state()["at"]) // no answer: the page still shows when the last one was
    val again = updater() // it is still known after a new start, also with the old note there
    now += 2 * 86_400_000L
    again.opened()
    assertEquals(listOf("found", "0.2.0", null), again.now())
  }

  @Test fun `a file that is not the signed one is refused and deleted`() {
    for (bad in listOf(apk.copyOf(apk.size - 1), apk + 1, apk.clone().also { it[7] = 1 })) {
      offers(signed(text()), bad)
      val u = updater()
      u.ask("update.check")
      u.ask("update.install")
      assertEquals(listOf("failed", "0.2.0", "signature"), u.now())
      assertEquals(emptyList<String>(), folder.root.resolve("update").list()!!.toList())
    }
    assertEquals(0, phone.installed.size)
  }

  @Test fun `the signed file must be this very app, newer, with its own key`() {
    val good = phone.inside!!
    for (bad in listOf(
      null, good.copy(name = "watch.mote.other"), good.copy(keys = setOf("x")), good.copy(keys = emptySet()), good.copy(keys = setOf("k", "x")),
      good.copy(version = "0.3.0"), good.copy(code = 2001), good.copy(code = 1000),
    )) {
      phone.inside = bad
      val u = updater()
      u.ask("update.check")
      u.ask("update.install")
      assertEquals(listOf("failed", "0.2.0", "signature"), u.now())
      assertFalse(file.exists())
    }
    // an app without any key that can be read is no match either
    phone.self = phone.self.copy(keys = emptySet())
    phone.inside = good.copy(keys = emptySet())
    updater().run { ask("update.check"); ask("update.install"); assertEquals("failed", now()[0]) }
  }

  @Test fun `a file changed between the check and the install is not installed`() {
    val u = updater().toReady()
    file.writeBytes(apk.clone().also { it[9] = 1 })
    u.ask("update.install")
    assertEquals(listOf("failed", "0.2.0", "signature"), u.now())
    assertFalse(file.exists())
    u.ask("update.check")
    assertEquals("found", u.now()[0])
    assertEquals(0, phone.installed.size)
  }

  @Test fun `never while something plays, and not without leave`() {
    val u = updater().toReady()
    phone.busy = true
    u.ask("update.install")
    assertEquals(listOf("ready", "0.2.0", "busy"), u.now())
    phone.busy = false
    u.ask("update.install", mapOf("busy" to true)) // the page knows of something
    assertEquals("busy", u.now()[2])
    phone.allowed = false
    u.ask("update.install")
    assertEquals(listOf("ready", "0.2.0", "permission"), u.now())
    assertEquals(1, phone.asks)
    assertEquals(0, phone.installed.size)
    phone.allowed = true
    u.ask("update.install")
    assertEquals(listOf("ready", "0.2.0", null), u.now())
    assertEquals(1, phone.installed.size)
  }

  @Test fun `what Android says about it`() {
    val u = updater().toReady()
    phone.answers = "refused"
    u.ask("update.install")
    assertEquals(listOf("ready", "0.2.0", "refused"), u.now()) // the file is good: it can be tried again
    phone.answers = null // the user said no
    u.ask("update.install")
    assertEquals(listOf("ready", "0.2.0", null), u.now())
    phone.breaks = IllegalStateException()
    u.ask("update.install")
    assertEquals(listOf("failed", "0.2.0", "refused"), u.now())
  }

  @Test fun `the next start checks what the last one left`() {
    updater().toReady()
    val u = updater()
    u.opened()
    assertEquals(listOf("ready", "0.2.0", null), u.now())
    file.writeBytes(ByteArray(3))
    folder.root.resolve("update/update.part").writeBytes(ByteArray(3))
    val other = updater()
    other.opened()
    assertEquals(listOf("found", "0.2.0", null), other.now())
    assertEquals(0, folder.root.resolve("update").list()!!.size)
    kept["note"] = String(signed(text("0.9.0", 9000), pair()), Charsets.ISO_8859_1) // somebody wrote into it
    updater().run { opened(); assertEquals(listOf("idle", null, null), now()) }
  }

  @Test fun `after the update nothing of it is left`() {
    updater().toReady()
    phone.self = phone.self.copy(version = "0.2.0", code = 2000)
    val u = updater()
    u.opened()
    assertEquals(listOf("idle", null, null), u.now())
    assertFalse(file.exists())
  }

  @Test fun `a newer note makes the old file void`() {
    val u = updater().toReady()
    offers(signed(text("0.3.0", 3000)), version = "0.3.0")
    u.ask("update.check")
    assertEquals(listOf("found", "0.3.0", null), u.now())
    assertFalse(file.exists())
  }

  @Test fun `by itself it looks once a day, fetches nothing, and not at all when turned off`() {
    val u = updater()
    u.opened()
    assertEquals(listOf("found", "0.2.0", null), u.now())
    assertEquals(now, u.state()["at"])
    u.opened()
    now += 86_400_000L - 1
    u.opened()
    assertEquals(1, asked.size)
    now += 1
    u.opened()
    assertEquals(2, asked.size)
    now -= 10 * 86_400_000L // the clock was set back
    u.opened()
    assertEquals(3, asked.size)
    assertEquals(false, (u.ask("update.auto", mapOf("on" to false))["value"] as Map<*, *>)["auto"])
    now += 100 * 86_400_000L
    u.opened()
    updater().opened()
    assertEquals(3, asked.size)
    u.ask("update.check") // a press still does
    assertEquals(4, asked.size)
    assertEquals(true, (u.ask("update.auto", mapOf("on" to true))["value"] as Map<*, *>)["auto"])
    assertEquals(false, u.ask("update.auto", mapOf("on" to "yes"))["ok"])
    assertEquals(0, asked.count { it.endsWith(".apk") })
  }

  @Test fun `a daily look that fails says nothing, a press says why`() {
    for ((answer, word) in listOf(Answer(404) to "none", Answer(500) to "network", Answer(302, to = "http://localhost/x") to "network", Answer(302, to = "/app-latest/mote-app.manifest") to "network", Answer(302) to "network", Answer(302, to = "ht tp:") to "network")) {
      answers["/app-latest/mote-app.manifest"] = answer
      kept.clear()
      val u = updater()
      u.opened()
      assertEquals(listOf("idle", null, null), u.now())
      u.ask("update.check")
      assertEquals(listOf("failed", null, word), u.now())
    }
    stop()
    updater().run { ask("update.check"); assertEquals("network", now()[2]) }
  }

  @Test fun `follows a redirect to a place that is allowed`() {
    answers["/app-latest/mote-app.manifest"] = Answer(302, to = "$base/there")
    answers["/there"] = Answer(200, signed(text()))
    updater().run { ask("update.check"); assertEquals("found", now()[0]) }
  }

  @Test fun `one thing at a time`() {
    waiting = ArrayList()
    val u = updater()
    u.ask("update.check")
    u.ask("update.check")
    u.opened()
    assertEquals("checking", u.now()[0])
    assertEquals(1, waiting!!.size)
    waiting!!.single()()
    assertEquals("found", u.now()[0])
  }

  @Test fun `a press during the daily look is heard, and comes after it`() {
    fun during(u: Updater, vararg press: String): List<Any?> {
      waiting = ArrayList()
      now += 86_400_000L
      u.opened()
      for (p in press) assertEquals("checking", (u.ask(p)["value"] as Map<*, *>)["phase"])
      while (waiting!!.isNotEmpty()) waiting!!.removeAt(0)()
      waiting = null
      return u.now()
    }
    val note = "/app-latest/mote-app.manifest"
    // "check": that look is the answer, one request
    assertEquals(listOf("found", "0.2.0", null), during(updater(), "update.check", "update.check"))
    assertEquals(listOf(note), asked)
    offers(signed(text("0.1.0", 1000)))
    kept.clear()
    assertEquals(listOf("latest", null, null), during(updater(), "update.check"))
    offers(signed(text(), pair()))
    assertEquals(listOf("failed", null, "signature"), during(updater(), "update.check"))
    // not the day for a look: the press does its own
    offers(signed(text()))
    val u = updater()
    kept["auto"] = "no"
    asked.clear()
    assertEquals(listOf("found", "0.2.0", null), during(u, "update.check"))
    assertEquals(listOf(note), asked)
    kept.remove("auto")
    // the others run after it, also when it failed
    answers[note] = Answer(500)
    assertEquals(listOf("ready", "0.2.0", null), during(u, "update.install"))
    assertEquals(0, phone.installed.size)
    phone.busy = true
    assertEquals(listOf("ready", "0.2.0", "busy"), during(u, "update.install"))
    phone.busy = false
    assertEquals(listOf("ready", "0.2.0", null), during(u, "update.install"))
    assertEquals(1, phone.installed.size)
    // it finds another one than the button named: that is offered, not fetched
    offers(signed(text("0.3.0", 3000)), version = "0.3.0")
    asked.clear()
    assertEquals(listOf("found", "0.3.0", null), during(u, "update.install"))
    assertEquals(listOf(note), asked)
    assertEquals(1, phone.installed.size)
  }

  @Test fun `GitHub alone, over https`() {
    val ok = Source.GITHUB.allows
    assertEquals("https://github.com/JaminB/mote/releases/download/app-v0.2.0/mote-0.2.0.apk", Source.GITHUB.apk(Note.read(signed(text()), check)!!))
    for (a in listOf(Source.GITHUB.note, "https://release-assets.githubusercontent.com/x?a=b%2Fc", "https://objects.githubusercontent.com/x")) assertTrue(a, ok(URI.create(a)))
    for (a in listOf("http://github.com/x", "https://github.com:444/x", "https://u@github.com/x", "https://github.com.evil.example/x", "https://raw.githubusercontent.com/x", "file:///x")) assertFalse(a, ok(URI.create(a)))
  }

  @Test fun `a full disk is said, and bounds hold`() {
    val web = Web { true }
    fun word(work: () -> Unit) = try { work(); null } catch (t: Trouble) { t.word }
    val full = object : OutputStream() { override fun write(b: Int) = throw IOException("full") }
    val at = "$base/app-v0.2.0/mote-0.2.0.apk"
    assertEquals("space", word { web.get(at, 1L shl 30, 60, full) })
    assertEquals("signature", word { web.get(at, 10, 60, Nowhere) })
    assertEquals("network", word { web.get(at, 1L shl 30, -1, Nowhere) })
    offers(signed(text(size = 2_000_000_000).replace("size 2000000000", "size 9999999999")))
    phone.inside = null
    val u = updater()
    u.ask("update.check")
    u.ask("update.install")
    assertEquals("failed", u.now()[0]) // no room for three of it, or not the file
    Summing(Nowhere).use { it.write(65); assertEquals(1, it.size) }
    Nowhere.write(1)
  }
}
