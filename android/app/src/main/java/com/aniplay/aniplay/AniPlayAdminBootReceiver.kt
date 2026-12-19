package com.aniplay.aniplay

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class AniPlayAdminBootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    if (!BuildConfig.IS_ADMIN_APP) return
    val action = intent?.action ?: return
    if (action == Intent.ACTION_BOOT_COMPLETED || action == Intent.ACTION_MY_PACKAGE_REPLACED) {
      if (AniPlayAdminMonitor.isEnabled(context)) {
        AniPlayAdminMonitor.schedulePeriodicJob(context)
      }
    }
  }
}
