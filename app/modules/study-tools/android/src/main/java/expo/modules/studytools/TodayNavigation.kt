package expo.modules.studytools

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri

internal object TodayNavigation {
  private const val TODAY_URI = "studyschedule://today"

  fun pendingIntent(context: Context, requestCode: Int): PendingIntent {
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(TODAY_URI)).apply {
      setPackage(context.packageName)
      addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }
    return PendingIntent.getActivity(
      context,
      requestCode,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }
}
