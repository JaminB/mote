package watch.mote.updater

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** One install, while the page is put away for it. Its stop is remembered, whatever comes after it: the user went back to the page. */
class Try {
  enum class Then { INSTALL, STOPPED, BUSY }

  private val stopped = CountDownLatch(1)

  fun stop() = stopped.countDown()

  /** Lets the time pass; a stop ends it at once. */
  fun pass(ms: Long) { stopped.await(ms, TimeUnit.MILLISECONDS) }

  /** The stop comes first: what plays after it is no reason of its own. */
  fun then(busy: Boolean) = if (stopped.count == 0L) Then.STOPPED else if (busy) Then.BUSY else Then.INSTALL
}
