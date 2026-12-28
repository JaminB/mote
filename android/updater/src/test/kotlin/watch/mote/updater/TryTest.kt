package watch.mote.updater

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.concurrent.thread

class TryTest {
  private val did = ArrayList<String>()
  private var took = 0L

  /** busy: its answer to each look, the last one for all that follow. */
  private fun Try.goes(vararg busy: Boolean, wait: Long = 0, meanwhile: () -> Unit = {}): Try.Then {
    did.clear()
    var looks = 0
    val began = System.nanoTime()
    return go(wait, { did += "main"; it() }, { busy[minOf(looks++, busy.size - 1)] }, { did += "aside"; meanwhile() }, { did += "hand" })
      .also { took = (System.nanoTime() - began) / 1_000_000 }
  }

  @Test fun `the page is put away, then it waits, then the file is handed over`() {
    assertEquals(Try.Then.INSTALL, Try().goes(false, wait = 200))
    assertEquals(listOf("main", "aside", "main", "hand"), did)
    assertTrue("$took", took >= 190)
  }

  @Test fun `what plays before it ends it there, also when it is over a moment later`() {
    assertEquals(Try.Then.BUSY, Try().goes(true, false, wait = 60_000))
    assertEquals(listOf("main"), did) // the page was never put away, and nothing is handed over under it
    assertTrue("$took", took < 30_000)
  }

  @Test fun `what begins during the wait ends it as well`() {
    assertEquals(Try.Then.BUSY, Try().goes(false, true))
    assertEquals(listOf("main", "aside", "main"), did)
  }

  @Test fun `a stop ends the wait, and holds whatever comes after it`() {
    for (plays in listOf(false, true)) { // a film begun after going back is no reason of its own
      val t = Try()
      assertEquals(Try.Then.STOPPED, t.goes(false, plays, wait = 60_000) { thread { Thread.sleep(100); t.stop(); t.stop() } })
      assertEquals(listOf("main", "aside", "main"), did)
      assertTrue("$took", took < 30_000)
      assertEquals(Try.Then.STOPPED, t.goes(false))
      assertEquals(listOf("main"), did)
    }
    assertEquals("the next one is not stopped", Try.Then.INSTALL, Try().goes(false))
  }
}
