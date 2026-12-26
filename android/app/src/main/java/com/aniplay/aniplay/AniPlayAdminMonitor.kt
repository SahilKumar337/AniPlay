package com.aniplay.aniplay

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.WritableArray
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

object AniPlayAdminMonitor {
  const val ALERT_CHANNEL_ID = "aniplay_admin_alerts"
  const val MONITOR_CHANNEL_ID = "aniplay_admin_monitor"
  const val MONITOR_NOTIFICATION_ID = 52001
  const val JOB_ID = 52099
  private const val PREFS_NAME = "aniplay_admin_monitor_prefs"
  private const val DEFAULT_BASE_URL = "https://aniplay-slugmap.skr246357.workers.dev"
  private const val DEFAULT_ENABLED_TYPES = "feedback,stream_error,app_error,comment,reply,signup"

  const val EXTRA_OPEN_ADMIN = "aniplay_open_admin"
  const val EXTRA_EVENT_ID = "aniplay_event_id"
  const val EXTRA_TICKET_ID = "aniplay_ticket_id"
  const val EXTRA_EVENT_TYPE = "aniplay_event_type"
  const val EXTRA_ANIME_ID = "aniplay_anime_id"

  private val isPolling = AtomicBoolean(false)

  @Volatile
  private var reactContextRef: WeakReference<ReactApplicationContext>? = null

  @Volatile
  var pendingLaunchPayload: JSONObject? = null
    private set

  private val httpClient: OkHttpClient by lazy {
    OkHttpClient.Builder()
      .dns(AniPlayResilientDns)
      .connectTimeout(8, TimeUnit.SECONDS)
      .readTimeout(10, TimeUnit.SECONDS)
      .retryOnConnectionFailure(true)
      .build()
  }

  private fun prefs(context: Context): SharedPreferences =
    context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  fun attachReactContext(reactContext: ReactApplicationContext) {
    reactContextRef = WeakReference(reactContext)
  }

  fun captureLaunchIntent(intent: Intent?): Boolean {
    if (!BuildConfig.IS_ADMIN_APP || intent == null) return false
    if (!intent.getBooleanExtra(EXTRA_OPEN_ADMIN, false)) return false

    val payload = JSONObject().apply {
      put("openAdminHub", true)
      put("eventId", intent.getIntExtra(EXTRA_EVENT_ID, 0))
      put("ticketId", intent.getIntExtra(EXTRA_TICKET_ID, 0))
      put("eventType", intent.getStringExtra(EXTRA_EVENT_TYPE) ?: "")
      put("animeId", intent.getStringExtra(EXTRA_ANIME_ID) ?: "")
      put("ts", System.currentTimeMillis())
    }
    pendingLaunchPayload = payload

    try {
      val ctx = reactContextRef?.get()
      if (ctx != null && ctx.hasActiveReactInstance()) {
        val map = Arguments.createMap().apply {
          putBoolean("openAdminHub", true)
          putInt("eventId", payload.optInt("eventId", 0))
          putInt("ticketId", payload.optInt("ticketId", 0))
          putString("eventType", payload.optString("eventType", ""))
          putString("animeId", payload.optString("animeId", ""))
        }
        ctx
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit("aniplayAdminLaunch", map)
      }
    } catch (_: Throwable) {}
    return true
  }

  fun consumePendingLaunchPayload(): WritableMap? {
    val payload = pendingLaunchPayload ?: return null
    pendingLaunchPayload = null
    return Arguments.createMap().apply {
      putBoolean("openAdminHub", payload.optBoolean("openAdminHub", true))
      putInt("eventId", payload.optInt("eventId", 0))
      putInt("ticketId", payload.optInt("ticketId", 0))
      putString("eventType", payload.optString("eventType", ""))
      putString("animeId", payload.optString("animeId", ""))
    }
  }

  fun ensureNotificationChannels(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return

    if (nm.getNotificationChannel(ALERT_CHANNEL_ID) == null) {
      val alertChannel = NotificationChannel(
        ALERT_CHANNEL_ID,
        "AniPlay Admin Alerts",
        NotificationManager.IMPORTANCE_HIGH,
      ).apply {
        description = "Instant alerts for user issues, broken streams, comments & signups"
        enableLights(true)
        lightColor = Color.parseColor("#7C3AED")
        enableVibration(true)
        vibrationPattern = longArrayOf(0L, 140L, 90L, 160L)
        lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
      }
      nm.createNotificationChannel(alertChannel)
    }

    if (nm.getNotificationChannel(MONITOR_CHANNEL_ID) == null) {
      val monitorChannel = NotificationChannel(
        MONITOR_CHANNEL_ID,
        "Live Admin Monitor",
        NotificationManager.IMPORTANCE_MIN,
      ).apply {
        description = "Low-battery persistent listener for instant admin notifications"
        setShowBadge(false)
        setSound(null, null)
        enableVibration(false)
      }
      nm.createNotificationChannel(monitorChannel)
    }
  }

