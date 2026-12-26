package com.aniplay.aniplay

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

class AniPlayDownloadService : Service() {

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    ensureChannel(this)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      stopForeground(STOP_FOREGROUND_REMOVE)
      stopSelf()
      return START_NOT_STICKY
    }

    val title = intent?.getStringExtra(EXTRA_TITLE) ?: "Downloading episode"
    val activeCount = intent?.getIntExtra(EXTRA_ACTIVE_COUNT, 1) ?: 1
    val progress = (intent?.getIntExtra(EXTRA_PROGRESS, 0) ?: 0).coerceIn(0, 100)
    val statusText = intent?.getStringExtra(EXTRA_STATUS_TEXT)?.trim().orEmpty()
    val contentText = if (activeCount > 1) {
      if (statusText.isNotEmpty()) "$activeCount active · $progress% · $statusText"
      else "$activeCount active downloads · $progress%"
    } else {
      if (statusText.isNotEmpty()) "$progress% · $statusText"
      else "$progress% complete"
    }

    val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
    val contentPi = if (launchIntent != null) {
      PendingIntent.getActivity(
        this,
        0,
        launchIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
    } else {
      null
    }

    val notification = NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(android.R.drawable.stat_sys_download)
      .setContentTitle(title)
      .setContentText(contentText)
      .setProgress(100, progress.coerceIn(0, 100), progress <= 0)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setCategory(NotificationCompat.CATEGORY_PROGRESS)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .apply {
        if (contentPi != null) setContentIntent(contentPi)
      }
      .build()

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(
        NOTIFICATION_ID,
        notification,
        ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
      )
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }
    return START_NOT_STICKY
  }

  companion object {
    const val CHANNEL_ID = "aniplay_downloads"
    const val NOTIFICATION_ID = 42071
    const val EXTRA_TITLE = "extra_title"
    const val EXTRA_ACTIVE_COUNT = "extra_active_count"
    const val EXTRA_PROGRESS = "extra_progress"
    const val EXTRA_STATUS_TEXT = "extra_status_text"
    const val ACTION_STOP = "com.aniplay.aniplay.STOP_DOWNLOAD_SERVICE"

    fun ensureChannel(context: Context) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        if (nm.getNotificationChannel(CHANNEL_ID) == null) {
          val ch = NotificationChannel(
            CHANNEL_ID,
            "Offline Downloads",
            NotificationManager.IMPORTANCE_LOW
          ).apply {
            description = "Shows progress for background episode downloads"
            setShowBadge(false)
          }
          nm.createNotificationChannel(ch)
        }
      }
    }

    fun update(context: Context, title: String, activeCount: Int, progress: Int, statusText: String? = null) {
      try {
        ensureChannel(context)
        val i = Intent(context, AniPlayDownloadService::class.java).apply {
          putExtra(EXTRA_TITLE, title)
          putExtra(EXTRA_ACTIVE_COUNT, activeCount)
          putExtra(EXTRA_PROGRESS, progress)
          if (!statusText.isNullOrBlank()) putExtra(EXTRA_STATUS_TEXT, statusText)
        }
        ContextCompat.startForegroundService(context, i)
      } catch (_: Throwable) {}
    }

    fun stop(context: Context) {
      try {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        nm?.cancel(NOTIFICATION_ID)
        val i = Intent(context, AniPlayDownloadService::class.java).apply {
          action = ACTION_STOP
        }
        context.startService(i)
      } catch (_: Throwable) {}
    }
  }
}
