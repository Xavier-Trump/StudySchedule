package expo.modules.studytools

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.graphics.Color
import android.os.Build

internal object ReminderNotifier {
  private const val CHANNEL_ID = "study_tools_daily_reminder"
  private const val NOTIFICATION_ID = 6201
  private const val OPEN_TODAY_REQUEST_CODE = 6202

  fun ensureChannel(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      return
    }
    val manager = notificationManager(context)
    val channel = NotificationChannel(
      CHANNEL_ID,
      context.getString(R.string.reminder_channel_name),
      NotificationManager.IMPORTANCE_DEFAULT,
    ).apply {
      description = context.getString(R.string.reminder_channel_description)
      lockscreenVisibility = Notification.VISIBILITY_PRIVATE
      enableVibration(false)
    }
    manager.createNotificationChannel(channel)
  }

  @Suppress("DEPRECATION")
  fun notifyIfAllowed(
    context: Context,
    shanghaiDate: String,
    pending: Int,
    minutes: Int,
  ): Boolean {
    ensureChannel(context)
    if (!canNotify(context)) {
      return false
    }
    if (!StudyToolsStore.markNotifiedOnce(context, shanghaiDate)) {
      return false
    }

    val manager = notificationManager(context)
    val message = context.getString(
      R.string.reminder_notification_text,
      pending,
      minutes,
    )
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(context, CHANNEL_ID)
    } else {
      Notification.Builder(context)
    }
    val notification = builder
      .setSmallIcon(R.drawable.ic_stat_study_plan)
      .setContentTitle(context.getString(R.string.reminder_notification_title))
      .setContentText(message)
      .setStyle(Notification.BigTextStyle().bigText(message))
      .setContentIntent(TodayNavigation.pendingIntent(context, OPEN_TODAY_REQUEST_CODE))
      .setAutoCancel(true)
      .setOnlyAlertOnce(true)
      .setCategory(Notification.CATEGORY_REMINDER)
      .setVisibility(Notification.VISIBILITY_PRIVATE)
      .setColor(Color.rgb(31, 91, 130))
      .setWhen(System.currentTimeMillis())
      .build()

    return try {
      manager.notify(NOTIFICATION_ID, notification)
      true
    } catch (_: SecurityException) {
      false
    }
  }

  fun cancelNotification(context: Context) {
    notificationManager(context).cancel(NOTIFICATION_ID)
  }

  private fun canNotify(context: Context): Boolean {
    val manager = notificationManager(context)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && !manager.areNotificationsEnabled()) {
      return false
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel = manager.getNotificationChannel(CHANNEL_ID)
      if (channel == null || channel.importance == NotificationManager.IMPORTANCE_NONE) {
        return false
      }
    }
    return true
  }

  private fun notificationManager(context: Context): NotificationManager {
    return context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
  }
}
