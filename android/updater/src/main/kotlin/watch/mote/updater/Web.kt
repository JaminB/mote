package watch.mote.updater

import java.io.IOException
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.security.MessageDigest

/** Why something did not work, in one of the words the page knows (js/host.js). */
class Trouble(val word: String) : Exception(word)

/** Where the note and the app lie. The page can name no address, and a redirect leads nowhere else than [allows]. */
class Source(val note: String, private val files: String, val allows: (URI) -> Boolean) {
  fun apk(n: Note) = "$files/app-v${n.version}/mote-${n.version}.apk"

  companion object {
    private const val FILES = "https://github.com/JaminB/mote/releases/download"
    private val HOSTS = setOf("github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com")
    val GITHUB = Source("$FILES/app-latest/mote-app.manifest", FILES) { it.scheme == "https" && it.host in HOSTS && it.port == -1 && it.userInfo == null }
  }
}

/** Fetches one address: at most so many bytes, in at most so many seconds, and says who asks no closer than "Mote". */
class Web(private val allows: (URI) -> Boolean) {
  fun get(address: String, most: Long, seconds: Long, to: OutputStream, got: (Long) -> Unit = {}) {
    val end = System.nanoTime() + seconds * 1_000_000_000
    try {
      var at = URI.create(address)
      repeat(HOPS) {
        if (!allows(at)) throw Trouble("network")
        val c = at.toURL().openConnection() as HttpURLConnection
        try {
          c.instanceFollowRedirects = false
          c.useCaches = false
          c.connectTimeout = WAIT
          c.readTimeout = WAIT
          c.setRequestProperty("User-Agent", "Mote") // Java's own would name the device and its Android
          c.setRequestProperty("Accept-Encoding", "identity")
          when (c.responseCode) {
            200 -> return copy(c, most, end, to, got)
            301, 302, 303, 307, 308 -> at = at.resolve(c.getHeaderField("Location") ?: throw Trouble("network"))
            404 -> throw Trouble("none")
            else -> throw Trouble("network")
          }
        } finally {
          c.disconnect()
        }
      }
      throw Trouble("network")
    } catch (_: IOException) {
      throw Trouble("network")
    } catch (_: IllegalArgumentException) { // an address that is none
      throw Trouble("network")
    }
  }

  private fun copy(c: HttpURLConnection, most: Long, end: Long, to: OutputStream, got: (Long) -> Unit) {
    var n = 0L
    c.inputStream.use { from ->
      val buffer = ByteArray(64 * 1024)
      while (true) {
        val r = from.read(buffer)
        if (r < 0) return
        n += r
        if (n > most) throw Trouble("signature") // longer than what was signed
        if (System.nanoTime() > end) throw Trouble("network")
        try { to.write(buffer, 0, r) } catch (_: IOException) { throw Trouble("space") }
        got(n)
      }
    }
  }

  private companion object {
    const val HOPS = 5
    const val WAIT = 30_000
  }
}

/** Takes everything and keeps nothing (Java's own is newer than Android 8). */
object Nowhere : OutputStream() {
  override fun write(b: Int) {}
  override fun write(b: ByteArray, off: Int, len: Int) {}
}

/** The SHA-256 of all that is written through it to [to]. */
class Summing(private val to: OutputStream) : OutputStream() {
  private val sum = MessageDigest.getInstance("SHA-256")
  var size = 0L
    private set

  override fun write(b: Int) = write(byteArrayOf(b.toByte()), 0, 1)
  override fun write(b: ByteArray, off: Int, len: Int) {
    to.write(b, off, len)
    sum.update(b, off, len)
    size += len
  }
  override fun flush() = to.flush()
  override fun close() = to.close()

  /** Once: are these the bytes the note is about? */
  fun matches(n: Note) = size == n.size && sum.digest().joinToString("") { "%02x".format(it) } == n.sha256
}
