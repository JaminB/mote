package watch.mote.core

import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE

/** The bridge is not to start now: it would run without its files. */
class NoPlace(val why: Started.Failed) : Exception(why.code)

/** Where the bridge's big folders (the cache, kept files) lie: in the app's private storage or in its folder on the shared one. */
enum class Place(val word: String) {
  INSIDE("inside"),
  OUTSIDE("outside"),
  ;

  companion object {
    /** With less than this free inside, the shared storage is taken if it has more. */
    const val ENOUGH = 2_000_000_000L

    /**
     * Up to Android 10 other apps may change files on the shared storage, so there the private one comes first. A place once
     * chosen ([chosen]) stays, whatever the space does later: the bridge would not find its files, and forget them.
     * freeOutside: null when there is no shared storage now. -> null: the chosen one is not there now
     */
    fun choose(sdk: Int, freeInside: Long, freeOutside: Long?, chosen: Place?): Place? = when {
      chosen == OUTSIDE && freeOutside == null -> null
      chosen != null -> chosen
      freeOutside == null -> INSIDE
      sdk >= 30 -> OUTSIDE
      freeInside >= ENOUGH || freeInside >= freeOutside -> INSIDE
      else -> OUTSIDE
    }

    /**
     * The folder for them. The choice is written into [inside], where no other app can change it, before anything uses it.
     * outside: the app's own folder on the shared storage, null when it is not there now.
     */
    fun folder(sdk: Int, inside: File, outside: File?): File {
      val note = File(inside, "place")
      val chosen = try {
        if (note.isFile) note.readText().trim().let { word -> entries.firstOrNull { it.word == word } } else null
      } catch (_: IOException) { // there is one, so nothing may be chosen anew
        throw NoPlace(Started.Failed("storage", ""))
      }
      val place = choose(sdk, inside.usableSpace, outside?.usableSpace, chosen) ?: throw NoPlace(Started.Failed("storage", ""))
      if (chosen == null) write(note, place)
      return if (place == OUTSIDE && outside != null) outside else inside
    }

    /** Whole or not at all: half a note would let the next start choose anew. */
    private fun write(note: File, place: Place) {
      val new = File(note.path + ".new")
      try {
        new.outputStream().use { it.write(place.word.toByteArray()); it.fd.sync() }
        Files.move(new.toPath(), note.toPath(), ATOMIC_MOVE)
      } catch (_: IOException) {
        new.delete()
        throw NoPlace(Started.Failed("start", "this device’s storage takes no more files. Is it full?"))
      }
    }
  }
}
