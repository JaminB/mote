package watch.mote.app

import android.app.Application
import android.content.Context
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.AndroidJUnitRunner
import watch.mote.core.BridgeLib
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread

/** Runs the emulator tests with [TestApp] in the place of MoteApp. All of this is in the test APK, never in Mote's. */
class TestRunner : AndroidJUnitRunner() {
  override fun newApplication(loader: ClassLoader, name: String, context: Context): Application =
    super.newApplication(loader, TestApp::class.java.name, context)
}

class TestApp : MoteApp() {
  // `-e bridge real`: the native library, for RealBridgeTest
  override fun library(): BridgeLib = if (InstrumentationRegistry.getArguments().getString("bridge") == "real") super.library() else FakeBridge

  // a test build has no updater: only a test of it (src/androidTestGithub) puts one in, before the screen is there
  override fun makeExtras(): Extras? = extrasFor?.invoke(this) ?: super.makeExtras()

  companion object {
    @Volatile var extrasFor: ((MoteApp) -> Extras?)? = null
  }
}

/** NOT the bridge: a loopback server that knows one address, to prove how the page reaches one from the WebView. */
object FakeBridge : BridgeLib {
  /** Each token starts so (emulator.sh looks for it in the device's log) and is another at each start. */
  private const val HEAD = "00112233445566778899aabb"
  const val NOTHING = "{\"items\":[]}"
  @Volatile var downloads = NOTHING
  @Volatile var refusesStop = false
  @Volatile var stopTakes = 0L
  @Volatile var answerTakes = 0L // to "stop fetching"
  val FILM = "film ".repeat(200_000)
  @Volatile var token = ""
    private set
  @Volatile var starts = 0
    private set
  @Volatile private var broken = false
  val seen = CopyOnWriteArrayList<String>() // "<Host> <Origin> <path>" of each request
  val changes = CopyOnWriteArrayList<String>() // "<Origin> <path>" of each PUT /gate: what would lift the owner's stop
  @Volatile private var server: ServerSocket? = null
  @Volatile private var now = 0L
  val port get() = server!!.localPort

  override fun start(config: String): String {
    val s = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    broken = false
    starts++
    token = HEAD + "%08x".format(starts)
    server = s
    now++
    thread(isDaemon = true) { while (true) { val c = try { s.accept() } catch (_: Exception) { break }; thread(isDaemon = true) { try { answer(c) } catch (_: IOException) {} /* the app hung up, as it may */ } } }
    return """{"v":1,"ok":true,"port":${s.localPort},"token":"$token","bridge":"0.0.0"}"""
  }

  private fun answer(c: java.net.Socket) = c.use {
    val from = it.getInputStream().bufferedReader()
    val lines = generateSequence(from::readLine).takeWhile(String::isNotEmpty).toList()
    if (lines.isEmpty()) return@use
    fun header(name: String) = lines.firstOrNull { l -> l.startsWith("$name:", ignoreCase = true) }?.substringAfter(':')?.trim()
    val path = lines[0].split(' ')[1]
    val told = if (path.endsWith("/downloads/stop")) String(CharArray(header("Content-Length")?.toInt() ?: 0) { from.read().toChar() }) else ""
    seen += "${header("Host")} ${header("Origin")} $path$told"
    if (lines[0].startsWith("PUT ") && "/gate" in path) changes += "${header("Origin")} $path"
    if (path == "/$token/downloads/stop") Thread.sleep(answerTakes)
    val (code, body) = when (path) {
      "/$token/ping" -> "200 OK" to "pong"
      "/$token/downloads" -> "200 OK" to downloads
      "/$token/downloads/stop" -> if (refusesStop) "500 Internal Server Error" to "" else { downloads = NOTHING; "200 OK" to downloads }
      "/$token/t/${"a".repeat(40)}/2" -> "200 OK" to FILM
      "/$token/t/${"b".repeat(40)}/2" -> "200 OK" to "" // says it is as long as the other, and ends
      "/$token/t/${"d".repeat(40)}/2" -> "200 OK" to "" // larger than any disk
      else -> "404 Not Found" to ""
    }
    it.getOutputStream().write(
      "HTTP/1.1 $code\r\nAccess-Control-Allow-Origin: https://appassets.androidplatform.net\r\nContent-Length: ${if ("/t/bbb" in path) FILM.length.toLong() else if ("/t/ddd" in path) 1_000_000_000_000_000 else body.length.toLong()}\r\nConnection: close\r\n\r\n$body".toByteArray(),
    )
  }

  override fun stop(): String { Thread.sleep(stopTakes); server?.close(); server = null; now++; return """{"v":1,"ok":true}""" }
  /** As when the bridge breaks down by itself: its port is free. */
  fun breakDown() { broken = true; stop() }
  override fun waitForChange(seq: Long): String { // a change is seen within a moment
    while (now == seq) Thread.sleep(50)
    return status()
  }
  override fun status() = """{"v":1,"seq":$now,"state":"${if (broken) "failed" else if (server == null) "stopped" else "running"}","port":null,"error":null}"""
}
