package com.aniplay.aniplay

import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

class AniPlayAdminMonitorService : Service() {
  companion object {
    const val ACTION_STOP = "com.aniplay.admin.STOP_MONITOR_SERVICE"
  }

  private var executor: ScheduledExecutorService? = null
  private var futureTask: ScheduledFuture<*>? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    if (!BuildConfig.IS_ADMIN_APP) {
      stopSelf()
      return
    }
    AniPlayAdminMonitor.ensureNotificationChannels(this)
    executor = Executors.newSingleThreadScheduledExecutor { r ->
      Thread(r, "aniplay-admin-monitor").apply { isDaemon = true }
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (!BuildConfig.IS_ADMIN_APP || intent?.action == ACTION_STOP || !AniPlayAdminMonitor.isForegroundMonitorEnabled(this)) {
      stopForeground(STOP_FOREGROUND_REMOVE)
      stopSelf()
      return START_NOT_STICKY
    }

    val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      putExtra(AniPlayAdminMonitor.EXTRA_OPEN_ADMIN, true)
    }
    val pi = if (launchIntent != null) {
      PendingIntent.getActivity(
        this,
        AniPlayAdminMonitor.MONITOR_NOTIFICATION_ID,
        launchIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    } else {
      null
    }

    val notification = NotificationCompat.Builder(this, AniPlayAdminMonitor.MONITOR_CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_aniplay_notif)
      .setContentTitle("AniPlay Admin · Live Monitor Active")
      .setContentText("Listening for user feedback, broken streams & live alerts")
      .setOngoing(true)
      .setSilent(true)
      .setOnlyAlertOnce(true)
      .setPriority(NotificationCompat.PRIORITY_MIN)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .apply {
        if (pi != null) setContentIntent(pi)
      }
      .build()

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(
        AniPlayAdminMonitor.MONITOR_NOTIFICATION_ID,
        notification,
        ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
      )
    } else {
      startForeground(AniPlayAdminMonitor.MONITOR_NOTIFICATION_ID, notification)
    }

    schedulePoller()
    return START_STICKY
  }

  private fun schedulePoller() {
    val exec = executor ?: return
    futureTask?.cancel(false)
    val intervalSec = AniPlayAdminMonitor.getIntervalSeconds(this).toLong()
    futureTask = exec.scheduleWithFixedDelay(
      {
        try {
          if (!AniPlayAdminMonitor.isEnabled(applicationContext) || !AniPlayAdminMonitor.isForegroundMonitorEnabled(applicationContext)) {
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return@scheduleWithFixedDelay
          }
          AniPlayAdminMonitor.pollOnceBlocking(applicationContext)
        } catch (_: Throwable) {}
      },
      2L,
      intervalSec,
      TimeUnit.SECONDS,
    )
  }

  override fun onDestroy() {
    try { futureTask?.cancel(true) } catch (_: Throwable) {}
    try { executor?.shutdownNow() } catch (_: Throwable) {}
    futureTask = null
    executor = null
    super.onDestroy()
  }
}
