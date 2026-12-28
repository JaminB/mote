package watch.mote.updater

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** One install, from putting the page away to handing the file to Android. Its stop is remembered, whatever comes after it: the user went back to the page. */
class Try {
  enum class Then { INSTALL, STOPPED, BUSY }

  private val stopped = CountDownLatch(1)

  fun stop() = stopped.countDown()

  /**
   * Puts the page away, waits, and hands the file over: each of the two only when nothing is in its way right then, so never with the page still
   * open. main: runs its work where presses come in, so that none falls between a look and what follows from it. A stop ends the wait at once.
   */
  fun go(wait: Long, main: (() -> Then) -> Then, busy: () -> Boolean, aside: () -> Unit, hand: () -> Unit): Then {
    val first = main { then(busy()).also { if (it == Then.INSTALL) aside() } }
    if (first != Then.INSTALL) return first
    stopped.await(wait, TimeUnit.MILLISECONDS)
    return main { then(busy()).also { if (it == Then.INSTALL) hand() } }
  }

  // the stop comes first: what plays after it is no reason of its own
  private fun then(busy: Boolean) = if (stopped.count == 0L) Then.STOPPED else if (busy) Then.BUSY else Then.INSTALL
}
