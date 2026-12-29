package expo.modules.studytools

import java.util.Calendar
import java.util.Locale
import java.util.TimeZone

internal object ShanghaiTime {
  private val zone: TimeZone = TimeZone.getTimeZone("Asia/Shanghai")
  private val datePattern = Regex("""\d{4}-\d{2}-\d{2}""")
  private val timePattern = Regex("""\d{2}:\d{2}""")

  fun today(nowMillis: Long = System.currentTimeMillis()): String {
    return formatIso(calendarAt(nowMillis))
  }

  fun isValidDate(value: String): Boolean {
    if (!datePattern.matches(value)) {
      return false
    }
    val year = value.substring(0, 4).toIntOrNull() ?: return false
    val month = value.substring(5, 7).toIntOrNull() ?: return false
    val day = value.substring(8, 10).toIntOrNull() ?: return false
    if (year !in 1970..9999 || month !in 1..12) {
      return false
    }

    val maximumDay = when (month) {
      2 -> if (isLeapYear(year)) 29 else 28
      4, 6, 9, 11 -> 30
      else -> 31
    }
    return day in 1..maximumDay
  }

  fun isValidTime(value: String): Boolean {
    return parseTime(value) != null
  }

  fun nextTrigger(
    time: String,
    nowMillis: Long = System.currentTimeMillis(),
    skipToday: Boolean = false,
  ): Long {
    val (hour, minute) = parseTime(time)
      ?: throw IllegalArgumentException("Reminder time must use HH:mm.")
    val target = calendarAt(nowMillis).apply {
      set(Calendar.HOUR_OF_DAY, hour)
      set(Calendar.MINUTE, minute)
      set(Calendar.SECOND, 0)
      set(Calendar.MILLISECOND, 0)
    }
    if (skipToday || target.timeInMillis <= nowMillis) {
      target.add(Calendar.DAY_OF_YEAR, 1)
    }
    return target.timeInMillis
  }

  fun nextMidnight(nowMillis: Long = System.currentTimeMillis()): Long {
    return calendarAt(nowMillis).apply {
      add(Calendar.DAY_OF_YEAR, 1)
      set(Calendar.HOUR_OF_DAY, 0)
      set(Calendar.MINUTE, 0)
      set(Calendar.SECOND, 1)
      set(Calendar.MILLISECOND, 0)
    }.timeInMillis
  }

  fun hasReachedTime(time: String, nowMillis: Long = System.currentTimeMillis()): Boolean {
    val (hour, minute) = parseTime(time) ?: return false
    val now = calendarAt(nowMillis)
    val currentMinutes = now.get(Calendar.HOUR_OF_DAY) * 60 + now.get(Calendar.MINUTE)
    return currentMinutes >= hour * 60 + minute
  }

  fun formatMonthDay(date: String): String {
    val month = date.substring(5, 7).toIntOrNull() ?: return date
    val day = date.substring(8, 10).toIntOrNull() ?: return date
    return "${month}月${day}日"
  }

  fun formatUpdatedTime(date: String, updatedAtMillis: Long): String {
    if (updatedAtMillis <= 0L) {
      return formatMonthDay(date)
    }
    val updated = calendarAt(updatedAtMillis)
    val clock = String.format(
      Locale.US,
      "%02d:%02d",
      updated.get(Calendar.HOUR_OF_DAY),
      updated.get(Calendar.MINUTE),
    )
    val updatedDate = formatIso(updated)
    return if (updatedDate == date) {
      clock
    } else {
      "${formatMonthDay(updatedDate)} $clock"
    }
  }

  private fun parseTime(value: String): Pair<Int, Int>? {
    if (!timePattern.matches(value)) {
      return null
    }
    val hour = value.substring(0, 2).toIntOrNull() ?: return null
    val minute = value.substring(3, 5).toIntOrNull() ?: return null
    if (hour !in 0..23 || minute !in 0..59) {
      return null
    }
    return hour to minute
  }

  private fun calendarAt(millis: Long): Calendar {
    return Calendar.getInstance(zone, Locale.US).apply {
      timeInMillis = millis
    }
  }

  private fun formatIso(calendar: Calendar): String {
    return String.format(
      Locale.US,
      "%04d-%02d-%02d",
      calendar.get(Calendar.YEAR),
      calendar.get(Calendar.MONTH) + 1,
      calendar.get(Calendar.DAY_OF_MONTH),
    )
  }

  private fun isLeapYear(year: Int): Boolean {
    return year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)
  }
}
