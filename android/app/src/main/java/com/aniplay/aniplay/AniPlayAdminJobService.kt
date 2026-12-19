package com.aniplay.aniplay

import android.app.job.JobParameters
import android.app.job.JobService
import java.util.concurrent.Executors

class AniPlayAdminJobService : JobService() {
  private val bgExecutor = Executors.newSingleThreadExecutor { r ->
    Thread(r, "aniplay-admin-job").apply { isDaemon = true }
  }

  override fun onStartJob(params: JobParameters?): Boolean {
    if (!BuildConfig.IS_ADMIN_APP || !AniPlayAdminMonitor.isEnabled(this)) {
      return false
    }
    bgExecutor.execute {
      try {
        AniPlayAdminMonitor.pollOnceBlocking(applicationContext)
      } catch (_: Throwable) {
      } finally {
        jobFinished(params, false)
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
