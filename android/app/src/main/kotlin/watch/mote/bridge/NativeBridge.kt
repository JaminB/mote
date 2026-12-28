package watch.mote.bridge

/** android/bridge-jni. The library finds these by their names: package, object and functions must stay as they are. */
object NativeBridge {
  init { System.loadLibrary("mote_bridge_jni") }

  external fun start(config: String?): String?
  external fun stop(): String?
  external fun status(): String?
  external fun waitForChange(seq: Long): String?

  /** Is [text] signed by one of [keys], 64 hex digits a line? Needs no bridge that runs. */
  external fun verify(keys: String, text: ByteArray, signed: ByteArray): Boolean
}
