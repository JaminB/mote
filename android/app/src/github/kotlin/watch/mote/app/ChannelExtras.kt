package watch.mote.app

import android.content.Context
import android.os.Handler
import android.os.Looper
import watch.mote.bridge.NativeBridge
import watch.mote.core.Call
import watch.mote.updater.Memory
import watch.mote.updater.Source
import watch.mote.updater.Updater
import java.util.concurrent.Executors

/** An app from GitHub updates itself, if it is a release: not one signed with the test key or another, and not before Mote's owner has made the keys. */
internal fun channelExtras(app: MoteApp): Extras? {
  if (BuildConfig.DEBUG || BuildConfig.NOTE_KEYS.isEmpty() || BuildConfig.RELEASE_CERT.isEmpty()) return null
  if (AndroidPhone(app).self.keys != setOf(BuildConfig.RELEASE_CERT)) return null
  return Updates(app, Source.GITHUB, BuildConfig.NOTE_KEYS)
}

/** keys: the public halves of those that may sign the note, 64 hex digits a line. */
internal class Updates(app: MoteApp, source: Source, keys: String) : Extras {
  private val main = Handler(Looper.getMainLooper())
  private val worker = Executors.newSingleThreadExecutor { Thread(it, "mote-update").apply { isDaemon = true } }
  private val kept = app.getSharedPreferences("updates", Context.MODE_PRIVATE)
  private val memory = object : Memory {
    override fun get(key: String) = kept.getString(key, null)
    override fun set(key: String, value: String) = kept.edit().putString(key, value).apply()
  }

  private val phone = AndroidPhone(app) { front }
  @Volatile override var front: Front? = null
    set(to) {
      field = to
      if (to != null) phone.reopened()
    }
  private val updater = Updater(
    source = source,
    check = { text, signature -> try { NativeBridge.verify(keys, text, signature) } catch (_: LinkageError) { false } }, // no library, no yes
    phone = phone,
    memory = memory,
    folder = app.noBackupFilesDir.resolve("update"),
    run = { worker.execute(it) },
    say = { state -> main.post { front?.say(Call.event("update", state)) } },
  )

  override val can = "update"
  override fun call(c: Call) = updater.call(c)
  override fun opened() = updater.opened()
}
