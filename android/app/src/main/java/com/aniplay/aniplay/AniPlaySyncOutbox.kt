package com.aniplay.aniplay

import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Context
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

/**
 * Durable, OS-persisted offline-first mutation outbox for Supabase watchlist/progress sync.
 * Uses Android's built-in JobScheduler (zero extra Gradle dependencies) + AniPlayResilientDns.
 * Writes are atomic (tmp -> rename) and keyed by `userId::animeId` so the latest mutation wins.
 * Passwords/refresh tokens are never stored; if a JWT expires (401/403) while the app is closed,
 * ops stay queued so JS flushes them using Supabase's refreshed session on next launch.
 */
object AniPlaySyncOutbox {
  private const val FILE_NAME = "aniplay_sync_outbox.json"
  private const val JOB_ID = 42081
  private const val MAX_OPS = 200
  private const val BACKOFF_MS = 30_000L
  private val lock = Any()
  private val JSON_MEDIA = "application/json; charset=utf-8".toMediaType()

  private val syncClient: OkHttpClient by lazy {
    OkHttpClient.Builder()
      .dns(AniPlayResilientDns)
      .protocols(listOf(Protocol.HTTP_2, Protocol.HTTP_1_1))
      .connectTimeout(8, TimeUnit.SECONDS)
      .readTimeout(12, TimeUnit.SECONDS)
      .writeTimeout(12, TimeUnit.SECONDS)
      .retryOnConnectionFailure(true)
      .build()
  }

  private fun outboxFile(context: Context): File = File(context.applicationContext.filesDir, FILE_NAME)

  private fun readStoreLocked(context: Context): JSONObject {
    val file = outboxFile(context)
    if (!file.exists()) return JSONObject().put("ops", JSONObject())
    return try {
      val root = JSONObject(file.readText(Charsets.UTF_8))
      if (!root.has("ops") || root.optJSONObject("ops") == null) {
        root.put("ops", JSONObject())
      }
      root
    } catch (_: Throwable) {
      JSONObject().put("ops", JSONObject())
    }
  }

  private fun writeStoreLocked(context: Context, root: JSONObject) {
    val file = outboxFile(context)
    val tmp = File(file.parentFile, "$FILE_NAME.tmp")
    try {
      tmp.writeText(root.toString(), Charsets.UTF_8)
      if (!tmp.renameTo(file)) {
        file.writeText(root.toString(), Charsets.UTF_8)
        tmp.delete()
      }
    } catch (_: Throwable) {
      try { tmp.delete() } catch (_: Throwable) {}
    }
  }

  private fun trimOpsLocked(ops: JSONObject) {
    if (ops.length() <= MAX_OPS) return
    val keys = ArrayList<Pair<String, Long>>(ops.length())
    val it = ops.keys()
    while (it.hasNext()) {
      val k = it.next()
      val ts = ops.optJSONObject(k)?.optLong("updatedAt", 0L) ?: 0L
      keys.add(k to ts)
    }
    keys.sortBy { it.second }
    val removeCount = ops.length() - MAX_OPS
    for (i in 0 until removeCount) {
      ops.remove(keys[i].first)
    }
  }

  fun enqueue(
    context: Context,
    supabaseUrl: String,
    anonKey: String,
    accessToken: String,
    userId: String,
    animeId: String,
    op: String,
    payloadJson: String?,
  ) {
    val cleanUrl = supabaseUrl.trim().trimEnd('/')
    if (!cleanUrl.startsWith("https://") || userId.isBlank() || animeId.isBlank()) return
    if (op != "upsert_watchlist" && op != "delete_watchlist") return

    val key = "$userId::$animeId"
    synchronized(lock) {
      val root = readStoreLocked(context)
      root.put("supabaseUrl", cleanUrl)
      if (anonKey.isNotBlank()) root.put("anonKey", anonKey)
      if (accessToken.isNotBlank()) root.put("accessToken", accessToken)

      val ops = root.getJSONObject("ops")
      val entry = JSONObject().apply {
        put("key", key)
        put("userId", userId)
        put("animeId", animeId)
        put("op", op)
        put("updatedAt", System.currentTimeMillis())
        if (op == "upsert_watchlist" && !payloadJson.isNullOrBlank()) {
          put("payload", JSONObject(payloadJson))
        }
      }
      ops.put(key, entry)
      trimOpsLocked(ops)
      writeStoreLocked(context, root)
    }
    scheduleJob(context)
  }

  fun scheduleIfPending(context: Context) {
    val hasPending = synchronized(lock) {
      readStoreLocked(context).optJSONObject("ops")?.length()?.let { it > 0 } == true
    }
    if (hasPending) scheduleJob(context)
  }

