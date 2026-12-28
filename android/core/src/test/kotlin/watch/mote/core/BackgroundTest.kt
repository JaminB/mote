package watch.mote.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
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

  @Test fun `which files those are, never the one that is watched`() {
    val h = "ab".repeat(20)
    fun answer(hash: String, index: String) = """{"items":[{"infoHash":$hash,"files":[{"index":$index,"why":"keep","status":"fetching"},{"index":2,"why":"watching","status":"fetching"},{"index":3,"why":"warm","status":"paused"}]}]}"""
    assertEquals(listOf(Save.Part(h, 1)), Fetching.parts(answer("\"$h\"", "1")))
    assertEquals(emptyList<Save.Part>(), Fetching.parts("""{"items":[{"infoHash":"x"}]}"""))
    for (t in listOf("", answer("\"$h/../x\"", "1"), answer("1", "1"), answer("\"$h\"", "-1"), answer("\"$h\"", "\"1\""), answer("\"$h\"", "1000001"))) assertNull(t, Fetching.parts(t))
  }
}

class BackgroundTest {
  private val b = Background()
  private val film = Doing(playing = true)
  private val load = Doing(fetching = Fetching(1, 1000))
  private val minute = 60_000L

  private fun away(d: Doing): Set<Background.Kind> { b.look(d, 0); return b.visible(false, 0).kinds }

  @Test fun `in sight it needs nothing`() {
    assertEquals(emptySet<Background.Kind>(), b.look(Doing(playing = true, copies = 1, fetching = Fetching(1, 1)), 0).kinds)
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

  @Test fun `nothing begins out of sight, but what was pressed just before leaving`() {
    away(Doing())
    assertEquals(emptySet<Background.Kind>(), b.look(film, Background.ARRIVES).kinds)
    assertEquals(emptySet<Background.Kind>(), b.look(load, minute).kinds)
    for ((late, kind) in listOf(film to PLAYBACK, load to DOWNLOAD)) {
      b.visible(true, 0)
      away(Doing())
      assertEquals(setOf(kind), b.look(late, Background.ARRIVES - 1).kinds)
      assertEquals(setOf(kind), b.look(late.copy(at = 1), minute).kinds)
    }
    b.visible(true, 0)
    away(load)
    assertEquals(setOf(DOWNLOAD), b.look(load.copy(playing = true), minute).kinds)
  }

  @Test fun `leaving has two steps, and the second forgets nothing`() {
    away(Doing())
    b.look(film, 3000)
    assertEquals(setOf(PLAYBACK), b.visible(false, 4000).kinds)
    assertEquals(emptySet<Background.Kind>(), b.look(film, 3000 + Background.STILL).kinds)
  }

  @Test fun `a film that does not move ends, one that moves goes on`() {
    away(film)
    assertEquals(setOf(PLAYBACK), b.look(film, Background.STILL - 1).kinds)
    assertEquals(setOf(PLAYBACK), b.look(film.copy(at = 60), Background.STILL).kinds)
    assertEquals(setOf(PLAYBACK), b.look(film.copy(at = 60), 2 * Background.STILL - 1).kinds)
    assertEquals(emptySet<Background.Kind>(), b.look(film.copy(at = 60), 2 * Background.STILL).kinds)
    assertEquals(emptySet<Background.Kind>(), b.look(film.copy(at = 90), 2 * Background.STILL + 1).kinds)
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
    assertEquals(setOf(PLAYBACK, DOWNLOAD), b.look(load.copy(playing = true), 1000).kinds)
    b.look(load.copy(playing = true), minute)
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

  @Test fun `before Android's six hours are over the download ends, not the film`() {
    val both = load.copy(playing = true)
    away(both)
    assertEquals(setOf(PLAYBACK, DOWNLOAD), b.look(both.copy(at = 1), Background.LIMIT - 1).kinds)
    val end = b.look(both.copy(at = 2), Background.LIMIT)
    assertEquals(setOf(PLAYBACK), end.kinds)
    assertEquals(Told.SIX_HOURS, end.told)
    assertEquals(setOf(PLAYBACK), b.look(both.copy(at = 3), Background.LIMIT + minute).kinds)
    assertTrue(Background.LIMIT < 6 * 60 * minute)
    b.visible(true, 0)
    assertEquals(setOf(DOWNLOAD), away(load))
  }

  @Test fun `Android ends all of it, or lets none begin`() {
    for ((end, why) in listOf(b::timeout to Told.SIX_HOURS, b::refused to Told.REFUSED)) {
      b.visible(true, 0)
      away(load.copy(playing = true))
      assertEquals(Background.State(emptySet(), load.copy(playing = true), why), end())
      assertEquals(emptySet<Background.Kind>(), b.look(film, 1).kinds)
      assertEquals(emptySet<Background.Kind>(), b.visible(false, 2).kinds)
    }
  }

  @Test fun `stop is stop`() {
    away(load.copy(playing = true))
    assertEquals(Background.State(emptySet(), Doing()), b.stop())
    assertEquals(emptySet<Background.Kind>(), b.look(film, 1).kinds)
    b.visible(true, 5)
    assertEquals(setOf(PLAYBACK), away(film))
  }

  @Test fun `a speed in words`() {
    for ((n, w) in listOf(0L to "0 B/s", 999L to "999 B/s", 1000L to "1 kB/s", 999_999L to "999 kB/s", 1_250_000L to "1.2 MB/s")) assertEquals(w, Background.speed(n))
  }
}
