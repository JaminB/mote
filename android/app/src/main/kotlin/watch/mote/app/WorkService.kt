package watch.mote.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.os.Build
import android.os.IBinder
import watch.mote.core.Background

/** Android's side of working out of sight: the notification with its stop button. What runs, and for how long, is [Work]'s. */
class WorkService : Service() {
  private val work get() = (application as MoteApp).work
  private var last = 0
  private var types = 0

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    here = this
    coming = false
    last = startId
    // the page answers with what plays then, and that is shown; the service is there already
    if (intent?.action == PAUSE || intent?.action == PLAY) {
      work.press(intent?.action == PLAY)
      if (!work.serving) leave()
      return START_NOT_STICKY
    }
    // Before anything is shown: of two notifications right after each other Android sometimes posts the first one twice, and "Closing" was lost.
    val stop = intent?.action == STOP
    if (stop) work.stop()
    try {
      front(work.state) // Android wants the notification once it was promised, also when all has ended meanwhile
    } catch (_: IllegalStateException) { // not now after all: its time for downloads is used up, or Mote was away too long
      if (!stop) {
        work.refused()
        leave()
        return START_NOT_STICKY
      } // the user ended it, not Android; and the bridge still saves
    }
    if (!work.serving) leave()
    return START_NOT_STICKY // after Android ended the process nothing starts by itself
  }

  private fun front(s: Background.State) {
    shown?.invoke(s)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      var now = 0
      if (Background.Kind.PLAYBACK in s.kinds) now = now or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
      if (Background.Kind.DOWNLOAD in s.kinds) now = now or ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
      // while it ends it stays what it was
      if (now != 0) types = now else if (types == 0) types = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
      startForeground(ONGOING, note(this, s), types)
    } else startForeground(ONGOING, note(this, s))
  }

  override fun onTimeout(startId: Int, fgsType: Int) { // Android 15 and newer
    work.timeout()
    leave() // it has seconds; the rest of the end goes on without it
  }

  // by the number of the last start: a newer one that is still on its way has promised its notification
  private fun leave() {
    if (stopSelfResult(last) && here === this) here = null
  }

  override fun onDestroy() {
    if (here === this) here = null
    super.onDestroy()
  }

  companion object {
    const val STOP = "watch.mote.app.STOP"
    const val PAUSE = "watch.mote.app.PAUSE"
    const val PLAY = "watch.mote.app.PLAY"
    const val ONGOING = 1
    const val ENDED = 2
    private const val CHANNEL = "work"
    private var here: WorkService? = null
    private var coming = false // asked for, not arrived

    /** A test listens to what the notification is to say. */
    internal var shown: ((Background.State) -> Unit)? = null

    val there get() = here != null || coming

    /** Throws when Android allows none now. */
    fun start(context: Context) {
      context.startForegroundService(Intent(context, WorkService::class.java))
      coming = true
    }

    fun show(s: Background.State) {
      val it = here ?: return // not there yet: it asks for the state itself
      try { it.front(s) } catch (e: IllegalStateException) { // no longer allowed
        if (s.kinds.isNotEmpty()) throw e // else only the word "Closing" is missing: [end] comes when the bridge has closed
      }
    }

    /** One that was started but is not there yet ends itself on arrival: Android ends the app when it is stopped before. */
    fun end() {
      here?.leave()
    }

    /** Why it ended although there was more to do. */
    fun tell(context: Context, why: Background.Told) {
      val text = context.getString(
        when (why) {
          Background.Told.SIX_HOURS -> R.string.ended_six_hours
          Background.Told.NOTHING_COMES -> R.string.ended_nothing_comes
          Background.Told.REFUSED -> R.string.ended_refused
        },
      )
      manager(context).notify(ENDED, builder(context, text).setAutoCancel(true).setStyle(Notification.BigTextStyle().bigText(text)).build())
    }

    fun forget(context: Context) = manager(context).cancel(ENDED)

    private fun manager(context: Context): NotificationManager {
      val m = context.getSystemService(NotificationManager::class.java)
      m.createNotificationChannel(NotificationChannel(CHANNEL, context.getString(R.string.channel), NotificationManager.IMPORTANCE_LOW))
      return m
    }

    private fun builder(context: Context, text: String): Notification.Builder {
      val open = PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE)
      return Notification.Builder(context, CHANNEL).setSmallIcon(R.drawable.note).setContentTitle(text).setContentIntent(open)
    }

    // no title and no file name: it can be read on a locked phone
    private fun note(context: Context, s: Background.State): Notification {
      manager(context)
      val f = s.doing.fetching
      val lines = listOfNotNull(
        context.getString(if (s.doing.playing) R.string.note_playing else if (s.doing.held) R.string.note_paused else R.string.note_nothing)
          .takeIf { Background.Kind.PLAYBACK in s.kinds },
        context.resources.getQuantityString(R.plurals.note_fetching, f.files, f.files, Background.speed(f.down)).takeIf { f.files > 0 && Background.Kind.DOWNLOAD in s.kinds },
        context.getString(R.string.note_saving).takeIf { s.doing.copies > 0 && Background.Kind.DOWNLOAD in s.kinds },
        context.getString(R.string.note_ending).takeIf { s.kinds.isEmpty() },
      )
      fun button(text: Int, action: String): Notification.Action {
        val does = PendingIntent.getService(context, 0, Intent(context, WorkService::class.java).setAction(action), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Action.Builder(Icon.createWithResource(context, R.drawable.note), context.getString(text), does).build()
      }
      val b = builder(context, lines.firstOrNull() ?: context.getString(R.string.app_name))
        .setOngoing(true).setOnlyAlertOnce(true).setShowWhen(false)
      if (Background.Kind.PLAYBACK in s.kinds) {
        if (s.doing.playing) b.addAction(button(R.string.pause, PAUSE)) else if (s.doing.held) b.addAction(button(R.string.play, PLAY))
      }
      b.addAction(button(R.string.stop, STOP))
      if (lines.size > 1) b.setContentText(lines.drop(1).joinToString(" · "))
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
      return b.build()
    }
  }
}
