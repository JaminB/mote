package watch.mote.core

/**
 * The little JSON the app speaks with the bridge library. Android's own org.json is not there on the JVM the tests run
 * on, takes sloppy text and keeps the last of two equal keys; this reader refuses both.
 * Values: Map<String, Any?>, List<Any?>, String, Long, Double, Boolean, null.
 */
object Json {
  const val MAX_LENGTH = 64 * 1024
  const val MAX_DEPTH = 8

  /** The value, or null when the text is not exactly one JSON object. */
  fun readObject(text: String): Map<String, Any?>? = readLong(text, MAX_LENGTH)

  /** The same for an answer of the bridge that may be longer. */
  fun readLong(text: String, max: Int): Map<String, Any?>? {
    if (text.length > max) return null
    return try {
      val r = Reader(text)
      val v = r.value(0)
      r.space()
      @Suppress("UNCHECKED_CAST")
      if (r.at == text.length) v as? Map<String, Any?> else null
    } catch (_: Refused) {
      null
    }
  }

  /** An object of texts, numbers, true, false, null and objects of these. */
  fun write(fields: Map<*, *>): String = fields.entries.joinToString(",", "{", "}") { (k, v) ->
    quote(k as String) + ":" + when (v) {
      is String -> quote(v)
      null, is Boolean, is Int, is Long -> v.toString()
      is Double -> { require(v.isFinite()) { "no number: $k" }; v.toString() }
      is Map<*, *> -> write(v)
      else -> throw IllegalArgumentException("nothing this writes: $k")
    }
  }

  /** Also safe inside a script: no '<', and none of the two line ends that JSON allows and old JavaScript does not. */
  fun quote(s: String): String = buildString {
    append('"')
    for (c in s) {
      if (c == '"' || c == '\\') append('\\').append(c)
      else if (c < ' ' || c == '<' || c == '\u2028' || c == '\u2029' || c.isSurrogate()) append("\\u%04x".format(c.code))
      else append(c)
    }
    append('"')
  }

  private class Refused : Exception()

  private class Reader(val s: String) {
    var at = 0

    fun space() { while (at < s.length && s[at] in " \t\r\n") at++ }

    fun next(): Char = if (at < s.length) s[at++] else throw Refused()

    fun expect(c: Char) { if (next() != c) throw Refused() }

    fun value(depth: Int): Any? {
      if (depth > MAX_DEPTH) throw Refused()
      space()
      return when (val c = next()) {
        '{' -> obj(depth)
        '[' -> list(depth)
        '"' -> text()
        't' -> word("true", true)
        'f' -> word("false", false)
        'n' -> word("null", null)
        else -> if (c == '-' || c in '0'..'9') number() else throw Refused()
      }
    }

    fun word(w: String, v: Any?): Any? {
      if (!s.startsWith(w, at - 1)) throw Refused()
      at += w.length - 1
      return v
    }

    fun obj(depth: Int): Map<String, Any?> {
      val out = LinkedHashMap<String, Any?>()
      space()
      if (at < s.length && s[at] == '}') { at++; return out }
      while (true) {
        space()
        expect('"')
        val k = text()
        space()
        expect(':')
        if (k in out) throw Refused()
        out[k] = value(depth + 1)
        space()
        when (next()) { ',' -> {}; '}' -> return out; else -> throw Refused() }
      }
    }

    fun list(depth: Int): List<Any?> {
      val out = ArrayList<Any?>()
      space()
      if (at < s.length && s[at] == ']') { at++; return out }
      while (true) {
        out += value(depth + 1)
        space()
        when (next()) { ',' -> {}; ']' -> return out; else -> throw Refused() }
      }
    }

    fun text(): String = buildString {
      while (true) {
        when (val c = next()) {
          '"' -> return@buildString
          '\\' -> append(escape())
          else -> if (c < ' ') throw Refused() else append(c)
        }
      }
    }

    fun escape(): Char = when (val c = next()) {
      '"', '\\', '/' -> c
      'b' -> '\b'
      'f' -> '\u000c'
      'n' -> '\n'
      'r' -> '\r'
      't' -> '\t'
      'u' -> {
        var n = 0
        repeat(4) {
          val d = Character.digit(next(), 16)
          if (d < 0) throw Refused()
          n = n * 16 + d
        }
        n.toChar()
      }
      else -> throw Refused()
    }

    fun number(): Any {
      val m = NUMBER.matchAt(s, at - 1) ?: throw Refused()
      at = m.range.last + 1
      return if (m.value.any { it in ".eE" }) m.value.toDouble() else m.value.toLongOrNull() ?: throw Refused()
    }
  }

  private val NUMBER = Regex("""-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?""")
}
