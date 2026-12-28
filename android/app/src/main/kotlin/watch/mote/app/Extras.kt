package watch.mote.app

import watch.mote.core.Call

/**
 * What the way this app came adds to it: the app from GitHub and the one from Google Play each have a `channelExtras` of their own, in
 * src/github and src/play. All of it on the main thread.
 */
interface Extras {
  /** The words the page finds in `moteHost.can` for it. */
  val can: String

  /** The screen that is there now, if any. */
  var front: Front?

  /** The answer to a call of the page; null when it is none of these. */
  fun call(c: Call): String?

  /** Mote came into sight. */
  fun opened()
}

/** The screen, for [Extras]. */
interface Front {
  /** To the page. */
  fun say(message: String)

  /** The page is closed, and has not been opened again since. */
  val away: Boolean

  /** Closes the page, which writes what it still holds, and shows a sentence and a button that brings the page back. */
  fun aside(text: Int, button: Int)

  /** Opens the page again, where it speaks of the app, if it is still [aside]. */
  fun back()
}
