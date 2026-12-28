package watch.mote.app

import watch.mote.core.Call

/**
 * What the way this app came adds to it: the app from GitHub and the one from Google Play each have a `channelExtras` of their own, in
 * src/github and src/play. All of it on the main thread.
 */
interface Extras {
  /** The words the page finds in `moteHost.can` for it. */
  val can: String

  /** Says something to the page. */
  var say: (String) -> Unit

  /** The answer to a call of the page; null when it is none of these. */
  fun call(c: Call): String?

  /** Mote came into sight. */
  fun opened()
}
