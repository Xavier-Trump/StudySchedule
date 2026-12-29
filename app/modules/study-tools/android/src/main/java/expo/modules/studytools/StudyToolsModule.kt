package expo.modules.studytools

import android.app.Activity
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import expo.modules.kotlin.activityresult.AppContextActivityResultContract
import expo.modules.kotlin.activityresult.AppContextActivityResultLauncher
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.IOException
import java.io.OutputStreamWriter
import java.io.Serializable
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean

private const val MAX_FILE_BYTES = 64L * 1024L * 1024L
private const val READ_BUFFER_BYTES = 8192
private const val JSON_MIME_TYPE = "application/json"
private const val DEFAULT_BACKUP_FILE_NAME = "studyschedule-backup.json"
private const val ACTION_OPEN = 1
private const val ACTION_SAVE = 2
private const val RESULT_OK = 1
private const val RESULT_CANCELED = 2
private const val RESULT_ERROR = 3
private val OPEN_MIME_TYPES = arrayOf(
  JSON_MIME_TYPE,
  "text/json",
  "text/plain",
  "application/octet-stream",
)
private const val HEX_DIGITS = "0123456789abcdef"

private data class DocumentRequest(
  val action: Int,
  val suggestedName: String = DEFAULT_BACKUP_FILE_NAME,
) : Serializable

private data class DocumentResult(
  val status: Int,
  val uri: Uri? = null,
  val resultCode: Int = 0,
)

private class DocumentContract : AppContextActivityResultContract<DocumentRequest, DocumentResult> {
  override fun createIntent(context: Context, input: DocumentRequest): Intent {
    return when (input.action) {
      ACTION_OPEN -> Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = "*/*"
        putExtra(Intent.EXTRA_MIME_TYPES, OPEN_MIME_TYPES)
      }

      ACTION_SAVE -> Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = JSON_MIME_TYPE
        putExtra(Intent.EXTRA_TITLE, input.suggestedName)
      }

      else -> throw IllegalArgumentException("Unsupported document action.")
    }
  }

  override fun parseResult(
    input: DocumentRequest,
    resultCode: Int,
    intent: Intent?,
  ): DocumentResult {
    return when (resultCode) {
      Activity.RESULT_OK -> DocumentResult(RESULT_OK, intent?.data)
      Activity.RESULT_CANCELED -> DocumentResult(RESULT_CANCELED)
      else -> DocumentResult(RESULT_ERROR, resultCode = resultCode)
    }
  }
}

class StudyToolsModule : Module() {
  private var documentLauncher: AppContextActivityResultLauncher<DocumentRequest, DocumentResult>? = null
  private val operationInProgress = AtomicBoolean(false)

  override fun definition() = ModuleDefinition {
    Name("StudyTools")
    Events("onShare")

    OnCreate {
      captureShareIntent(appContext.currentActivity?.intent)
      appContext.reactContext?.let { context ->
        ReminderNotifier.ensureChannel(context)
        ReminderScheduler.syncFromState(context)
        TodayWidgetProvider.refreshAndScheduleIfPresent(context)
      }
    }

    OnNewIntent { intent ->
      captureShareIntent(intent)
    }

    OnActivityEntersForeground {
      captureShareIntent(appContext.currentActivity?.intent)
    }

    OnStartObserving("onShare") {
      if (ShareInbox.hasPending()) {
        sendEvent("onShare")
      }
    }

    RegisterActivityContracts {
      documentLauncher = registerForActivityResult(DocumentContract())
    }

    Function("sha256") { text: String ->
      sha256Hex(text)
    }

    Function("updateToday") { date: String, done: Int, pending: Int, minutes: Int ->
      updateToday(date, done, pending, minutes)
    }

    Function("configureReminder") { enabled: Boolean, time: String ->
      configureReminder(enabled, time)
    }

    Function("getReminder") {
      val settings = StudyToolsStore.readReminder(requireApplicationContext())
      mapOf<String, Any>(
        "enabled" to settings.enabled,
        "time" to settings.time,
      )
    }

    Function("takeShare") {
      ShareInbox.take()
    }

    AsyncFunction("saveJson") Coroutine { text: String ->
      runDocumentOperation {
        saveJsonDocument(text)
      }
    }

    AsyncFunction("openJson") Coroutine { ->
      runDocumentOperation {
        openJsonDocument()
      }
    }
  }

  private fun captureShareIntent(intent: Intent?) {
    if (ShareInbox.capture(intent)) {
      sendEvent("onShare")
    }
  }

