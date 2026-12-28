package watch.mote.updater

/**
 * The signed note that says which version of the app is the newest (scripts/app-release.mjs writes it):
 *
 *     ed25519 <128 hex digits: the signature of every byte after this line>
 *     mote-app-manifest 1
 *     version <x.y.z>
 *     code <version code>
 *     size <bytes of the APK>
 *     sha256 <64 hex digits> mote-<x.y.z>.apk
 */
class Note private constructor(val version: String, val code: Int, val size: Long, val sha256: String) {
  companion object {
    const val MOST = 4096
    private const val PART = "(0|[1-9][0-9]{0,2})"
    private const val VERSION = "$PART\\.$PART\\.$PART"
    private val HEAD = Regex("ed25519 ([0-9a-f]{128})\n")
    private val TEXT = Regex("mote-app-manifest 1\nversion ($VERSION)\ncode ([1-9][0-9]{0,9})\nsize ([1-9][0-9]{0,9})\nsha256 ([0-9a-f]{64}) mote-($VERSION)\\.apk\n")

    /** The signature first: nothing in the text is read before it holds. Null: not signed by Mote, or no such note. */
    fun read(signed: ByteArray, check: (text: ByteArray, signature: ByteArray) -> Boolean): Note? {
      if (signed.size > MOST) return null
      val all = String(signed, Charsets.ISO_8859_1) // a character for each byte
      val head = HEAD.matchAt(all, 0) ?: return null
      val signature = ByteArray(64) { head.groupValues[1].substring(it * 2, it * 2 + 2).toInt(16).toByte() }
      if (!check(signed.copyOfRange(head.value.length, signed.size), signature)) return null
      val v = TEXT.matchEntire(all.substring(head.value.length))?.groupValues ?: return null
      val code = v[2].toInt() * 1_000_000 + v[3].toInt() * 1_000 + v[4].toInt()
      if (v[5] != code.toString() || v[8] != v[1]) return null
      return Note(v[1], code, v[6].toLong(), v[7])
    }
  }
}
