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

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    here = this
    last = startId
    val s = work.state
    // Android wants the notification once it was promised, also when all has ended meanwhile
    front(s)
    if (intent?.action == STOP) work.stop()
    if (work.state.kinds.isEmpty()) leave()
    return START_NOT_STICKY // after Android ended the process nothing starts by itself
  }

  private fun front(s: Background.State) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      var types = 0
      if (Background.Kind.PLAYBACK in s.kinds) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
      if (Background.Kind.DOWNLOAD in s.kinds || types == 0) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
      startForeground(ONGOING, note(this, s), types)
    } else startForeground(ONGOING, note(this, s))
  }

  override fun onTimeout(startId: Int, fgsType: Int) { // Android 15 and newer
    work.timeout()
    if (work.state.kinds.isEmpty()) leave()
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
    const val ONGOING = 1
    const val ENDED = 2
    private const val CHANNEL = "work"
    private var here: WorkService? = null

    fun show(s: Background.State) {
      here?.front(s) // not there yet: it asks for the state itself
    }

    /** One that was started but is not there yet ends itself on arrival: Android ends the app when it is stopped before. */
    fun end() {
      here?.leave()
    }

    /** Why it ended although there was more to do. */
    fun tell(context: Context, why: Background.Told) {
      val text = context.getString(if (why == Background.Told.SIX_HOURS) R.string.ended_six_hours else R.string.ended_nothing_comes)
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
        context.getString(R.string.note_playing).takeIf { Background.Kind.PLAYBACK in s.kinds },
        context.resources.getQuantityString(R.plurals.note_fetching, f.files, f.files, Background.speed(f.down)).takeIf { f.files > 0 && Background.Kind.DOWNLOAD in s.kinds },
        context.getString(R.string.note_saving).takeIf { s.doing.copies > 0 },
      )
      val stop = PendingIntent.getService(context, 0, Intent(context, WorkService::class.java).setAction(STOP), PendingIntent.FLAG_IMMUTABLE)
      val b = builder(context, lines.firstOrNull() ?: context.getString(R.string.app_name))
        .setOngoing(true).setOnlyAlertOnce(true).setShowWhen(false)
        .addAction(Notification.Action.Builder(Icon.createWithResource(context, R.drawable.note), context.getString(R.string.stop), stop).build())
      if (lines.size > 1) b.setContentText(lines.drop(1).joinToString(" · "))
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
      return b.build()
    }
  }
}
