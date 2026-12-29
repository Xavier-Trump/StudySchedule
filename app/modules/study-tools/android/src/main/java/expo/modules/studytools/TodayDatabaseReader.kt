package expo.modules.studytools

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import java.io.File

internal object TodayDatabaseReader {
  private const val DATABASE_DIRECTORY = "SQLite"
  private const val DATABASE_NAME = "kaoyan.db"

  // Mirrors the visible task selection and pending totals in backend getDay().
  private const val TODAY_SUMMARY_QUERY = """
    SELECT
      COALESCE(SUM(CASE WHEN t.status = 'done' THEN 1 ELSE 0 END), 0) AS done_count,
      COALESCE(SUM(CASE WHEN t.status = 'pending' THEN 1 ELSE 0 END), 0) AS pending_count,
      COALESCE(SUM(CASE WHEN t.status = 'pending' THEN t.planned_minutes ELSE 0 END), 0) AS remaining_minutes
    FROM tasks t
    JOIN courses c ON c.id = t.course_id
    JOIN plans p ON p.id = t.plan_id
    JOIN episodes e ON e.id = t.episode_id
    WHERE c.deleted_at IS NULL
      AND t.status IN ('pending', 'done', 'skipped')
      AND t.scheduled_date = ?
  """

  fun read(context: Context, date: String): TodaySnapshot? {
    var database: SQLiteDatabase? = null
    return try {
      val databaseFile = File(
        File(context.filesDir.canonicalFile, DATABASE_DIRECTORY),
        DATABASE_NAME,
      )
      if (!databaseFile.isFile) {
        return null
      }

      val openedDatabase = SQLiteDatabase.openDatabase(
        databaseFile.canonicalPath,
        null,
        SQLiteDatabase.OPEN_READONLY,
      )
      database = openedDatabase
      openedDatabase.rawQuery(TODAY_SUMMARY_QUERY, arrayOf(date)).use { cursor ->
        if (!cursor.moveToFirst()) {
          null
        } else {
          TodaySnapshot(
            date = date,
            done = cursor.getLong(0).coerceIn(0L, Int.MAX_VALUE.toLong()).toInt(),
            pending = cursor.getLong(1).coerceIn(0L, Int.MAX_VALUE.toLong()).toInt(),
            minutes = cursor.getLong(2).coerceIn(0L, Int.MAX_VALUE.toLong()).toInt(),
            updatedAtMillis = System.currentTimeMillis(),
          )
        }
      }
    } catch (_: Exception) {
      null
    } finally {
      try {
        database?.close()
      } catch (_: Exception) {
      }
    }
  }
}
