package watch.mote.core

/** Where the bridge's big folders (the cache, kept files) lie: in the app's private storage or in its folder on the shared one. */
enum class Place(val word: String) {
  INSIDE("inside"),
  OUTSIDE("outside"),
  ;

  companion object {
    /** With less than this free inside, the shared storage is taken if it has more. */
    const val ENOUGH = 2_000_000_000L

    /**
     * Up to Android 10 other apps may change files on the shared storage, so there the private one comes first. A place once
     * chosen ([chosen], written down in the private storage) stays, whatever the space does later: the bridge would not find its files.
     * freeOutside: null when there is no shared storage now.
     */
    fun choose(sdk: Int, freeInside: Long, freeOutside: Long?, chosen: String?): Place = when {
      freeOutside == null || chosen == INSIDE.word -> INSIDE
      chosen == OUTSIDE.word -> OUTSIDE
      sdk >= 30 -> OUTSIDE
      freeInside >= ENOUGH || freeInside >= freeOutside -> INSIDE
      else -> OUTSIDE
    }
  }
}
