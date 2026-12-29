package expo.modules.studytools

import android.content.Context

internal object TodaySnapshotProvider {
  fun read(context: Context): TodaySnapshot {
    val today = ShanghaiTime.today()
    return TodayDatabaseReader.read(context, today) ?: StudyToolsStore.readToday(context)
  }
}
