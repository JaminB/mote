package watch.mote.app

import android.annotation.SuppressLint
import android.content.Context
import android.webkit.WebView

/**
 * The WebView stops a film as soon as its window is out of sight, whatever service runs beside it. While [goesOn] says that
 * the user's film may play on, it is not told; [settle] tells it once that is over.
 */
@SuppressLint("ViewConstructor") // never made from a layout
class PageView(context: Context, private val goesOn: () -> Boolean) : WebView(context) {
  private var told = GONE

  override fun onWindowVisibilityChanged(visibility: Int) = tell(visibility)

  fun settle() {
    if (isAttachedToWindow) tell(windowVisibility)
  }

  private fun tell(now: Int) {
    val to = if (now != VISIBLE && goesOn()) VISIBLE else now
    if (to == told) return
    told = to
    super.onWindowVisibilityChanged(to)
  }
}