  fun isEnabled(context: Context): Boolean =
    BuildConfig.IS_ADMIN_APP && prefs(context).getBoolean("enabled", true)

  fun isForegroundMonitorEnabled(context: Context): Boolean =
    BuildConfig.IS_ADMIN_APP && prefs(context).getBoolean("foreground_service", true)

  fun getIntervalSeconds(context: Context): Int =
    prefs(context).getInt("interval_sec", 12).coerceIn(8, 120)

  fun getLastSeenEventId(context: Context): Int =
    prefs(context).getInt("last_event_id", 0)

  fun setLastSeenEventId(context: Context, eventId: Int) {
    if (eventId <= 0) return
    val cur = getLastSeenEventId(context)
    if (eventId > cur) {
      prefs(context).edit().putInt("last_event_id", eventId).apply()
    }
  }

  fun getEnabledTypes(context: Context): Set<String> {
    val raw = prefs(context).getString("enabled_types", DEFAULT_ENABLED_TYPES) ?: DEFAULT_ENABLED_TYPES
    return raw.split(',')
      .map { it.trim().lowercase() }
      .filter { it.isNotEmpty() }
      .toSet()
  }

  fun configure(
    context: Context,
    enabled: Boolean,
    foregroundService: Boolean,
    intervalSec: Int,
    lastEventId: Int,
    enabledTypes: List<String>?,
    baseUrl: String?,
  ) {
    if (!BuildConfig.IS_ADMIN_APP) return
    val p = prefs(context)
    val ed = p.edit()
      .putBoolean("enabled", enabled)
      .putBoolean("foreground_service", foregroundService)
      .putInt("interval_sec", intervalSec.coerceIn(8, 120))

    if (lastEventId > p.getInt("last_event_id", 0)) {
      ed.putInt("last_event_id", lastEventId)
    }
    if (enabledTypes != null) {
      val joined = enabledTypes.map { it.trim().lowercase() }.filter { it.isNotEmpty() }.joinToString(",")
      ed.putString("enabled_types", joined)
    }
    if (!baseUrl.isNullOrBlank()) {
      ed.putString("base_url", baseUrl.trim().trimEnd('/'))
    }
    ed.apply()

    ensureNotificationChannels(context)
    if (enabled) {
      schedulePeriodicJob(context)
      if (foregroundService) {
        startForegroundMonitor(context)
      } else {
        stopForegroundMonitor(context)
      }
    } else {
      stopForegroundMonitor(context)
      cancelPeriodicJob(context)
    }
  }

  fun getStatusMap(context: Context): WritableMap {
    val p = prefs(context)
    val typesArr = Arguments.createArray()
    getEnabledTypes(context).forEach { typesArr.pushString(it) }
    return Arguments.createMap().apply {
      putBoolean("isAdminBuild", BuildConfig.IS_ADMIN_APP)
      putBoolean("enabled", isEnabled(context))
      putBoolean("foregroundService", isForegroundMonitorEnabled(context))
      putInt("intervalSec", getIntervalSeconds(context))
      putInt("lastSeenEventId", getLastSeenEventId(context))
      putString("baseUrl", p.getString("base_url", DEFAULT_BASE_URL) ?: DEFAULT_BASE_URL)
      putArray("enabledTypes", typesArr)
      putDouble("lastPollAt", p.getLong("last_poll_at", 0L).toDouble())
    }
  }

  fun startForegroundMonitor(context: Context) {
    if (!BuildConfig.IS_ADMIN_APP) return
    try {
      ensureNotificationChannels(context)
      val i = Intent(context.applicationContext, AniPlayAdminMonitorService::class.java)
      ContextCompat.startForegroundService(context.applicationContext, i)
    } catch (_: Throwable) {}
  }

  fun stopForegroundMonitor(context: Context) {
    try {
      val i = Intent(context.applicationContext, AniPlayAdminMonitorService::class.java).apply {
        action = AniPlayAdminMonitorService.ACTION_STOP
      }
      context.applicationContext.startService(i)
    } catch (_: Throwable) {}
  }

