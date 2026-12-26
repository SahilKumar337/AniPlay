package com.aniplay.aniplay

import android.app.job.JobParameters
import android.app.job.JobService
import java.util.concurrent.Executors

class AniPlaySyncJobService : JobService() {
  private val bgExecutor = Executors.newSingleThreadExecutor { r ->
    Thread(r, "aniplay-sync-outbox").apply { isDaemon = true }
  }

  override fun onStartJob(params: JobParameters?): Boolean {
    bgExecutor.execute {
      var retry = false
      try {
        retry = AniPlaySyncOutbox.flushBlocking(applicationContext)
      } catch (_: Throwable) {
        retry = true
      } finally {
        jobFinished(params, retry)
      }
    }
    return true
  }

  override fun onStopJob(params: JobParameters?): Boolean = true

  override fun onDestroy() {
    try { bgExecutor.shutdownNow() } catch (_: Throwable) {}
    super.onDestroy()
  }
}
