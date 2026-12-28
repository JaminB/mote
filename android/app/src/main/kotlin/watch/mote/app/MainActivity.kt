package watch.mote.app

import android.Manifest.permission.POST_NOTIFICATIONS
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager.PERMISSION_GRANTED
import android.graphics.Insets
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowInsets
import android.webkit.ConsoleMessage
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import android.window.OnBackInvokedDispatcher
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.ScriptHandler
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import watch.mote.core.Call
import watch.mote.core.HostObject
import watch.mote.core.Page
import watch.mote.core.Pairing
import watch.mote.core.Redact
import watch.mote.core.Started

/** The one screen: the page in a WebView, or a few words about why it is not there. */
class MainActivity : Activity() {
  private lateinit var root: FrameLayout
  internal var web: PageView? = null
    private set
  private var script: ScriptHandler? = null // tells the page port and token of the bridge that runs now
  private var files: Files? = null // this page's
  private var side: Work.Screen? = null // this page's, too
  private val full = FullScreen(this)
  private val arrivals = Arrivals(this, ::arrived)
  private var asks: AlertDialog? = null
  private var tell: (String) -> Unit = {} // to this page
  private val app get() = application as MoteApp

  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
    root = FrameLayout(this)
    root.setBackgroundColor(getColor(R.color.bg))
    root.setOnApplyWindowInsetsListener { v, insets -> keepClear(v, insets) }
    setContentView(root)
    app.onBridgeGone = ::checkBridge
    app.extras?.front = front
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, ::back)
    }
    if (state == null) arrivals.take(intent) // else Android made the screen anew, and the intent is an old one
    open()
  }

  override fun onNewIntent(intent: Intent?) {
    super.onNewIntent(intent)
    arrivals.take(intent)
  }

  /** Something from another app waits: the page asks for it at its start, and when it hears of it. No address is ever made of it. */
  private fun arrived() {
    val view = web ?: return
    full.leave()
    if (view.url?.substringBefore('#') == Page.HOME) tell(Call.event("take", emptyMap()))
    else if (Uri.parse(view.url.orEmpty()).path?.startsWith("/remote/") != true) view.loadUrl(Page.HOME) // the documentation
    else if (asks?.isShowing != true) { // this device is a remote: that does not end because some app sent something
      asks = AlertDialog.Builder(this).setMessage(R.string.leave_remote)
        .setPositiveButton(R.string.leave_remote_yes) { _, _ -> web?.loadUrl(Page.HOME) }
        .setNegativeButton(R.string.note_ask_no) { _, _ -> arrivals.drop() }
        .setOnCancelListener { arrivals.drop() }
        .show()
    }
  }

  @SuppressLint("GestureBackNavigation") // for Android 12 and older; newer ones use the callback above
  @Deprecated("Deprecated in Java")
  override fun onBackPressed() = back()

  /** One layer at a time: full screen, then what the page has open or came from, then the app goes to the background and goes on. */
  private fun back() {
    if (full.on) return full.leave()
    val view = web
    if (view == null) { moveTaskToBack(true); return }
    var open = true
    val leave = Runnable { if (open) { open = false; moveTaskToBack(true) } } // a page that does not answer keeps nobody here
    root.postDelayed(leave, 1000)
    // the page's own pages know what is open there (js/app.js); its documentation does not, and goes back like any site
    view.evaluateJavascript("dispatchEvent(new Event('moteback',{cancelable:true}))") { untouched ->
      root.removeCallbacks(leave)
      if (!open || untouched == "false") return@evaluateJavascript
      if (view.canGoBack()) view.goBack() else moveTaskToBack(true)
    }
  }

  @Deprecated("Deprecated in Java")
  override fun onActivityResult(request: Int, result: Int, data: Intent?) {
    val uri = data?.data?.takeIf { result == RESULT_OK }
    val f = files
    if (f != null) f.result(request, uri)
    else if (request == Files.PLACE && uri != null) Files.discard(this, uri) // the page that asked is gone
  }

  override fun onStart() {
    super.onStart()
    WorkService.forget(this)
    checkBridge()
    app.extras?.opened()
  }

  override fun onResume() {
    super.onResume()
    app.work.visible(this, true)
  }

  // A download that goes on out of sight has its service from here on, while Mote is still in sight: Android allows it no later than on the
  // way out, and onStop may come late. Behind a dialog, or beside another app, it is there as well, and ends with onResume. What plays has
  // one all the time (Background): on a slow phone even this comes too late for the sound.
  override fun onPause() {
    app.work.visible(this, false)
    super.onPause()
  }

  // once more: a press just before leaving may have been answered only now
  override fun onStop() {
    app.work.visible(this, false)
    super.onStop()
  }

  /** So that the notification with its stop button can be seen. Without it all works as well. */
  private fun askForNotifications() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || isFinishing || checkSelfPermission(POST_NOTIFICATIONS) == PERMISSION_GRANTED) return
    if (!Work.firstAsk(this)) return
    AlertDialog.Builder(this).setMessage(R.string.note_ask)
      .setPositiveButton(R.string.note_ask_yes) { _, _ -> requestPermissions(arrayOf(POST_NOTIFICATIONS), 1) }
      .setNegativeButton(R.string.note_ask_no, null).show()
  }

  // The page is never open without its bridge: another app could take the port.
  private fun checkBridge() {
    if (web == null || app.bridgeAlive()) return
    drop() // before anything else
    val storage = app.bridgeFailure()?.let { Started.why(it.code) } == Started.Why.STORAGE
    say(getString(if (storage) R.string.storage_silent else R.string.bridge_gone), R.string.start_again)
  }

  override fun onDestroy() {
    if (app.onBridgeGone == ::checkBridge) app.onBridgeGone = null
    asks?.dismiss()
    drop() // the page first, then its bridge
    app.extras?.let { if (it.front === front) it.front = null } // another screen may be there already
    app.closeBridge(this)
    app.work.gone(this)
    super.onDestroy()
  }

  private var opening = 0 // counts up; an answer for one that was overtaken opens nothing

  private fun open() {
    drop()
    root.removeAllViews()
    val mine = ++opening
    val wait = Runnable { if (mine == opening) root.addView(line(getString(R.string.starting))) } // a second or two needs no words
    root.postDelayed(wait, 3000)
    app.openBridge(this) { r, hangs ->
      root.removeCallbacks(wait)
      if (isDestroyed || mine != opening) return@openBridge
      when (r) {
        is Started.Running -> show(r.pairing)
        is Started.Failed -> if (hangs) {
          say(getString(R.string.bridge_hangs), R.string.end) { finishAndRemoveTask(); app.end() }
        } else say(when (Started.why(r.code)) {
          Started.Why.NO_LIBRARY -> getString(R.string.no_library)
          Started.Why.STILL_BUSY -> getString(R.string.bridge_busy)
          Started.Why.SLOW -> getString(R.string.bridge_slow)
          Started.Why.STORAGE -> getString(R.string.storage_silent)
          Started.Why.OTHER -> getString(R.string.bridge_failed, r.message.ifEmpty { r.code })
        })
      }
    }
  }

  @SuppressLint("SetJavaScriptEnabled") // the page in the APK is the only one that loads here (PageClient)
  private fun show(pairing: Pairing) {
    drop()
    root.removeAllViews()
    if (WebViewCompat.getCurrentWebViewPackage(this) == null) return say(getString(R.string.no_webview))
    // No other way to tell the page: addJavascriptInterface, an address or a script run later would reach more than the page.
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return say(getString(R.string.old_webview))
    // for the calls of the next steps; asked for now, so that no update of the app needs a newer WebView than this one
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return say(getString(R.string.old_webview))
    PageFiles.refuseServiceWorkers()
    val view = PageView(this, app.work::playsOn)
    view.setBackgroundColor(getColor(R.color.bg))
    view.isSaveEnabled = false // nothing of the page goes into the saved state, which Android writes to disk
    with(view.settings) {
      javaScriptEnabled = true
      domStorageEnabled = true
      allowFileAccess = false
      allowContentAccess = false
      setGeolocationEnabled(false)
      setSupportMultipleWindows(false) // a link with target=_blank comes to PageClient like any other
      javaScriptCanOpenWindowsAutomatically = false
      mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW // 127.0.0.1 does not count as mixed
      mediaPlaybackRequiresUserGesture = false // the page starts a file some seconds after the press, once it is found
    }
    view.webViewClient = PageClient(PageFiles(assets), pairing.token, ::outside, { side?.let(app.work::pageReplaced) }) { say(getString(R.string.page_gone)) }
    view.webChromeClient = object : WebChromeClient() {
      // Handled here, or the WebView writes it to the device's log, addresses with the token included.
      override fun onConsoleMessage(message: ConsoleMessage): Boolean {
        if (BuildConfig.DEBUG) Log.d("mote-page", Redact.line(message.message()))
        return true
      }

      override fun onShowCustomView(v: View, callback: CustomViewCallback) = full.show(v, callback)
      override fun onHideCustomView() = full.leave()

      override fun onShowFileChooser(from: WebView, then: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
        val f = files ?: return false
        f.choose(then) { js, answer -> from.evaluateJavascript(js, answer) }
        return true
      }
    }
    val text = HostObject.script(pairing, BuildConfig.CHANNEL, BuildConfig.VERSION_NAME, can = listOfNotNull("save now take", app.extras?.can).joinToString(" "))
    var line: JavaScriptReplyProxy? = null // to the page's top window, from its first call on
    val tell = { it: String -> if (web === view) line?.postMessage(it) }
    this.tell = tell
    val f = Files(this, pairing, app.work::copies) { tell(it) }
    files = f
    val page = object : Work.Screen {
      override fun say(event: String) { tell(event) }
      override fun stopCopies() = f.stop()
      override fun changed() = view.settle()
      override fun started() = askForNotifications()
      override fun giveUp() {
        drop()
        app.closeBridge(this@MainActivity)
        this@MainActivity.say(getString(R.string.bridge_gone), R.string.start_again)
      }
    }
    side = page
    WebViewCompat.addWebMessageListener(view, "moteHostPort", setOf(Page.ORIGIN)) { _, message, _, mainFrame, reply ->
      val call = if (web === view) Call.read(if (message.type == WebMessageCompat.TYPE_STRING) message.data else null, mainFrame) else null
      if (call != null) {
        line = reply
        reply.postMessage(
          if (call.what == "now.state") {
            app.work.playing(call.args["playing"] == true, call.args["at"] as? Long ?: 0, call.args["held"] == true)
            call.ok(null)
          } else arrivals.call(call) ?: app.extras?.call(call) ?: f.call(call),
        )
      }
    }
    script = WebViewCompat.addDocumentStartJavaScript(view, text, setOf(Page.ORIGIN))
    root.addView(view, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
    web = view
    app.work.attach(page, pairing)
    view.loadUrl(Page.HOME + place)
    place = ""
  }

  private var place = "" // where in the page to begin
  private val front = object : Front {
    private var away = false
    private var gone: () -> Unit = {}
    override fun say(message: String) = tell(message)
    override fun aside(text: Int, button: Int, back: () -> Unit) {
      if (isDestroyed) return
      away = true
      gone = back
      opening++ // a page that is only on its way does not come either
      this@MainActivity.say(getString(text), button) { this.back() }
    }
    override fun back() {
      if (!away || isDestroyed) return
      away = false
      gone()
      place = "#/settings/bridge"
      open()
    }
  }

  private fun drop() {
    val view = web ?: return
    web = null
    full.leave()
    tell = {}
    files?.end()
    files = null
    side?.let(app.work::detach)
    side = null
    script?.remove()
    script = null
    root.removeView(view)
    view.destroy()
  }

  /** The page goes before anything is said, and nothing starts again until the button is pressed. */
  private fun say(text: String, button: Int = R.string.try_again, press: () -> Unit = ::open) {
    drop()
    root.removeAllViews()
    val pad = (24 * resources.displayMetrics.density).toInt()
    val column = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      setPadding(pad, pad, pad, pad)
    }
    column.addView(line(text), LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
    column.addView(Button(this).apply {
      setText(button)
      setOnClickListener { press() }
    }, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { topMargin = pad })
    root.addView(column, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
  }

  private fun line(text: String) = TextView(this).apply {
    this.text = text
    textSize = 16f
    gravity = Gravity.CENTER
    setTextColor(getColor(R.color.text))
  }

  private fun outside(address: Uri) {
    try {
      startActivity(Intent(Intent.ACTION_VIEW, address).addCategory(Intent.CATEGORY_BROWSABLE))
    } catch (_: ActivityNotFoundException) {
      Toast.makeText(this, R.string.no_browser, Toast.LENGTH_SHORT).show()
    }
  }

  // From Android 15 on the app draws under the bars, the camera hole and the keyboard; the page has no room for them.
  private fun keepClear(v: View, all: WindowInsets): WindowInsets {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val i: Insets = all.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
      v.setPadding(i.left, i.top, i.right, i.bottom)
      return WindowInsets.CONSUMED
    }
    return v.onApplyWindowInsets(all) // older: the system has already kept the bars clear
  }
}
