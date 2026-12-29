package expo.modules.studytools

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent

internal object ReminderScheduler {
  const val ACTION_DAILY_REMINDER = "expo.modules.studytools.action.DAILY_REMINDER"
  const val EXTRA_SCHEDULED_DATE = "scheduled_shanghai_date"

  private const val REMINDER_REQUEST_CODE = 6200

  fun syncFromState(context: Context) {
    val settings = StudyToolsStore.readReminder(context)
    if (settings.enabled) {
      scheduleNext(context, forceTomorrow = false)
    } else {
      cancelAlarm(context)
    }
  }

  fun scheduleNext(context: Context, forceTomorrow: Boolean) {
    val settings = StudyToolsStore.readReminder(context)
    if (!settings.enabled) {
      cancelAlarm(context)
      return
    }

    val nowMillis = System.currentTimeMillis()
    val today = ShanghaiTime.today(nowMillis)
    val skipToday = forceTomorrow || settings.lastNotifiedDate == today
    val triggerAtMillis = ShanghaiTime.nextTrigger(
      time = settings.time,
      nowMillis = nowMillis,
      skipToday = skipToday,
    )
    val scheduledDate = ShanghaiTime.today(triggerAtMillis)
    val pendingIntent = reminderPendingIntent(context, scheduledDate)
    val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    alarmManager.setAndAllowWhileIdle(
      AlarmManager.RTC_WAKEUP,
      triggerAtMillis,
      pendingIntent,
    )
  }

  fun cancelAlarm(context: Context) {
    val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    val pendingIntent = reminderPendingIntent(context, scheduledDate = null)
    alarmManager.cancel(pendingIntent)
    pendingIntent.cancel()
  }

  private fun reminderPendingIntent(
    context: Context,
    scheduledDate: String?,
  ): PendingIntent {
    val intent = Intent(context, ReminderReceiver::class.java)
      .setAction(ACTION_DAILY_REMINDER)
    if (scheduledDate != null) {
      intent.putExtra(EXTRA_SCHEDULED_DATE, scheduledDate)
    }
    return PendingIntent.getBroadcast(
      context,
      REMINDER_REQUEST_CODE,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }
}