  fun schedulePeriodicJob(context: Context) {
    if (!BuildConfig.IS_ADMIN_APP) return
    try {
      val js = context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as? JobScheduler ?: return
      val component = ComponentName(context.applicationContext, AniPlayAdminJobService::class.java)
      val builder = JobInfo.Builder(JOB_ID, component)
        .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
        .setPersisted(true)
        .setPeriodic(15 * 60 * 1000L)
      js.schedule(builder.build())
    } catch (_: Throwable) {}
  }

  fun cancelPeriodicJob(context: Context) {
    try {
      val js = context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as? JobScheduler ?: return
      js.cancel(JOB_ID)
    } catch (_: Throwable) {}
  }

  private fun isNetworkConnected(context: Context): Boolean {
    return try {
      val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return true
      val net = cm.activeNetwork ?: return false
      val caps = cm.getNetworkCapabilities(net) ?: return false
      caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    } catch (_: Throwable) {
      true
    }
  }

  private fun formatNotificationPrefix(eventType: String): String = when (eventType.lowercase()) {
    "feedback" -> "Feedback / Issue"
    "stream_error" -> "Broken Stream"
    "app_error" -> "App Crash"
    "comment" -> "New Comment"
    "reply" -> "New Reply"
    "signup" -> "New User Joined"
    "playback" -> "Watching Live"
    "app_open" -> "App Opened"
    else -> "AniPlay Alert"
  }

  fun postAdminAlertNotification(
    context: Context,
    title: String,
    body: String,
    eventId: Int,
    eventType: String,
    ticketId: Int = 0,
    animeId: String? = null,
  ) {
    if (!BuildConfig.IS_ADMIN_APP) return
    try {
      ensureNotificationChannels(context)
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return

      val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        putExtra(EXTRA_OPEN_ADMIN, true)
        putExtra(EXTRA_EVENT_ID, eventId)
        putExtra(EXTRA_TICKET_ID, ticketId)
        putExtra(EXTRA_EVENT_TYPE, eventType)
        if (!animeId.isNullOrBlank()) putExtra(EXTRA_ANIME_ID, animeId)
      }

      val notifId = if (eventId > 0) 52100 + (eventId % 4000) else ((System.currentTimeMillis() and 0x7fff).toInt() + 56200)
      val pendingIntent = if (launchIntent != null) {
        PendingIntent.getActivity(
          context.applicationContext,
          notifId,
          launchIntent,
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
      } else {
        null
      }

      val accentColorInt = when (eventType.lowercase()) {
        "feedback", "app_error" -> Color.parseColor("#EC4899")
        "stream_error" -> Color.parseColor("#EF4444")
        "signup" -> Color.parseColor("#10B981")
        else -> Color.parseColor("#7C3AED")
      }

      val cleanBody = body.ifBlank { formatNotificationPrefix(eventType) }
      val notif = NotificationCompat.Builder(context.applicationContext, ALERT_CHANNEL_ID)
        .setSmallIcon(R.drawable.ic_aniplay_notif)
        .setColor(accentColorInt)
        .setContentTitle(title.ifBlank { formatNotificationPrefix(eventType) })
        .setContentText(cleanBody)
        .setStyle(NotificationCompat.BigTextStyle().bigText(cleanBody))
        .setSubText(formatNotificationPrefix(eventType))
        .setCategory(NotificationCompat.CATEGORY_MESSAGE)
        .setPriority(NotificationCompat.PRIORITY_HIGH)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        .setAutoCancel(true)
        .setGroup("aniplay_admin_alerts")
        .setDefaults(NotificationCompat.DEFAULT_ALL)
        .apply {
          if (pendingIntent != null) setContentIntent(pendingIntent)
        }
        .build()

      nm.notify(notifId, notif)
    } catch (_: Throwable) {}
  }

