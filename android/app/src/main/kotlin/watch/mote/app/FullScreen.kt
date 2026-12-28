package watch.mote.app

import android.app.Activity
import android.graphics.Color
import android.os.Build
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.webkit.WebChromeClient

/** The film (or whatever the page made as large as the screen) over everything, the system's bars away until a swipe. */
class FullScreen(private val screen: Activity) {
  private var view: View? = null
  private var left: WebChromeClient.CustomViewCallback? = null
  val on get() = view != null

  fun show(v: View, onLeave: WebChromeClient.CustomViewCallback) {
    if (on) return onLeave.onCustomViewHidden()
    view = v
    left = onLeave
    v.setBackgroundColor(Color.BLACK)
    screen.addContentView(v, LayoutParams(MATCH_PARENT, MATCH_PARENT))
    bars(false)
  }

  /** Also when the page itself left it. */
  fun leave() {
    val v = view ?: return
    view = null
    (v.parent as? ViewGroup)?.removeView(v)
    bars(true)
    left?.onCustomViewHidden()
    left = null
  }

  private fun bars(there: Boolean) {
    val window = screen.window
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val c = window.insetsController ?: return
      c.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      if (there) c.show(WindowInsets.Type.systemBars()) else c.hide(WindowInsets.Type.systemBars())
    } else {
      @Suppress("DEPRECATION")
      window.decorView.systemUiVisibility = if (there) 0 else View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
        View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
    }
  }
}
