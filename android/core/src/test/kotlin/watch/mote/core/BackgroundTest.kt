package watch.mote.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import watch.mote.core.Background.Kind.DOWNLOAD
import watch.mote.core.Background.Kind.PLAYBACK
import watch.mote.core.Background.Told

class FetchingTest {
  private fun file(why: String, status: String, down: String) = """{"index":0,"path":"a","why":"$why","status":"$status","down":$down,"eta":null}"""
  private fun list(vararg files: String) = """{"at":1,"quiet":false,"items":[{"name":"a","files":[${files.joinToString(",")}]},{"state":"resolving","files":[]}]}"""

  @Test fun `counts what the user asked for, not what is streamed or paused`() {
    assertEquals(
      Fetching(3, 1500),
      Fetching.read(list(file("keep", "fetching", "1000"), file("warm", "fetching", "500.7"), file("keep", "waiting", "0"), file("keep", "paused", "0"), file("watching", "fetching", "9"), file("peek", "fetching", "9"))),
    )
    assertEquals(Fetching.NONE, Fetching.read("""{"items":[]}"""))
  }

  @Test fun `a long list is read, an odd one is none`() {
    assertEquals(2000, Fetching.read(list(*Array(2000) { file("keep", "fetching", "1") }))!!.files)
    for (t in listOf("", "{}", """{"items":1}""", "[]")) assertNull(t, Fetching.read(t))
    assertEquals(Fetching(1, 0), Fetching.read("""{"items":[1,{"files":1},{"files":[2,{"why":"keep","down":"x"}]}]}"""))
    assertEquals(Fetching(1, 0), Fetching.read(list(file("keep", "fetching", "-5"))))
  }
}

class BackgroundTest {
  private val b = Background()
  private val film = Doing(playing = true)
  private val load = Doing(fetching = Fetching(1, 1000))
  private val minute = 60_000L

  private fun away(d: Doing): Set<Background.Kind> { b.look(d, 0); return b.visible(false, 0).kinds }

  @Test fun `in sight it needs nothing`() {
    assertEquals(emptySet<Background.Kind>(), b.look(Doing(true, 1, Fetching(1, 1)), 0).kinds)
  }

  @Test fun `out of sight only what is going on, as what it is`() {
    assertEquals(emptySet<Background.Kind>(), away(Doing()))
    b.visible(true, 0)
    assertEquals(setOf(PLAYBACK), away(film))
    b.visible(true, 0)
    assertEquals(setOf(DOWNLOAD), away(load))
    b.visible(true, 0)
    assertEquals(setOf(DOWNLOAD), away(Doing(copies = 1)))
    assertEquals(emptySet<Background.Kind>(), b.visible(true, 0).kinds)
  }

  @Test fun `nothing begins out of sight`() {
    away(Doing())
    assertEquals(emptySet<Background.Kind>(), b.look(film, minute).kinds)
    assertEquals(emptySet<Background.Kind>(), b.look(load, minute).kinds)
    b.visible(true, 0)
    away(load)
    assertEquals(setOf(DOWNLOAD), b.look(load.copy(playing = true), minute).kinds)
  }

  @Test fun `a pause between two songs does not end it, a long one does`() {
    away(film)
    assertEquals(setOf(PLAYBACK), b.look(Doing(), Background.BETWEEN - 1).kinds)
    assertEquals(setOf(PLAYBACK), b.look(film, Background.BETWEEN).kinds)
    assertEquals(setOf(PLAYBACK), b.look(Doing(), 2 * Background.BETWEEN - 1).kinds)
    assertEquals(emptySet<Background.Kind>(), b.look(Doing(), 2 * Background.BETWEEN).kinds)
    assertEquals(emptySet<Background.Kind>(), b.look(film, 3 * Background.BETWEEN).kinds)
  }

  @Test fun `with its page gone a film has ended`() {
    away(load.copy(playing = true))
    assertEquals(setOf(DOWNLOAD), b.look(load.copy(page = false), 1).kinds)
  }

  @Test fun `the download behind a film goes on after it, and ends when it is done`() {
    away(film)
    assertEquals(setOf(PLAYBACK, DOWNLOAD), b.look(load.copy(playing = true), minute).kinds)
    assertEquals(setOf(DOWNLOAD), b.look(load, 3 * minute).kinds)
    val end = b.look(Doing(), 4 * minute)
    assertEquals(emptySet<Background.Kind>(), end.kinds)
    assertNull(end.told)
  }

  @Test fun `a download that gets nothing ends with a word`() {
    away(load)
    val none = Doing(fetching = Fetching(1, 0))
    b.look(load, 5 * minute)
    assertEquals(setOf(DOWNLOAD), b.look(none, 5 * minute + Background.NOTHING - 1).kinds)
    val end = b.look(none, 5 * minute + Background.NOTHING)
    assertEquals(emptySet<Background.Kind>(), end.kinds)
    assertEquals(Told.NOTHING_COMES, end.told)
    assertEquals(emptySet<Background.Kind>(), b.look(load, 60 * minute).kinds)
    assertNull(b.visible(true, 0).told)
  }

  @Test fun `Android's six hours end the download, not the film`() {
    away(load.copy(playing = true))
    b.look(load.copy(playing = true), minute)
    val end = b.timeout()
    assertEquals(setOf(PLAYBACK), end.kinds)
    assertEquals(Told.SIX_HOURS, end.told)
    assertEquals(setOf(PLAYBACK), b.look(load.copy(playing = true), 2 * minute).kinds)
    b.visible(true, 0)
    assertEquals(setOf(DOWNLOAD), away(load))
  }

  @Test fun `stop is stop`() {
    away(load.copy(playing = true))
    assertEquals(Background.State(emptySet(), Doing()), b.stop())
    assertEquals(emptySet<Background.Kind>(), b.look(film, minute).kinds)
  }

  @Test fun `a speed in words`() {
    for ((n, w) in listOf(0L to "0 B/s", 999L to "999 B/s", 1000L to "1 kB/s", 999_999L to "999 kB/s", 1_250_000L to "1.2 MB/s")) assertEquals(w, Background.speed(n))
  }
}