  /**
   * Polls /admin/events once on the caller's background thread.
   * Safe against re-entrancy and never posts duplicate notifications for seen event IDs.
   */
  fun pollOnceBlocking(context: Context): Int {
    if (!isEnabled(context)) return 0
    val apiKey = BuildConfig.ADMIN_API_KEY
    if (apiKey.isBlank()) return 0
    if (!isNetworkConnected(context)) return 0
    if (!isPolling.compareAndSet(false, true)) return 0

    try {
      val appCtx = context.applicationContext
      val p = prefs(appCtx)
      val baseUrl = (p.getString("base_url", DEFAULT_BASE_URL) ?: DEFAULT_BASE_URL).trimEnd('/')
      var sinceId = p.getInt("last_event_id", 0)

      // Initial seed: jump to current latestEventId cleanly without re-alerting historical rows
      if (sinceId <= 0) {
        val seedReq = Request.Builder()
          .url("$baseUrl/admin/events?limit=1")
          .header("Authorization", "Bearer $apiKey")
          .get()
          .build()
        httpClient.newCall(seedReq).execute().use { resp ->
          p.edit().putLong("last_poll_at", System.currentTimeMillis()).apply()
          if (!resp.isSuccessful) return 0
          val raw = resp.body?.string() ?: return 0
          val json = JSONObject(raw)
          val latestId = json.optInt("latestEventId", 0)
          if (latestId > 0) {
            p.edit().putInt("last_event_id", latestId).apply()
          }
          return 0
        }
      }

      val req = Request.Builder()
        .url("$baseUrl/admin/events?sinceId=$sinceId&limit=50")
        .header("Authorization", "Bearer $apiKey")
        .get()
        .build()

      httpClient.newCall(req).execute().use { resp ->
        p.edit().putLong("last_poll_at", System.currentTimeMillis()).apply()
        if (!resp.isSuccessful) return 0
        val raw = resp.body?.string() ?: return 0
        val json = JSONObject(raw)
        val events = json.optJSONArray("events") ?: JSONArray()
        val latestFromServer = json.optInt("latestEventId", 0)
        val enabledTypes = getEnabledTypes(appCtx)

        var maxSeen = sinceId
        var notifiedCount = 0
        val newEventsForJs = ArrayList<JSONObject>()

        for (i in 0 until events.length()) {
          val ev = events.optJSONObject(i) ?: continue
          val evId = ev.optInt("id", 0)
          if (evId <= sinceId) continue
          if (evId > maxSeen) maxSeen = evId
          newEventsForJs.add(ev)

          val evType = ev.optString("event_type", "").lowercase()
          val shouldNotify = enabledTypes.contains("all") || enabledTypes.contains(evType)
          if (shouldNotify && notifiedCount < 6) {
            val prefix = formatNotificationPrefix(evType)
            val title = ev.optString("title", prefix)
            val body = ev.optString("body", "")
            val animeId = ev.optString("anime_id", "")
            val ticketId = ev.optInt("ticket_id", 0)
            postAdminAlertNotification(
              context = appCtx,
              title = title,
              body = body,
              eventId = evId,
              eventType = evType,
              ticketId = ticketId,
              animeId = animeId,
            )
            notifiedCount++
          }
        }

        val finalMaxId = maxOf(maxSeen, latestFromServer)
        if (finalMaxId > sinceId) {
          p.edit().putInt("last_event_id", finalMaxId).apply()
        }

        if (newEventsForJs.isNotEmpty()) {
          emitEventsToJs(newEventsForJs, finalMaxId)
        }
        return notifiedCount
      }
    } catch (_: Throwable) {
      return 0
    } finally {
      isPolling.set(false)
    }
  }

  private fun emitEventsToJs(events: List<JSONObject>, latestEventId: Int) {
    try {
      val ctx = reactContextRef?.get() ?: return
      if (!ctx.hasActiveReactInstance()) return
      val arr: WritableArray = Arguments.createArray()
      for (ev in events) {
        val m = Arguments.createMap().apply {
          putInt("id", ev.optInt("id", 0))
          putString("event_type", ev.optString("event_type", ""))
          putString("severity", ev.optString("severity", "info"))
          putString("title", ev.optString("title", ""))
          putString("body", ev.optString("body", ""))
          putString("actor_name", ev.optString("actor_name", ""))
          putString("anime_id", ev.optString("anime_id", ""))
          putString("anime_title", ev.optString("anime_title", ""))
          putInt("episode", ev.optInt("episode", 0))
          putInt("ticket_id", ev.optInt("ticket_id", 0))
          putInt("created_at", ev.optInt("created_at", 0))
        }
        arr.pushMap(m)
      }
      val payload = Arguments.createMap().apply {
        putArray("events", arr)
        putInt("latestEventId", latestEventId)
      }
      ctx
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit("aniplayAdminEventsReceived", payload)
    } catch (_: Throwable) {}
  }

  fun readableArrayToList(arr: ReadableArray?): List<String>? {
    if (arr == null) return null
    val list = ArrayList<String>(arr.size())
    for (i in 0 until arr.size()) {
      val s = arr.getString(i)
      if (!s.isNullOrBlank()) list.add(s)
    }
    return list
  }
}
