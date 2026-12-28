package watch.mote.updater

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.concurrent.thread

class TryTest {
  private fun took(work: () -> Unit): Long { val t = System.nanoTime(); work(); return (System.nanoTime() - t) / 1_000_000 }

  @Test fun `without a stop it waits, and then installs unless something plays`() {
    val t = Try()
    assertTrue(took { t.pass(200) } >= 190)
    assertEquals(Try.Then.INSTALL, t.then(busy = false))
    assertEquals(Try.Then.BUSY, t.then(busy = true))
  }

  @Test fun `a stop ends the wait, and holds whatever comes after it`() {
    val t = Try()
    thread { Thread.sleep(100); t.stop() }
    assertTrue(took { t.pass(60_000) } < 30_000)
    assertEquals(Try.Then.STOPPED, t.then(busy = false))
    assertEquals("a film begun after going back", Try.Then.STOPPED, t.then(busy = true))
    t.stop()
    assertTrue("stopped before it waits", took { t.pass(60_000) } < 30_000)
    assertEquals("the next one is not", Try.Then.INSTALL, Try().then(busy = false))
  }
}