  private fun updateToday(date: String, done: Int, pending: Int, minutes: Int) {
    if (!ShanghaiTime.isValidDate(date)) {
      throw CodedException(
        "ERR_INVALID_DATE",
        "Today date must be a valid YYYY-MM-DD value.",
        null,
      )
    }
    if (done < 0 || pending < 0 || minutes < 0) {
      throw CodedException(
        "ERR_INVALID_TODAY_SUMMARY",
        "Today counts and minutes must not be negative.",
        null,
      )
    }

    val context = requireApplicationContext()
    val saved = StudyToolsStore.saveToday(
      context = context,
      date = date,
      done = done,
      pending = pending,
      minutes = minutes,
      updatedAtMillis = System.currentTimeMillis(),
    )
    if (!saved) {
      throw CodedException(
        "ERR_STATE_WRITE",
        "Unable to persist today's widget summary.",
        null,
      )
    }

    if (pending == 0) {
      ReminderNotifier.cancelNotification(context)
    }
    TodayWidgetProvider.refreshAndScheduleIfPresent(context)
  }

  private fun configureReminder(enabled: Boolean, time: String) {
    if (!ShanghaiTime.isValidTime(time)) {
      throw CodedException(
        "ERR_INVALID_REMINDER_TIME",
        "Reminder time must be a valid HH:mm value.",
        null,
      )
    }

    val context = requireApplicationContext()
    val saved = StudyToolsStore.saveReminder(context, enabled, time)
    if (!saved) {
      throw CodedException(
        "ERR_STATE_WRITE",
        "Unable to persist reminder settings.",
        null,
      )
    }

    if (enabled) {
      ReminderNotifier.ensureChannel(context)
      ReminderScheduler.cancelAlarm(context)
      ReminderScheduler.scheduleNext(context, forceTomorrow = false)
    } else {
      ReminderScheduler.cancelAlarm(context)
      ReminderNotifier.cancelNotification(context)
    }
  }

  private fun requireApplicationContext(): Context {
    return appContext.reactContext ?: throw CodedException(
      "ERR_APPLICATION_CONTEXT_UNAVAILABLE",
      "The application context is unavailable.",
      null,
    )
  }

  private suspend fun <T> runDocumentOperation(block: suspend () -> T): T {
    if (!operationInProgress.compareAndSet(false, true)) {
      throw CodedException(
        "ERR_DOCUMENT_BUSY",
        "Another document operation is already in progress.",
        null,
      )
    }

    return try {
      block()
    } finally {
      operationInProgress.set(false)
    }
  }

  private suspend fun openJsonDocument(): String? {
    val result = launchPicker(DocumentRequest(ACTION_OPEN))
    return when (result.status) {
      RESULT_CANCELED -> null
      RESULT_OK -> {
        val uri = result.uri ?: throw CodedException(
          "ERR_DOCUMENT_URI_MISSING",
          "The document picker did not return a file URI.",
          null,
        )
        withContext(Dispatchers.IO) {
          readUtf8Json(uri)
        }
      }

      else -> throw pickerError(result.resultCode)
    }
  }

  private suspend fun saveJsonDocument(text: String): Boolean {
    validateUtf8Size(text)
    val result = launchPicker(DocumentRequest(ACTION_SAVE))
    return when (result.status) {
      RESULT_CANCELED -> false
      RESULT_OK -> {
        val uri = result.uri ?: throw CodedException(
          "ERR_DOCUMENT_URI_MISSING",
          "The document picker did not return a file URI.",
          null,
        )
        withContext(Dispatchers.IO) {
          writeUtf8Json(uri, text)
        }
        true
      }

      else -> throw pickerError(result.resultCode)
    }
  }

  private suspend fun launchPicker(request: DocumentRequest): DocumentResult {
    val launcher = documentLauncher ?: throw CodedException(
      "ERR_DOCUMENT_PICKER_UNAVAILABLE",
      "The system document picker is unavailable.",
      null,
    )
    return withContext(Dispatchers.Main) { launcher.launch(request) }
  }

  private fun pickerError(resultCode: Int): CodedException {
    return CodedException(
      "ERR_DOCUMENT_PICKER_FAILED",
      "The system document picker failed with result code $resultCode.",
      null,
    )
  }

  private fun contentResolver(): ContentResolver {
    return appContext.reactContext?.contentResolver ?: throw CodedException(
      "ERR_CONTENT_RESOLVER_UNAVAILABLE",
      "The application content resolver is unavailable.",
      null,
    )
  }

