package expo.modules.studytools

import android.content.Intent

internal object ShareInbox {
  private const val MAX_SHARE_TEXT_LENGTH = 64 * 1024
  private const val EXTRA_SHARE_HANDLED = "expo.modules.studytools.SHARE_HANDLED"

  private val lock = Any()
  private var pendingShare: String? = null
  private var lastHandledIntent: Intent? = null

  fun capture(intent: Intent?): Boolean {
    if (intent == null) {
      return false
    }

    synchronized(lock) {
      if (intent === lastHandledIntent) {
        return false
      }
      if (wasAlreadyHandled(intent)) {
        return false
      }

      val text = extractShareText(intent) ?: return false
      try {
        intent.putExtra(EXTRA_SHARE_HANDLED, true)
      } catch (_: RuntimeException) {
      }
      lastHandledIntent = intent
      pendingShare = text
      return true
    }
  }

  fun take(): String? {
    synchronized(lock) {
      val value = pendingShare
      pendingShare = null
      return value
    }
  }

  fun hasPending(): Boolean {
    synchronized(lock) {
      return pendingShare != null
    }
  }

  private fun wasAlreadyHandled(intent: Intent): Boolean {
    return try {
      intent.getBooleanExtra(EXTRA_SHARE_HANDLED, false)
    } catch (_: RuntimeException) {
      false
    }
  }

  private fun extractShareText(intent: Intent): String? {
    if (intent.action != Intent.ACTION_SEND) {
      return null
    }
    val mimeType = intent.type
    if (mimeType != null && !mimeType.startsWith("text/", ignoreCase = true)) {
      return null
    }

    val rawText = try {
      intent.getCharSequenceExtra(Intent.EXTRA_TEXT)
    } catch (_: RuntimeException) {
      null
    } ?: return null

    if (rawText.isBlank() || rawText.length > MAX_SHARE_TEXT_LENGTH) {
      return null
    }
    return rawText.toString()
  }
}
