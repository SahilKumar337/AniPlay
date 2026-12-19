package com.aniplay.aniplay

import android.app.Service
import android.content.Intent
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import expo.modules.video.managers.VideoManager

/**
 * Lightweight START_NOT_STICKY task watchdog so swiping/cutting the app from Recents
 * while in Picture-in-Picture immediately pauses and stops ExoPlayer audio/playback.
 */
class AniPlayTaskCleanupService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    return START_NOT_STICKY
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    val mainHandler = Handler(Looper.getMainLooper())
    if (Looper.myLooper() == Looper.getMainLooper()) {
      try {
        VideoManager.pauseAndStopAllPlayers(stopPlayback = true)
      } catch (_: Throwable) {}
    } else {
      mainHandler.postAtFrontOfQueue {
        try {
          VideoManager.pauseAndStopAllPlayers(stopPlayback = true)
        } catch (_: Throwable) {}
      }
    }
    stopSelf()
    super.onTaskRemoved(rootIntent)
  }
}
