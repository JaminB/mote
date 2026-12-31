package watch.mote.app

import android.app.Application
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.provider.Settings
import watch.mote.bridge.NativeBridge
import watch.mote.core.BridgeConfig
import watch.mote.core.BridgeKeeper
import watch.mote.core.BridgeLib
import watch.mote.core.Place
import watch.mote.core.Started
import java.util.concurrent.Executors
import kotlin.concurrent.thread

/** One per process: holds the bridge, whichever screens come and go. */
open class MoteApp : Application() {
  private val main = Handler(Looper.getMainLooper())
  private val worker = Executors.newSingleThreadExecutor { Thread(it, "mote-bridge") } // starts and stops in the order asked

  val work by lazy { Work(this) }

  /** What the way this app came adds to it. */
  val extras by lazy(::makeExtras)

  /** Only the emulator tests replace this, in their own APK. */
  protected open fun makeExtras(): Extras? = updaterExtras(this)

  private val keeper by lazy { BridgeKeeper(::library, ::config) }

  /** Only the emulator tests replace this, in their own APK. */
  protected open fun library(): BridgeLib = object : BridgeLib {
    override fun start(config: String) = NativeBridge.start(config)
    override fun stop() = NativeBridge.stop()
    override fun status() = NativeBridge.status()
    override fun waitForChange(seq: Long) = NativeBridge.waitForChange(seq)
  }

  private fun config(): BridgeConfig {
    val inside = filesDir
    // the app's own folder there, never a shared one
    val outside = getExternalFilesDir(null)?.takeIf { Environment.getExternalStorageState(it) == Environment.MEDIA_MOUNTED }
    val roomy = Place.folder(Build.VERSION.SDK_INT, inside, outside)
    val name = Settings.Global.getString(contentResolver, Settings.Global.DEVICE_NAME) ?: Build.MODEL
    return BridgeConfig(inside.resolve("bridge").path, roomy.resolve("cache").path, roomy.resolve("keep").path, name)
  }

  /** Called on the main thread when a bridge that ran no longer does. */
  var onBridgeGone: (() -> Unit)? = null
  private var watched = false // worker's

  /** hangs: nothing but the end of the process helps. */
  fun openBridge(user: Any, then: (answer: Started, hangs: Boolean) -> Unit) = worker.execute {
    val r = keeper.open(user)
    if (r is Started.Running && !watched) {
      watched = true
      thread(name = "mote-bridge-watch", isDaemon = true) { keeper.watch { main.post { onBridgeGone?.invoke() } } }
    }
    val hangs = r is Started.Failed && keeper.hangs(r)
    main.post { then(r, hangs) }
  }

  /** The page is gone by then. With no screen left to say it on, a bridge that hangs takes the process with it. */
  fun closeBridge(user: Any, then: () -> Unit = {}) = worker.execute {
    val why = keeper.close(user)
    main.post { then() }
    if (why != null && keeper.hangs(why)) main.post { if (onBridgeGone == null) end() }
  }

  fun end() = Process.killProcess(Process.myPid())

  fun bridgeAlive() = keeper.alive()
  fun bridgeFailure() = keeper.failure()
}
