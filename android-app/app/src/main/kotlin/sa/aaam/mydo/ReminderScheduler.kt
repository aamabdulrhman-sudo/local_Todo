package sa.aaam.mydo

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import org.json.JSONArray
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

object ReminderScheduler {
  private const val PREFS_NAME = "maktab_prefs"
  private const val KEY_REMINDERS_JSON = "upcoming_reminders_json"
  private const val KEY_SCHEDULED_IDS = "scheduled_reminder_ids"

  fun syncReminders(context: Context, remindersJson: String) {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val oldIds = prefs.getStringSet(KEY_SCHEDULED_IDS, emptySet())?.toSet() ?: emptySet()
    val newIds = mutableSetOf<String>()
    val now = System.currentTimeMillis()

    val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager

    try {
      val arr = JSONArray(remindersJson)
      for (i in 0 until arr.length()) {
        val obj = arr.optJSONObject(i) ?: continue
        val taskId = obj.optInt("id", -1)
        val title = obj.optString("title", "").trim()
        val remindAt = obj.optString("remind_at", "").trim()
        val listName = obj.optString("list_name", "").trim()
        if (taskId <= 0 || title.isEmpty() || remindAt.isEmpty()) continue

        val triggerAtMs = parseIsoToEpochMillis(remindAt) ?: continue
        if (triggerAtMs <= now) continue

        val body = if (listName.isNotEmpty()) "$title — ($listName)" else title
        scheduleAlarm(context, alarmManager, taskId, triggerAtMs, body)
        newIds.add(taskId.toString())
      }
    } catch (_: Exception) {
      return
    }

    // Cancel alarms for tasks removed, completed, or whose reminder was cleared
    for (oldIdStr in oldIds) {
      if (oldIdStr !in newIds) {
        oldIdStr.toIntOrNull()?.let { cancelAlarm(context, alarmManager, it) }
      }
    }

    prefs.edit()
      .putString(KEY_REMINDERS_JSON, remindersJson)
      .putStringSet(KEY_SCHEDULED_IDS, newIds)
      .apply()
  }

  fun rescheduleAllFromPrefs(context: Context) {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val json = prefs.getString(KEY_REMINDERS_JSON, null) ?: return
    syncReminders(context, json)
  }

  fun clearAll(context: Context) {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val oldIds = prefs.getStringSet(KEY_SCHEDULED_IDS, emptySet())?.toSet() ?: emptySet()
    val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    for (idStr in oldIds) {
      idStr.toIntOrNull()?.let { cancelAlarm(context, alarmManager, it) }
    }
    prefs.edit()
      .remove(KEY_REMINDERS_JSON)
      .remove(KEY_SCHEDULED_IDS)
      .apply()
  }

  private fun scheduleAlarm(
    context: Context,
    alarmManager: AlarmManager,
    taskId: Int,
    triggerAtMs: Long,
    body: String
  ) {
    val intent = Intent(context, ReminderReceiver::class.java).apply {
      putExtra(ReminderReceiver.EXTRA_TASK_ID, taskId)
      putExtra(ReminderReceiver.EXTRA_TITLE, "⏰ تذكير بمهمة")
      putExtra(ReminderReceiver.EXTRA_BODY, body)
    }
    val pi = PendingIntent.getBroadcast(
      context,
      requestCodeFor(taskId),
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        if (alarmManager.canScheduleExactAlarms()) {
          alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi)
        } else {
          alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi)
        }
      } else {
        alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi)
      }
    } catch (_: SecurityException) {
      alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi)
    }
  }

  private fun cancelAlarm(context: Context, alarmManager: AlarmManager, taskId: Int) {
    val intent = Intent(context, ReminderReceiver::class.java)
    val pi = PendingIntent.getBroadcast(
      context,
      requestCodeFor(taskId),
      intent,
      PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
    )
    if (pi != null) {
      alarmManager.cancel(pi)
      pi.cancel()
    }
  }

  private fun requestCodeFor(taskId: Int): Int = 50000 + (taskId and 0x7FFF)

  private fun parseIsoToEpochMillis(iso: String): Long? {
    val patterns = arrayOf(
      "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'",
      "yyyy-MM-dd'T'HH:mm:ss'Z'",
      "yyyy-MM-dd'T'HH:mm:ss.SSSXXX",
      "yyyy-MM-dd'T'HH:mm:ssXXX"
    )
    for (p in patterns) {
      try {
        val sdf = SimpleDateFormat(p, Locale.US).apply {
          timeZone = TimeZone.getTimeZone("UTC")
        }
        val d = sdf.parse(iso)
        if (d != null) return d.time
      } catch (_: Exception) {
      }
    }
    return null
  }
}
