package watch.mote.core

import org.junit.Assert.assertEquals
import org.junit.Test
import watch.mote.core.Place.INSIDE
import watch.mote.core.Place.OUTSIDE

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
    assertEquals(INSIDE, Place.choose(34, 0, much, "inside"))
    assertEquals(OUTSIDE, Place.choose(29, much, much, "outside"))
    assertEquals(INSIDE, Place.choose(29, much, much, "something else"))
  }

  @Test fun `without shared storage it is the private one`() {
    for (chosen in listOf(null, "inside", "outside")) assertEquals(INSIDE, Place.choose(34, 0, null, chosen))
  }
}
