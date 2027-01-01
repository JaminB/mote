package watch.mote.core

import java.io.InputStream

/**
 * What another app hands to Mote: a magnet link, shared text, a file. All of it is a stranger's. The app only looks whether it may be
 * something for Mote at all; the page reads it as it reads what a web page shares (js/routes.js sharedHash), which knows magnet links,
 * info-hashes and share links, and no link that carries a key (a bridge's, a Mote's, a remote's).
 */
sealed class Incoming {
  /** An ordinary start. */
  data object Nothing : Incoming()

  /** For Mote, but not anything it opens: the user is told. */
  data object Refused : Incoming()
  data class Text(val text: String) : Incoming()

  /** A `mote:` address with a connect code. It holds keys: the page asks before it uses one, and nothing prints it. */
  data class Code(val address: String) : Incoming() {
    override fun toString() = "Code"
  }

  /** The address of the other app's file, not read yet. */
  data class File(val address: String) : Incoming()

  companion object {
    private const val VIEW = "android.intent.action.VIEW"
    private const val SEND = "android.intent.action.SEND"
    const val MAX_TEXT = 16384 // as much as the page looks at
    // A .torrent has 20 bytes for each piece and about 100 for each file: 10 MB is one of a hundred thousand files. A larger library
    // file still goes in through the settings.
    const val MAX_FILE = 16 * 1024 * 1024
    const val MAX_CODE = 1024 // a connect code with its name is under half of this
    // The fragment of a connect link (js/connect.js) and nothing else. All of it after "#": Android leaves that out of the
    // intents it writes to the device's log.
    private val CODE = Regex("""mote:#c=[A-Za-z0-9._~&=-]+""")
    private val MAGNET = Regex("""magnet:\?[^\s"'<>\p{Cntrl}]+""", RegexOption.IGNORE_CASE)
    private val BRIDGE = Regex("(?:#|%23)b(?:=|%3d)", RegexOption.IGNORE_CASE)

    fun of(action: String?, data: String?, text: String?): Incoming = when (action) {
      VIEW -> when {
        data == null -> Refused
        data.startsWith("content://") -> File(data)
        MAGNET.matches(data) -> text(data)
        data.length <= MAX_CODE && CODE.matches(data) -> Code(data) // from VIEW alone: shared text is never a code
        else -> Refused
      }
      SEND -> text(text.orEmpty())
      else -> Nothing
    }

    // Written for the page, a character may take six: what does not fit one message is no link.
    private fun text(t: String) =
      if (t.isBlank() || t.length > MAX_TEXT || BRIDGE.containsMatchIn(t) || Json.quote(t).length > Json.MAX_LENGTH - 1024) Refused else Text(t)

    /** "torrent" | "library" by how the bytes begin, whatever the other app says it is; null: neither. */
    fun kind(file: Pieces): String? {
      val bytes = file.from(0, 2)
      return when {
        bytes.size < 2 -> null
        bytes[0] == 'd'.code.toByte() && bytes[1] in '0'.code..'9'.code -> "torrent"
        bytes[0] == 0x1f.toByte() && bytes[1] == 0x8b.toByte() -> "library"
        else -> null
      }
    }

    /** All of a stream, or null when it is longer than max. */
    fun read(from: InputStream, max: Int = MAX_FILE): Pieces? {
      val out = mutableListOf<ByteArray>()
      var size = 0
      while (true) {
        val at = size % Pieces.SIZE
        if (at == 0 && size / Pieces.SIZE == out.size) out += ByteArray(Pieces.SIZE)
        val n = from.read(out.last(), at, Pieces.SIZE - at)
        if (n < 0) return Pieces(out, size)
        size += n
        if (size > max) return null
      }
    }
  }
}

/** A file in memory, in pieces as they came: one long array would be made anew and copied as it grows. */
class Pieces(private val list: List<ByteArray>, val size: Int) {
  /** At most n bytes from at on. */
  fun from(at: Int, n: Int) = ByteArray(minOf(n, size - at)) { list[(at + it) / SIZE][(at + it) % SIZE] }

  companion object {
    const val SIZE = 65536
  }
}

/**
 * Holds what came in until the page asks for it. One thing: a newer one takes its place. Each is handed out once, so that a file
 * which brings the page down does not do so again when the page is back. Main thread only.
 */
class Inbox(private val encode: (ByteArray) -> String) {
  private class Item(val id: Long, val text: String?, val kind: String?, val bytes: Pieces?, val code: String? = null)

  private var last = 0L
  private var waits: Item? = null
  private var given: Item? = null // a file on its way to the page

  fun text(text: String) { waits = Item(++last, text, null, null) }
  fun code(address: String) { waits = Item(++last, null, null, null, address) }
  fun drop() { waits = null }
  fun file(kind: String, bytes: Pieces) { waits = Item(++last, null, kind, bytes) }

  /** The page's calls: `take.next` -> null or what waits; `take.part` -> a file's bytes from `at` on. Null: none of them. */
  fun call(c: Call): String? = when (c.what) {
    "take.next" -> next(c)
    "take.part" -> part(c)
    else -> null
  }

  private fun next(c: Call): String {
    val it = waits
    waits = null
    given = it?.takeIf { x -> x.bytes != null }
    return c.ok(it?.let { x ->
      when {
        x.code != null -> mapOf("code" to x.code)
        x.bytes == null -> mapOf("text" to x.text)
        else -> mapOf("id" to x.id, "kind" to x.kind, "size" to x.bytes.size)
      }
    })
  }

  private fun part(c: Call): String {
    val it = given
    val bytes = it?.bytes
    val at = c.args["at"] as? Long
    if (bytes == null || at == null || c.args["id"] != it.id || at !in 0 until bytes.size) return c.refused("refused")
    val part = bytes.from(at.toInt(), PIECE)
    if (at + part.size == bytes.size.toLong()) given = null
    return c.ok(encode(part))
  }

  companion object {
    const val PIECE = 32768 // a third longer as text, and a message may have 64 KiB
  }
}
