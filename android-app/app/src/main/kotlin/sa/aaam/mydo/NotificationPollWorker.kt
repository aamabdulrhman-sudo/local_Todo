package sa.aaam.mydo

import android.content.Context
import android.webkit.CookieManager
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit

class NotificationPollWorker(
  context: Context,
  params: WorkerParameters
) : Worker(context, params) {

  override fun doWork(): Result {
    val prefs = applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val cookie = try {
      CookieManager.getInstance().getCookie(BuildConfig.APP_URL)
    } catch (_: Throwable) {
      null
    } ?: prefs.getString(KEY_CACHED_COOKIE, null)

    if (cookie.isNullOrBlank()) return Result.success()

    return try {
      val url = URL("${BuildConfig.APP_URL}/api/notifications/unread")
      val conn = (url.openConnection() as HttpURLConnection).apply {
        requestMethod = "GET"
        connectTimeout = 10000
        readTimeout = 10000
        setRequestProperty("Cookie", cookie)
        setRequestProperty("Accept", "application/json")
      }
      val code = conn.responseCode
      if (code == 200) {
        val text = conn.inputStream.bufferedReader().use { it.readText() }
        val json = JSONObject(text)

        // 1) عرض الإشعارات الجديدة غير المعروضة بعد
        val lastSeenId = prefs.getInt(KEY_LAST_SEEN_ID, 0)
        var maxId = lastSeenId
        val notifs = json.optJSONArray("notifications")
        if (notifs != null) {
          // العرض من الأقدم للأحدث
          for (i in notifs.length() - 1 downTo 0) {
            val n = notifs.optJSONObject(i) ?: continue
            val id = n.optInt("id", 0)
            if (id <= lastSeenId) continue
            if (id > maxId) maxId = id

            val type = n.optString("type", "reminder")
            val title = n.optString("title", "مكتب")
            val body = n.optString("body", "")
            NotificationHelper.showNotification(
              context = applicationContext,
              id = id,
              title = title,
              body = body,
              isReminder = type == "reminder"
            )
          }
        }
        if (maxId > lastSeenId) {
          prefs.edit().putInt(KEY_LAST_SEEN_ID, maxId).apply()
        }

        // 2) مزامنة التذكيرات القادمة مع AlarmManager
        val upcoming = json.optJSONArray("upcomingReminders")
        if (upcoming != null) {
          ReminderScheduler.syncReminders(applicationContext, upcoming.toString())
        }
      }
      conn.disconnect()
      Result.success()
    } catch (_: Exception) {
      Result.retry()
    }
  }

  companion object {
    const val PREFS_NAME = "maktab_prefs"
    const val KEY_CACHED_COOKIE = "cached_cookie"
    const val KEY_LAST_SEEN_ID = "last_seen_notif_id"
    private const val PERIODIC_WORK_NAME = "maktab_notif_poll"

    fun schedulePeriodic(context: Context) {
      val constraints = Constraints.Builder()
        .setRequiredNetworkType(NetworkType.CONNECTED)
        .build()
      val req = PeriodicWorkRequestBuilder<NotificationPollWorker>(15, TimeUnit.MINUTES)
        .setConstraints(constraints)
        .build()
      WorkManager.getInstance(context).enqueueUniquePeriodicWork(
        PERIODIC_WORK_NAME,
        ExistingPeriodicWorkPolicy.KEEP,
        req
      )
    }

    fun triggerNow(context: Context) {
      val constraints = Constraints.Builder()
        .setRequiredNetworkType(NetworkType.CONNECTED)
        .build()
      val req = OneTimeWorkRequestBuilder<NotificationPollWorker>()
        .setConstraints(constraints)
        .build()
      WorkManager.getInstance(context).enqueue(req)
    }
  }
}
