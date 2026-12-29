package expo.modules.studytools

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class WidgetRefreshReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action == TodayWidgetProvider.ACTION_REFRESH_WIDGET) {
      TodayWidgetProvider.refreshAndScheduleIfPresent(context)
    }
  }
}
