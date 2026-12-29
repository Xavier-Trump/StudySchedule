package expo.modules.studytools

import android.content.Context
import android.content.SharedPreferences

internal data class TodaySnapshot(
  val date: String?,
  val done: Int,
  val pending: Int,
  val minutes: Int,
  val updatedAtMillis: Long,
)

internal data class ReminderSettings(
  val enabled: Boolean,
  val time: String,
  val lastNotifiedDate: String?,
)

internal object StudyToolsStore {
  const val DEFAULT_REMINDER_TIME = "20:00"

  private const val PREFERENCES_NAME = "study_tools_anonymous_state"
  private const val KEY_TODAY_DATE = "today_date"
  private const val KEY_DONE = "done_count"
  private const val KEY_PENDING = "pending_count"
  private const val KEY_MINUTES = "remaining_minutes"
  private const val KEY_UPDATED_AT = "updated_at"
  private const val KEY_REMINDER_ENABLED = "reminder_enabled"
  private const val KEY_REMINDER_TIME = "reminder_time"
  private const val KEY_LAST_NOTIFIED_DATE = "last_notified_date"
  private val lock = Any()

  fun readToday(context: Context): TodaySnapshot {
    val preferences = preferences(context)
    val date = preferences.getString(KEY_TODAY_DATE, null)
      ?.takeIf(ShanghaiTime::isValidDate)
    if (date == null) {
      return TodaySnapshot(null, 0, 0, 0, 0L)
    }
    return TodaySnapshot(
      date = date,
      done = preferences.getInt(KEY_DONE, 0).coerceAtLeast(0),
      pending = preferences.getInt(KEY_PENDING, 0).coerceAtLeast(0),
      minutes = preferences.getInt(KEY_MINUTES, 0).coerceAtLeast(0),
      updatedAtMillis = preferences.getLong(KEY_UPDATED_AT, 0L).coerceAtLeast(0L),
    )
  }

  fun saveToday(
    context: Context,
    date: String,
    done: Int,
    pending: Int,
    minutes: Int,
    updatedAtMillis: Long,
  ): Boolean {
    return preferences(context).edit()
      .putString(KEY_TODAY_DATE, date)
      .putInt(KEY_DONE, done)
      .putInt(KEY_PENDING, pending)
      .putInt(KEY_MINUTES, minutes)
      .putLong(KEY_UPDATED_AT, updatedAtMillis)
      .commit()
  }

  fun readReminder(context: Context): ReminderSettings {
    val preferences = preferences(context)
    return ReminderSettings(
      enabled = preferences.getBoolean(KEY_REMINDER_ENABLED, false),
      time = preferences.getString(KEY_REMINDER_TIME, null)
        ?.takeIf(ShanghaiTime::isValidTime)
        ?: DEFAULT_REMINDER_TIME,
      lastNotifiedDate = preferences.getString(KEY_LAST_NOTIFIED_DATE, null)
        ?.takeIf(ShanghaiTime::isValidDate),
    )
  }

  fun saveReminder(context: Context, enabled: Boolean, time: String): Boolean {
    return preferences(context).edit()
      .putBoolean(KEY_REMINDER_ENABLED, enabled)
      .putString(KEY_REMINDER_TIME, time)
      .commit()
  }

  fun markNotifiedOnce(context: Context, shanghaiDate: String): Boolean {
    synchronized(lock) {
      val preferences = preferences(context)
      if (preferences.getString(KEY_LAST_NOTIFIED_DATE, null) == shanghaiDate) {
        return false
      }
      return preferences.edit()
        .putString(KEY_LAST_NOTIFIED_DATE, shanghaiDate)
        .commit()
    }
  }

  private fun preferences(context: Context): SharedPreferences {
    return context.applicationContext.getSharedPreferences(PREFERENCES_NAME, Context.MODE_PRIVATE)
  }
}
