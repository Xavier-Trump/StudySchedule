package expo.modules.studytools

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews

class TodayWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetIds: IntArray,
  ) {
    updateWidgetIds(context, appWidgetManager, appWidgetIds)
    if (appWidgetIds.isNotEmpty()) {
      scheduleNextMidnightRefresh(context)
    }
  }

  override fun onAppWidgetOptionsChanged(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetId: Int,
    newOptions: android.os.Bundle,
  ) {
    updateWidgetIds(context, appWidgetManager, intArrayOf(appWidgetId))
    scheduleNextMidnightRefresh(context)
  }

  override fun onEnabled(context: Context) {
    refreshAndScheduleIfPresent(context)
  }

  override fun onDisabled(context: Context) {
    cancelMidnightRefresh(context)
  }

  companion object {
    const val ACTION_REFRESH_WIDGET = "expo.modules.studytools.action.REFRESH_WIDGET"
    private const val REFRESH_REQUEST_CODE = 6300
    private const val OPEN_TODAY_REQUEST_CODE = 6301

    fun refreshAndScheduleIfPresent(context: Context) {
      val appWidgetManager = AppWidgetManager.getInstance(context)
      val appWidgetIds = widgetIds(context, appWidgetManager)
      if (appWidgetIds.isEmpty()) {
        cancelMidnightRefresh(context)
        return
      }
      updateWidgetIds(context, appWidgetManager, appWidgetIds)
      scheduleNextMidnightRefresh(context)
    }

    fun scheduleNextMidnightRefresh(context: Context) {
      val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
      val pendingIntent = refreshPendingIntent(context)
      alarmManager.setAndAllowWhileIdle(
        AlarmManager.RTC_WAKEUP,
        ShanghaiTime.nextMidnight(),
        pendingIntent,
      )
    }

    fun cancelMidnightRefresh(context: Context) {
      val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
      val pendingIntent = refreshPendingIntent(context)
      alarmManager.cancel(pendingIntent)
      pendingIntent.cancel()
    }

    private fun widgetIds(
      context: Context,
      appWidgetManager: AppWidgetManager,
    ): IntArray {
      return appWidgetManager.getAppWidgetIds(
        ComponentName(context, TodayWidgetProvider::class.java),
      )
    }

    private fun updateWidgetIds(
      context: Context,
      appWidgetManager: AppWidgetManager,
      appWidgetIds: IntArray,
    ) {
      if (appWidgetIds.isEmpty()) {
        return
      }
      val views = buildViews(context)
      for (appWidgetId in appWidgetIds) {
        appWidgetManager.updateAppWidget(appWidgetId, views)
      }
    }

    private fun buildViews(context: Context): RemoteViews {
      val snapshot = TodaySnapshotProvider.read(context)
      val today = ShanghaiTime.today()
      val snapshotDate = snapshot.date
      val hasSnapshot = snapshotDate != null
      val snapshotIsCurrent = snapshotDate == today
      val displayDate = snapshotDate ?: today
      val monthDay = ShanghaiTime.formatMonthDay(displayDate)

      val dateLabel = when {
        !hasSnapshot -> context.getString(R.string.today_widget_date_only, monthDay)
        snapshotIsCurrent -> context.getString(R.string.today_widget_date_only, monthDay)
        else -> context.getString(R.string.today_widget_stale_date, monthDay)
      }
      val updatedTime = ShanghaiTime.formatUpdatedTime(displayDate, snapshot.updatedAtMillis)
      val updateLabel = when {
        !hasSnapshot -> context.getString(R.string.today_widget_waiting)
        snapshotIsCurrent -> context.getString(R.string.today_widget_updated, updatedTime)
        else -> context.getString(R.string.today_widget_expired, updatedTime)
      }
      val minutesLabel = context.getString(R.string.today_widget_minutes_value, snapshot.minutes)

      val views = RemoteViews(context.packageName, R.layout.today_widget)
      views.setTextViewText(R.id.widget_date, dateLabel)
      views.setTextViewText(R.id.widget_done, snapshot.done.toString())
      views.setTextViewText(R.id.widget_pending, snapshot.pending.toString())
      views.setTextViewText(R.id.widget_minutes, minutesLabel)
      views.setTextViewText(R.id.widget_updated, updateLabel)
      views.setContentDescription(
        R.id.today_widget_root,
        context.getString(
          R.string.today_widget_accessibility,
          dateLabel,
          snapshot.done,
          snapshot.pending,
          snapshot.minutes,
          updateLabel,
        ),
      )
      views.setOnClickPendingIntent(
        R.id.today_widget_root,
        TodayNavigation.pendingIntent(context, OPEN_TODAY_REQUEST_CODE),
      )
      return views
    }

    private fun refreshPendingIntent(context: Context): PendingIntent {
      val intent = Intent(context, WidgetRefreshReceiver::class.java)
        .setAction(ACTION_REFRESH_WIDGET)
      return PendingIntent.getBroadcast(
        context,
        REFRESH_REQUEST_CODE,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    }
  }
}
