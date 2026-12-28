package watch.mote.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import watch.mote.core.Place.INSIDE
import watch.mote.core.Place.OUTSIDE
import java.io.File

class PlacesTest {
  private val much = Place.ENOUGH
  private val little = Place.ENOUGH - 1

  @Test fun `up to Android 10 the private storage while it has room`() {
    for (sdk in 26..29) {
      assertEquals(INSIDE, Place.choose(sdk, much, 100 * much, null))
      assertEquals(INSIDE, Place.choose(sdk, little, little, null)) // one and the same disk, as on most phones
      assertEquals(OUTSIDE, Place.choose(sdk, little, much, null))
    }
    assertEquals(OUTSIDE, Place.choose(30, much, much, null))
  }

  @Test fun `once chosen it stays, also after an update of Android`() {
    assertEquals(INSIDE, Place.choose(34, 0, much, INSIDE))
    assertEquals(OUTSIDE, Place.choose(29, much, much, OUTSIDE))
  }

  @Test fun `without shared storage it is the private one`() {
    for (chosen in listOf(null, INSIDE)) assertEquals(INSIDE, Place.choose(34, 0, null, chosen))
  }

  @Test fun `a chosen place that is not there now is not replaced`() {
    assertNull(Place.choose(34, much, null, OUTSIDE))
  }

  @get:Rule val tmp = TemporaryFolder()
  private val inside by lazy { tmp.newFolder("in") }
  private val outside by lazy { tmp.newFolder("out") }
  private val note by lazy { File(inside, "place") }
  private fun failure(out: File?) = assertThrows(NoPlace::class.java) { Place.folder(34, inside, out) }.why

  @Test fun `the choice is written down once and kept`() {
    assertEquals(outside, Place.folder(34, inside, outside))
    assertEquals("outside", note.readText())
    assertEquals(outside, Place.folder(26, inside, outside))
    note.writeText("inside\n")
    assertEquals(inside, Place.folder(34, inside, outside))
    assertEquals("inside\n", note.readText())
    assertEquals(listOf("place"), inside.list()!!.toList())
  }

  @Test fun `shared storage that is gone for a moment starts nothing and changes nothing`() {
    note.writeText("outside")
    assertEquals(Started.Why.STORAGE, Started.why(failure(null).code))
    assertEquals("outside", note.readText())
    assertEquals(outside, Place.folder(34, inside, outside))
  }

  @Test fun `one that never was there leaves the private one for good`() {
    assertEquals(inside, Place.folder(34, inside, null))
    assertEquals(inside, Place.folder(34, inside, outside))
  }

  @Test fun `an empty or odd note is none, and is written anew`() {
    for (odd in listOf("", "outs", "OUTSIDE", "/sdcard")) {
      note.writeText(odd)
      assertEquals(odd, outside, Place.folder(34, inside, outside))
      assertEquals(odd, "outside", note.readText())
    }
  }

  @Test fun `a note that cannot be written is a failure with words, and leaves nothing behind`() {
    assertTrue(File(note, "in the way").mkdirs()) // moving the new note there fails
    val why = failure(outside)
    assertEquals("start", why.code)
    assertTrue(why.message.isNotEmpty())
    assertEquals(listOf("place"), inside.list()!!.toList())
    assertTrue(note.deleteRecursively())
    assertTrue(File(inside, "place.new/in the way").mkdirs()) // it cannot even be begun
    assertEquals(why, failure(outside))
    assertFalse(note.exists())
  }
}
