package watch.mote.app

import android.content.res.AssetManager
import android.webkit.ServiceWorkerClient
import android.webkit.ServiceWorkerController
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import androidx.webkit.WebViewAssetLoader
import watch.mote.core.Page
import java.io.ByteArrayInputStream
import java.io.IOException

/** Answers every address of the page's origin from the APK; what is not in it is a 404 and never a request to the network. */
class PageFiles(private val assets: AssetManager) : WebViewAssetLoader.PathHandler {
  val loader: WebViewAssetLoader = WebViewAssetLoader.Builder().setDomain(Page.HOST).addPathHandler("/", this).build()

  override fun handle(path: String): WebResourceResponse {
    val asset = Page.asset(path) ?: return missing()
    return try {
      // no-store: the next version of the app answers the same addresses with other files
      // the policy: the WebView does not ask PageClient before a frame loads a site. The one frame there is, a plugin's sandbox,
      // is written by the page itself (srcdoc), takes this policy over and can then load nothing either. The page's own forms
      // are handled by its script and send nothing.
      val headers = mapOf(
        "Cache-Control" to "no-store",
        "X-Content-Type-Options" to "nosniff",
        "Content-Security-Policy" to "frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
      )
      WebResourceResponse(asset.mime, asset.charset, 200, "OK", headers, assets.open(asset.name))
    } catch (_: IOException) {
      missing()
    }
  }

  companion object {
    fun missing() = WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))

    /** No service worker here: a saved copy of the page could outlive an update of the app (Page.asset). */
    fun refuseServiceWorkers() {
      val controller = ServiceWorkerController.getInstance()
      controller.serviceWorkerWebSettings.blockNetworkLoads = true
      controller.setServiceWorkerClient(object : ServiceWorkerClient() {
        override fun shouldInterceptRequest(request: WebResourceRequest) = missing()
      })
    }
  }
}
