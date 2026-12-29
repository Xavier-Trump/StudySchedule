package expo.modules.studytools

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class ReminderReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != ReminderScheduler.ACTION_DAILY_REMINDER) {
      return
    }

    val settings = StudyToolsStore.readReminder(context)
    if (!settings.enabled) {
      ReminderScheduler.cancelAlarm(context)
      return
    }

    val nowMillis = System.currentTimeMillis()
    val today = ShanghaiTime.today(nowMillis)
    val scheduledDate = intent.getStringExtra(ReminderScheduler.EXTRA_SCHEDULED_DATE)
    val isCurrentReminder = scheduledDate == today &&
      ShanghaiTime.hasReachedTime(settings.time, nowMillis)

    if (isCurrentReminder) {
      val snapshot = TodaySnapshotProvider.read(context)
      if (snapshot.date == today && snapshot.pending > 0) {
        ReminderNotifier.notifyIfAllowed(
          context = context,
          shanghaiDate = today,
          pending = snapshot.pending,
          minutes = snapshot.minutes,
        )
      }
      ReminderScheduler.scheduleNext(context, forceTomorrow = true)
    } else {
      ReminderScheduler.scheduleNext(context, forceTomorrow = false)
    }
  }
}