  private fun readUtf8Json(uri: Uri): String {
    return try {
      val input = contentResolver().openInputStream(uri) ?: throw CodedException(
        "ERR_FILE_OPEN",
        "Unable to open the selected file.",
        null,
      )

      input.use { stream ->
        var bytes = ByteArray(READ_BUFFER_BYTES)
        var size = 0

        while (true) {
          if (size == bytes.size) {
            if (size.toLong() == MAX_FILE_BYTES) {
              val extraByte = ByteArray(1)
              val extraCount = stream.read(extraByte)
              if (extraCount == -1) {
                break
              }
              if (extraCount == 0) {
                throw IOException("The file stream returned no data.")
              }
              throw fileTooLarge()
            }
            val nextSize = minOf(MAX_FILE_BYTES, bytes.size.toLong() * 2L).toInt()
            bytes = bytes.copyOf(nextSize)
          }

          val count = stream.read(bytes, size, bytes.size - size)
          if (count == -1) {
            break
          }
          if (count == 0) {
            throw IOException("The file stream returned no data.")
          }
          size += count
        }

        decodeUtf8(bytes, size)
      }
    } catch (error: CancellationException) {
      throw error
    } catch (error: CodedException) {
      throw error
    } catch (error: SecurityException) {
      throw CodedException(
        "ERR_DOCUMENT_PERMISSION",
        "Unable to read the selected file.",
        error,
      )
    } catch (error: Exception) {
      throw CodedException(
        "ERR_FILE_READ",
        "Unable to read the selected file.",
        error,
      )
    }
  }

  private fun writeUtf8Json(uri: Uri, text: String) {
    try {
      val output = contentResolver().openOutputStream(uri, "wt") ?: throw CodedException(
        "ERR_FILE_OPEN",
        "Unable to open the selected file for writing.",
        null,
      )

      val encoder = Charsets.UTF_8.newEncoder()
        .onMalformedInput(CodingErrorAction.REPORT)
        .onUnmappableCharacter(CodingErrorAction.REPORT)

      OutputStreamWriter(output, encoder).use { writer ->
        writer.write(text)
      }
    } catch (error: CancellationException) {
      throw error
    } catch (error: CodedException) {
      throw error
    } catch (error: SecurityException) {
      throw CodedException(
        "ERR_DOCUMENT_PERMISSION",
        "Unable to write the selected file.",
        error,
      )
    } catch (error: Exception) {
      throw CodedException(
        "ERR_FILE_WRITE",
        "Unable to write the selected file.",
        error,
      )
    }
  }

  private fun decodeUtf8(bytes: ByteArray, size: Int): String {
    val decoder = Charsets.UTF_8.newDecoder()
      .onMalformedInput(CodingErrorAction.REPORT)
      .onUnmappableCharacter(CodingErrorAction.REPORT)

    val text = try {
      decoder.decode(ByteBuffer.wrap(bytes, 0, size)).toString()
    } catch (error: CharacterCodingException) {
      throw CodedException(
        "ERR_INVALID_UTF8",
        "The selected file is not valid UTF-8.",
        error,
      )
    }

    return if (text.startsWith('\uFEFF')) text.substring(1) else text
  }

  private fun validateUtf8Size(text: String) {
    var byteCount = 0L
    var index = 0

    while (index < text.length) {
      val character = text[index]
      val byteWidth = when {
        character.code <= 0x7F -> 1
        character.code <= 0x7FF -> 2
        Character.isHighSurrogate(character) -> {
          if (index + 1 >= text.length || !Character.isLowSurrogate(text[index + 1])) {
            throw invalidUtf8()
          }
          index += 1
          4
        }

        Character.isLowSurrogate(character) -> throw invalidUtf8()
        else -> 3
      }

      byteCount += byteWidth
      if (byteCount > MAX_FILE_BYTES) {
        throw fileTooLarge()
      }
      index += 1
    }
  }

  private fun fileTooLarge(): CodedException {
    return CodedException(
      "ERR_FILE_TOO_LARGE",
      "The file exceeds the 64 MiB limit.",
      null,
    )
  }

  private fun invalidUtf8(): CodedException {
    return CodedException(
      "ERR_INVALID_UTF8",
      "The text is not valid UTF-8.",
      null,
    )
  }

  private fun sha256Hex(text: String): String {
    val digest = MessageDigest.getInstance("SHA-256")
      .digest(text.toByteArray(Charsets.UTF_8))
    val output = StringBuilder(digest.size * 2)

    for (byte in digest) {
      val value = byte.toInt() and 0xFF
      output.append(HEX_DIGITS[value ushr 4])
      output.append(HEX_DIGITS[value and 0x0F])
    }
    return output.toString()
  }
}