  private fun scheduleJob(context: Context) {
    try {
      val appCtx = context.applicationContext
      val js = appCtx.getSystemService(Context.JOB_SCHEDULER_SERVICE) as? JobScheduler ?: return
      val component = ComponentName(appCtx, AniPlaySyncJobService::class.java)
      val info = JobInfo.Builder(JOB_ID, component)
        .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
        .setPersisted(true)
        .setBackoffCriteria(BACKOFF_MS, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
        .build()
      js.schedule(info)
    } catch (_: Throwable) {}
  }

  fun getPendingJson(context: Context): String {
    synchronized(lock) {
      val ops = readStoreLocked(context).optJSONObject("ops") ?: return "[]"
      val arr = JSONArray()
      val it = ops.keys()
      while (it.hasNext()) {
        val item = ops.optJSONObject(it.next())
        if (item != null) arr.put(item)
      }
      return arr.toString()
    }
  }

  fun clearKeys(context: Context, keys: List<String>) {
    if (keys.isEmpty()) return
    synchronized(lock) {
      val root = readStoreLocked(context)
      val ops = root.optJSONObject("ops") ?: return
      var changed = false
      for (k in keys) {
        if (ops.has(k)) {
          ops.remove(k)
          changed = true
        }
      }
      if (changed) writeStoreLocked(context, root)
    }
  }

  fun clearAll(context: Context) {
    synchronized(lock) {
      try {
        outboxFile(context).delete()
      } catch (_: Throwable) {}
    }
    try {
      val js = context.applicationContext.getSystemService(Context.JOB_SCHEDULER_SERVICE) as? JobScheduler
      js?.cancel(JOB_ID)
    } catch (_: Throwable) {}
  }

  /**
   * Executes queued REST mutations while online.
   * Returns true if transient network/5xx errors remain and JobScheduler should retry with backoff.
   */
  fun flushBlocking(context: Context): Boolean {
    val snapshot = synchronized(lock) {
      val root = readStoreLocked(context)
      val ops = root.optJSONObject("ops") ?: return false
      if (ops.length() == 0) return false
      val url = root.optString("supabaseUrl", "")
      val anon = root.optString("anonKey", "")
      val token = root.optString("accessToken", "")
      if (!url.startsWith("https://") || anon.isBlank() || token.isBlank()) return false
      val entries = ArrayList<JSONObject>(ops.length())
      val it = ops.keys()
      while (it.hasNext()) {
        ops.optJSONObject(it.next())?.let { e -> entries.add(e) }
      }
      Triple(url, anon to token, entries)
    }

    val (baseUrl, creds, entries) = snapshot
    val (anonKey, accessToken) = creds
    val succeededKeys = ArrayList<String>()
    var needsRetry = false

    for (entry in entries) {
      val key = entry.optString("key", "")
      val op = entry.optString("op", "")
      val userId = entry.optString("userId", "")
      val animeId = entry.optString("animeId", "")
      if (key.isBlank() || userId.isBlank() || animeId.isBlank()) {
        if (key.isNotBlank()) succeededKeys.add(key)
        continue
      }

      try {
        val req = when (op) {
          "upsert_watchlist" -> {
            val payload = entry.optJSONObject("payload")
            if (payload == null) {
              succeededKeys.add(key)
              continue
            }
            Request.Builder()
              .url("$baseUrl/rest/v1/watchlist?on_conflict=user_id,anime_id")
              .header("apikey", anonKey)
              .header("Authorization", "Bearer $accessToken")
              .header("Prefer", "resolution=merge-duplicates,return=minimal")
              .post(payload.toString().toRequestBody(JSON_MEDIA))
              .build()
          }
          "delete_watchlist" -> {
            val uEnc = URLEncoder.encode(userId, "UTF-8")
            val aEnc = URLEncoder.encode(animeId, "UTF-8")
            Request.Builder()
              .url("$baseUrl/rest/v1/watchlist?user_id=eq.$uEnc&anime_id=eq.$aEnc")
              .header("apikey", anonKey)
              .header("Authorization", "Bearer $accessToken")
              .header("Prefer", "return=minimal")
              .delete()
              .build()
          }
          else -> {
            succeededKeys.add(key)
            continue
          }
        }

        syncClient.newCall(req).execute().use { resp ->
          val code = resp.code
          when {
            code in 200..299 -> succeededKeys.add(key)
            // Expired JWT while app was closed: keep items for JS session-refreshed flush on next open
            code == 401 || code == 403 -> {
              if (succeededKeys.isNotEmpty()) clearKeys(context, succeededKeys)
              return false
            }
            code == 400 || code == 422 -> succeededKeys.add(key) // Malformed payload won't succeed on retry
            else -> needsRetry = true // 429 / 5xx transient
          }
        }
      } catch (_: Throwable) {
        needsRetry = true
      }
    }

    if (succeededKeys.isNotEmpty()) clearKeys(context, succeededKeys)
    return needsRetry
  }
}
