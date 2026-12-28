package watch.mote.app

import android.graphics.Bitmap
import android.net.Uri
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import watch.mote.core.Links
import watch.mote.core.Page

/** Which address the page's WebView loads, and from where. The decisions are core's. */
class PageClient(
  private val files: PageFiles,
  private val token: String,
  private val outside: (Uri) -> Unit,
  private val replaced: () -> Unit,
  private val gone: () -> Unit,
) : WebViewClient() {
  // The page itself is never replaced by anything from elsewhere, also on the ways that do not ask below (a form that posts).
  override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
    if (request.isForMainFrame && Links.decide(request.url.toString(), true, token, pressed = false) != Links.Go.STAY) PageFiles.missing()
    else files.loader.shouldInterceptRequest(request.url)

  override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
    when (Links.decide(request.url.toString(), request.isForMainFrame, token, request.hasGesture())) {
      Links.Go.STAY -> false
      Links.Go.BROWSER -> { outside(request.url); true }
      Links.Go.NOWHERE -> true
    }

  // The library's page says itself what it plays, from its first look on; no other page of Mote's plays anything.
  override fun onPageStarted(view: WebView, url: String, icon: Bitmap?) {
    if (url.substringBefore('#') != Page.HOME) replaced()
  }

  // Without this the whole app would end with the page's process, and the bridge with it.
  override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
    gone()
    return true
  }
}
