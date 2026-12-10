package sa.aaam.mydo

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class ReminderReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val taskId = intent.getIntExtra(EXTRA_TASK_ID, (System.currentTimeMillis() % 100000).toInt())
    val title = intent.getStringExtra(EXTRA_TITLE) ?: "⏰ تذكير بمهمة"
    val body = intent.getStringExtra(EXTRA_BODY) ?: "لديك مهمة مجدولة الآن"

    NotificationHelper.showNotification(
      context = context,
      id = 60000 + (taskId and 0x7FFF),
      title = title,
      body = body,
      isReminder = true
    )
  }

  companion object {
    const val EXTRA_TASK_ID = "task_id"
    const val EXTRA_TITLE = "title"
    const val EXTRA_BODY = "body"
  }
}
