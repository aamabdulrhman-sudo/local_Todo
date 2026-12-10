package sa.aaam.mydo

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.RingtoneManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

object NotificationHelper {
  const val CHANNEL_REMINDERS = "maktab_reminders"
  const val CHANNEL_UPDATES = "maktab_updates"

  fun ensureChannels(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    val reminderChannel = NotificationChannel(
      CHANNEL_REMINDERS,
      "تذكيرات المهام",
      NotificationManager.IMPORTANCE_HIGH
    ).apply {
      description = "تنبيهات وتذكيرات مواعيد المهام"
      enableVibration(true)
      vibrationPattern = longArrayOf(0, 250, 150, 250)
    }

    val updatesChannel = NotificationChannel(
      CHANNEL_UPDATES,
      "إشعارات القوائم المشتركة",
      NotificationManager.IMPORTANCE_DEFAULT
    ).apply {
      description = "إشعارات المهام الجديدة في القوائم المشتركة"
      enableVibration(true)
    }

    nm.createNotificationChannel(reminderChannel)
    nm.createNotificationChannel(updatesChannel)
  }

  fun hasPermission(context: Context): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.POST_NOTIFICATIONS
      ) == PackageManager.PERMISSION_GRANTED
    } else {
      NotificationManagerCompat.from(context).areNotificationsEnabled()
    }
  }

  fun showNotification(
    context: Context,
    id: Int,
    title: String,
    body: String,
    isReminder: Boolean = true
  ) {
    ensureChannels(context)
    if (!hasPermission(context)) return

    val intent = Intent(context, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
    val pendingIntent = PendingIntent.getActivity(
      context,
      id,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    val channelId = if (isReminder) CHANNEL_REMINDERS else CHANNEL_UPDATES
    val soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)

    val notification = NotificationCompat.Builder(context, channelId)
      .setSmallIcon(R.drawable.ic_notif_bell)
      .setContentTitle(title.ifBlank { "مكتب — تذكير" })
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setPriority(if (isReminder) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT)
      .setCategory(if (isReminder) NotificationCompat.CATEGORY_REMINDER else NotificationCompat.CATEGORY_MESSAGE)
      .setSound(soundUri)
      .setVibrate(longArrayOf(0, 250, 150, 250))
      .setAutoCancel(true)
      .setContentIntent(pendingIntent)
      .build()

    try {
      NotificationManagerCompat.from(context).notify(id, notification)
    } catch (_: SecurityException) {
      // Ignore if permission revoked concurrently
    }
  }
}
