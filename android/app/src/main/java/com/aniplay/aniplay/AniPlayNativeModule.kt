package com.aniplay.aniplay

import android.app.Activity
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Rect
import android.media.AudioManager
import android.media.ExifInterface
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.media.MediaScannerConnection
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.DataReader
import androidx.media3.common.Format as Media3Format
import androidx.media3.common.util.ParsableByteArray
import androidx.media3.common.util.TimestampAdjuster
import androidx.media3.common.util.UnstableApi
import androidx.media3.extractor.DefaultExtractorInput
import androidx.media3.extractor.Extractor
import androidx.media3.extractor.ExtractorOutput
import androidx.media3.extractor.PositionHolder
import androidx.media3.extractor.SeekMap
import androidx.media3.extractor.TrackOutput
import androidx.media3.extractor.text.SubtitleParser
import androidx.media3.extractor.ts.AdtsExtractor
import androidx.media3.extractor.ts.DefaultTsPayloadReaderFactory
import androidx.media3.extractor.ts.TsExtractor
import androidx.media3.muxer.BufferInfo as Media3BufferInfo
import androidx.media3.muxer.Mp4Muxer
import androidx.media3.muxer.SeekableMuxerOutput
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.Process
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableArray
import com.facebook.react.bridge.WritableMap
import com.facebook.react.interfaces.ExtraWindowEventListener
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.modules.network.OkHttpClientProvider
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.EOFException
import java.io.File
import java.io.FileDescriptor
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.net.URI
import java.net.URL
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.util.concurrent.Callable
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.ThreadFactory
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlin.math.abs
import kotlin.math.roundToInt

class AniPlayNativeModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "AniPlayNative"

  private val mainHandler = Handler(Looper.getMainLooper())
  private val ioExecutor = Executors.newCachedThreadPool { r ->
    Thread({
      try {
        Process.setThreadPriority(Process.THREAD_PRIORITY_LESS_FAVORABLE)
      } catch (_: Throwable) {}
      r.run()
    }, "aniplay-io")
  }
  private val downloadExecutor = Executors.newFixedThreadPool(
    2,
    ThreadFactory { r ->
      Thread({
        try {
          Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
        } catch (_: Throwable) {}
        r.run()
      }, "aniplay-dl").apply {
        priority = Thread.MIN_PRIORITY
      }
    },
  )
  private val audioManager: AudioManager? by lazy {
    reactApplicationContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
  }
  private val connectivityManager: ConnectivityManager? by lazy {
    reactApplicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
  }
  @Volatile private var networkCallbackRegistered: Boolean = false
  @Volatile private var lastEmittedConnected: Boolean? = null
  @Volatile private var lastEmittedTransport: String? = null
  @Volatile private var pendingBrightness: Float = -1f
  @Volatile private var brightnessPosted: Boolean = false
  @Volatile private var lastVolumeTarget: Int = -1
  @Volatile private var lastHapticUptimeMs: Long = 0L
  @Volatile private var vibratorInitialized: Boolean = false
  @Volatile private var cachedVibrator: Vibrator? = null
  @Volatile private var cachedSystemHapticsEnabled: Boolean = true
  @Volatile private var cachedSystemHapticsCheckedAtMs: Long = 0L
  private val supportedPrimitivesCache = ConcurrentHashMap<Int, Boolean>()

  private val brightnessApplyRunnable = Runnable {
    brightnessPosted = false
    try {
      val activity = reactApplicationContext.currentActivity ?: return@Runnable
      val lp = activity.window.attributes
      val target = pendingBrightness
      if (abs(lp.screenBrightness - target) > 0.002f) {
        lp.screenBrightness = target
        activity.window.attributes = lp
      }
    } catch (_: Throwable) {}
  }
  private val scraperHttpClient: okhttp3.OkHttpClient by lazy {
    OkHttpClientProvider.getOkHttpClient().newBuilder()
      .followRedirects(false)
      .followSslRedirects(false)
      .cache(null)
      .build()
  }
  @Volatile private var avatarPickerPromise: Promise? = null
  private val pipelineWarmed = AtomicBoolean(false)
  private val prewarmedStreamUrls = ConcurrentHashMap<String, Long>()

  private val activityEventListener = object : BaseActivityEventListener() {
    override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
      if (requestCode != AVATAR_PICK_REQUEST_CODE) return
      val promise = avatarPickerPromise
      avatarPickerPromise = null
      if (promise == null) return

      val uri = if (resultCode == Activity.RESULT_OK) data?.data else null
      if (uri == null) {
        promise.resolve(null)
        return
      }

      // Acquire a ParcelFileDescriptor synchronously while the transient gallery grant is fresh
      val resolver = reactApplicationContext.contentResolver
      val pfd: ParcelFileDescriptor? = try {
        resolver.openFileDescriptor(uri, "r")
      } catch (_: Throwable) {
        null
      }

      ioExecutor.execute {
        try {
          val dataUrl = encodeAvatarFromUri(uri, pfd)
          promise.resolve(dataUrl)
        } catch (t: Throwable) {
          promise.reject("AVATAR_DECODE_ERROR", t.message ?: "Could not process selected image", t)
        } finally {
          try { pfd?.close() } catch (_: Throwable) {}
        }
      }
    }
  }

  private val modalWindowListener = object : ExtraWindowEventListener {
    override fun onExtraWindowCreate(window: Window) {
      try {
        val activity = reactApplicationContext.currentActivity
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && activity != null) {
          val attrs = window.attributes
          val hostCutout = activity.window.attributes.layoutInDisplayCutoutMode
          if (attrs.layoutInDisplayCutoutMode != hostCutout) {
            attrs.layoutInDisplayCutoutMode = hostCutout
            window.attributes = attrs
          }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          window.addFlags(WindowManager.LayoutParams.FLAG_BLUR_BEHIND)
          val attrs = window.attributes
          if (attrs.blurBehindRadius != 20) {
            attrs.blurBehindRadius = 20
            window.attributes = attrs
          }
        }
      } catch (_: Throwable) {}
    }

    override fun onExtraWindowDestroy(window: Window) {}
  }

  private val networkEmitRunnable = Runnable {
    try {
      val (connected, transport) = resolveNetworkSnapshot()
      if (lastEmittedConnected == connected && lastEmittedTransport == transport) return@Runnable
      lastEmittedConnected = connected
      lastEmittedTransport = transport
      val payload = Arguments.createMap().apply {
        putBoolean("isConnected", connected)
        putString("transport", transport)
        putDouble("atMs", System.currentTimeMillis().toDouble())
      }
      sendEvent("AniPlayNetworkChanged", payload)
    } catch (_: Throwable) {}
  }

  private val networkCallback = object : ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: Network) {
      scheduleNetworkEmit()
    }

    override fun onLost(network: Network) {
      scheduleNetworkEmit()
    }

    override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
      scheduleNetworkEmit()
    }
  }

  private fun scheduleNetworkEmit() {
    mainHandler.removeCallbacks(networkEmitRunnable)
    mainHandler.postDelayed(networkEmitRunnable, 250L)
  }

  private fun resolveNetworkSnapshot(): Pair<Boolean, String> {
    val cm = connectivityManager ?: return true to "unknown"
    return try {
      val activeNet = cm.activeNetwork ?: return false to "none"
      val caps = cm.getNetworkCapabilities(activeNet) ?: return false to "none"
      val hasInternet = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
      val transport = when {
        caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
        caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
        caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
        caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "vpn"
        else -> if (hasInternet) "other" else "none"
      }
      val connected = hasInternet && (
        caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) ||
          caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
          caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ||
          caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) ||
          caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
        )
      connected to if (connected) transport else "none"
    } catch (_: Throwable) {
      true to "unknown"
    }
  }

  init {
    AniPlayAdminMonitor.attachReactContext(reactContext)
    reactContext.addActivityEventListener(activityEventListener)
    reactContext.addExtraWindowEventListener(modalWindowListener)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      try {
        connectivityManager?.registerDefaultNetworkCallback(networkCallback)
        networkCallbackRegistered = true
        val initial = resolveNetworkSnapshot()
        lastEmittedConnected = initial.first
        lastEmittedTransport = initial.second
      } catch (_: Throwable) {
        networkCallbackRegistered = false
      }
    }
  }

  override fun invalidate() {
    try {
      mainHandler.removeCallbacks(networkEmitRunnable)
      if (networkCallbackRegistered) {
        connectivityManager?.unregisterNetworkCallback(networkCallback)
        networkCallbackRegistered = false
      }
    } catch (_: Throwable) {}
    try {
      reactApplicationContext.removeActivityEventListener(activityEventListener)
      reactApplicationContext.removeExtraWindowEventListener(modalWindowListener)
    } catch (_: Throwable) {}
    super.invalidate()
  }

  private fun calculateInSampleSize(rawW: Int, rawH: Int, reqSize: Int): Int {
    var inSampleSize = 1
    if (rawH > reqSize || rawW > reqSize) {
      val halfH = rawH / 2
      val halfW = rawW / 2
      while ((halfH / inSampleSize) >= reqSize && (halfW / inSampleSize) >= reqSize) {
        inSampleSize *= 2
      }
    }
    return inSampleSize.coerceAtLeast(1)
  }

  private fun readExifOrientationDegreesFromBytes(bytes: ByteArray): Int {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return 0
    return try {
      ByteArrayInputStream(bytes).use { stream ->
        val exif = ExifInterface(stream)
        when (exif.getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
          ExifInterface.ORIENTATION_ROTATE_90 -> 90
          ExifInterface.ORIENTATION_ROTATE_180 -> 180
          ExifInterface.ORIENTATION_ROTATE_270 -> 270
          else -> 0
        }
      }
    } catch (_: Throwable) {
      0
    }
  }

  private fun readUriBytesOnce(uri: Uri, pfd: ParcelFileDescriptor?): ByteArray? {
    val resolver = reactApplicationContext.contentResolver
    if (pfd != null) {
      try {
        FileInputStream(pfd.fileDescriptor).use { fis ->
          val data = fis.readBytes()
          if (data.isNotEmpty()) return data
        }
      } catch (_: Throwable) {}
    }
    try {
      resolver.openInputStream(uri)?.use { stream ->
        val data = stream.readBytes()
        if (data.isNotEmpty()) return data
      }
    } catch (_: Throwable) {}
    try {
      resolver.openAssetFileDescriptor(uri, "r")?.use { afd ->
        afd.createInputStream().use { stream ->
          val data = stream.readBytes()
          if (data.isNotEmpty()) return data
        }
      }
    } catch (_: Throwable) {}
    return null
  }

  private fun decodeBitmapRobust(uri: Uri, pfd: ParcelFileDescriptor?): Bitmap {
    val resolver = reactApplicationContext.contentResolver
    val bytes = readUriBytesOnce(uri, pfd)

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      val decoderSrc = try {
        if (bytes != null && bytes.isNotEmpty()) {
          ImageDecoder.createSource(ByteBuffer.wrap(bytes))
        } else {
          ImageDecoder.createSource(resolver, uri)
        }
      } catch (_: Throwable) {
        null
      }
      if (decoderSrc != null) {
        try {
          return ImageDecoder.decodeBitmap(decoderSrc) { decoder, info, _ ->
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            val w = info.size.width.coerceAtLeast(1)
            val h = info.size.height.coerceAtLeast(1)
            val maxDim = maxOf(w, h)
            if (maxDim > 512) {
              val ratio = 512.0 / maxDim.toDouble()
              decoder.setTargetSize(
                (w * ratio).roundToInt().coerceAtLeast(1),
                (h * ratio).roundToInt().coerceAtLeast(1)
              )
            }
          }
        } catch (_: Throwable) {}
      }
    }

    if (bytes != null && bytes.isNotEmpty()) {
      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
      val opts = BitmapFactory.Options().apply {
        inSampleSize = calculateInSampleSize(bounds.outWidth.coerceAtLeast(1), bounds.outHeight.coerceAtLeast(1), 384)
        inPreferredConfig = Bitmap.Config.ARGB_8888
      }
      var decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
        ?: throw IllegalStateException("Unsupported image format")
      val rotation = readExifOrientationDegreesFromBytes(bytes)
      if (rotation != 0) {
        val matrix = Matrix().apply { postRotate(rotation.toFloat()) }
        val rotated = Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
        if (rotated != decoded) decoded.recycle()
        decoded = rotated
      }
      return decoded
    }

    throw IllegalStateException("Unable to read image data from gallery")
  }

  private fun encodeAvatarFromUri(uri: Uri, pfd: ParcelFileDescriptor?): String {
    val decoded = decodeBitmapRobust(uri, pfd)
    val safeBitmap = if (decoded.config == Bitmap.Config.HARDWARE) {
      decoded.copy(Bitmap.Config.ARGB_8888, false).also {
        if (it !== decoded) decoded.recycle()
      }
    } else {
      decoded
    }

    val side = minOf(safeBitmap.width, safeBitmap.height).coerceAtLeast(1)
    val startX = ((safeBitmap.width - side) / 2).coerceAtLeast(0)
    val startY = ((safeBitmap.height - side) / 2).coerceAtLeast(0)

    val targetSize = 192
    val outBitmap = Bitmap.createBitmap(targetSize, targetSize, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(outBitmap)
    canvas.drawColor(Color.WHITE)
    val srcRect = Rect(startX, startY, startX + side, startY + side)
    val dstRect = Rect(0, 0, targetSize, targetSize)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    canvas.drawBitmap(safeBitmap, srcRect, dstRect, paint)
    safeBitmap.recycle()

    val baos = ByteArrayOutputStream()
    outBitmap.compress(Bitmap.CompressFormat.JPEG, 86, baos)
    outBitmap.recycle()

    val b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP)
    return "data:image/jpeg;base64,$b64"
  }

  private data class ScrapeSession(
    val sessionId: String,
    val referer: String,
    val webView: WebView,
    val capturedStreams: MutableSet<String> = linkedSetOf(),
    val capturedSubtitles: MutableList<SubtitleTrack> = mutableListOf(),
    val subtitleUrlsSeen: MutableSet<String> = hashSetOf(),
    var pendingEmitRunnable: Runnable? = null,
    val emitted: AtomicBoolean = AtomicBoolean(false),
    val destroyed: AtomicBoolean = AtomicBoolean(false),
  )

  private data class SubtitleTrack(
    val file: String,
    val label: String,
    val isDefault: Boolean,
  )

  private val activeSessions = ConcurrentHashMap<String, ScrapeSession>()
  private val cancelledDownloads = ConcurrentHashMap<String, Boolean>()
  private val activeDownloadProgress = ConcurrentHashMap<String, Pair<String, Int>>()
  private val activeDownloadStage = ConcurrentHashMap<String, String>()
  private val activeDownloadSegDirs = ConcurrentHashMap<String, File>()
  private val lastDownloadNotifAtMs = AtomicLong(0L)
  private var lastVisibilityState = false

  private fun syncDownloadForegroundNotification(force: Boolean = false) {
    val entries = activeDownloadProgress.entries.toList()
    if (entries.isEmpty()) {
      lastDownloadNotifAtMs.set(0L)
      AniPlayDownloadService.stop(reactApplicationContext)
      return
    }
    val topEntry = entries.first()
    val topTitle = topEntry.value.first
    val avgPct = (entries.sumOf { it.value.second } / entries.size.coerceAtLeast(1)).coerceIn(0, 99)
    val now = SystemClock.elapsedRealtime()
    val lastAt = lastDownloadNotifAtMs.get()
    if (!force && avgPct < 90 && (now - lastAt) < 350L) {
      return
    }
    lastDownloadNotifAtMs.set(now)
    val stageText = if (entries.size == 1) activeDownloadStage[topEntry.key] else null
    AniPlayDownloadService.update(reactApplicationContext, topTitle, entries.size, avgPct, stageText)
  }

  companion object {
    private const val AVATAR_PICK_REQUEST_CODE = 49102
    private const val UA_MOBILE =
      "Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36"

    private val AD_DOMAINS = listOf(
      "doubleclick.net", "googlesyndication.com", "google-analytics.com",
      "adservice.", "popads.", "popcash.", "propellerads.", "acscdn.com",
      "onclickalgo.", "trafficjunky.", "exoclick.", "histats.com",
      "mc.yandex.ru", "yandex.ru/metrika", "cloudflareinsights.com",
      "whos.amung.us", "mgid.com", "outbrain.com", "taboola.com",
      "realsrv.com", "tsyndicate.com", "adskeeper.com", "juicyads.com",
      "bet365.", "1xbet.", "stake.com", "disable-devtool"
    )

    private val NON_STREAM_EXTENSIONS = listOf(
      ".ts", ".m4s", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg",
      ".css", ".woff", ".woff2", ".ttf", ".ico", ".json", ".txt", ".xml"
    )

    private val BOOSTER_JS = """
      (function() {
        try {
          if (window.__aniPlayBoosted) return;
          window.__aniPlayBoosted = true;

          window.open = function() { return null; };

          function reportStream(url) {
            if (typeof url === 'string' && (url.indexOf('.m3u8') !== -1 || url.indexOf('.mp4') !== -1)) {
              if (url.indexOf('.ts') === -1 && window.AniPlayBridge && window.AniPlayBridge.onStreamFound) {
                window.AniPlayBridge.onStreamFound(url);
              }
            }
          }

          function reportSub(file, label, isDef) {
            if (typeof file === 'string' && (file.indexOf('.vtt') !== -1 || file.indexOf('.srt') !== -1)) {
              if (window.AniPlayBridge && window.AniPlayBridge.onSubtitleFound) {
                window.AniPlayBridge.onSubtitleFound(file, label || 'English', !!isDef);
              }
            }
          }

          var origFetch = window.fetch;
          if (origFetch) {
            window.fetch = function(input) {
              try {
                var u = typeof input === 'string' ? input : (input && input.url);
                reportStream(u);
                if (typeof u === 'string' && (u.indexOf('.vtt') !== -1 || u.indexOf('.srt') !== -1)) {
                  reportSub(u, 'English', false);
                }
              } catch(e) {}
              return origFetch.apply(this, arguments);
            };
          }

          var origXhrOpen = XMLHttpRequest.prototype.open;
          XMLHttpRequest.prototype.open = function(method, url) {
            try {
              reportStream(url);
              if (typeof url === 'string' && (url.indexOf('.vtt') !== -1 || url.indexOf('.srt') !== -1)) {
                reportSub(url, 'English', false);
              }
            } catch(e) {}
            return origXhrOpen.apply(this, arguments);
          };

          try {
            var srcDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
            if (srcDesc && srcDesc.set) {
              Object.defineProperty(HTMLMediaElement.prototype, 'src', {
                configurable: true,
                get: function() { return srcDesc.get.call(this); },
                set: function(val) {
                  reportStream(val);
                  return srcDesc.set.call(this, val);
                }
              });
            }
          } catch(e) {}

          function scanDom() {
            try {
              document.querySelectorAll('video, source').forEach(function(el) {
                if (el.src) reportStream(el.src);
              });
              document.querySelectorAll('track').forEach(function(tr) {
                if (tr.src) reportSub(tr.src, tr.label || tr.srclang || 'English', !!tr.default);
              });
              if (window.jwplayer && typeof window.jwplayer === 'function') {
                try {
                  var jw = window.jwplayer();
                  if (jw && jw.getPlaylistItem) {
                    var item = jw.getPlaylistItem();
                    if (item) {
                      if (item.file) reportStream(item.file);
                      if (Array.isArray(item.sources)) item.sources.forEach(function(s){ if (s.file) reportStream(s.file); });
                      if (Array.isArray(item.tracks)) item.tracks.forEach(function(t){
                        if (t.file && (t.kind === 'captions' || t.kind === 'subtitles')) {
                          reportSub(t.file, t.label || 'English', !!t.default);
                        }
                      });
                    }
                  }
                } catch(e) {}
              }
              var btns = document.querySelectorAll('.jw-icon-playback, .plyr__control--overlaid, .vjs-big-play-button, button[aria-label*="Play" i], .play-btn, #play-btn, #btn-play');
              btns.forEach(function(b) {
                try { if (b && b.click) b.click(); } catch(e) {}
              });
            } catch(e) {}
          }

          scanDom();
          var count = 0;
          var iv = setInterval(function() {
            count++;
            scanDom();
            if (count > 12) clearInterval(iv);
          }, 550);
        } catch(e) {}
      })();
    """.trimIndent()
  }

  private fun sendEvent(eventName: String, params: WritableMap) {
    try {
      reactApplicationContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit(eventName, params)
    } catch (_: Throwable) {}
  }

  @ReactMethod
  fun addListener(eventName: String) {
    // Required by RN NativeEventEmitter contract if used
  }

  @ReactMethod
  fun removeListeners(count: Int) {
    // Required by RN NativeEventEmitter contract if used
  }

  // ── WebView Embed Scraper ───────────────────────────────────────────────────

  private fun isAdUrl(url: String): Boolean {
    val low = url.lowercase()
    return AD_DOMAINS.any { low.contains(it) }
  }

  private fun isCandidateStreamUrl(url: String): Boolean {
    val low = url.lowercase()
    if (!low.startsWith("http")) return false
    if (isAdUrl(low)) return false
    if (low.contains(".vtt") || low.contains(".srt")) return false
    val pathNoQuery = low.substringBefore("?").substringBefore("#")
    if (NON_STREAM_EXTENSIONS.any { pathNoQuery.endsWith(it) }) return false
    return low.contains(".m3u8") ||
      low.contains(".mp4") ||
      pathNoQuery.endsWith(".m3u") ||
      low.contains("/master.txt")
  }

  private fun isSubtitleUrl(url: String): Boolean {
    val low = url.lowercase()
    if (!low.startsWith("http")) return false
    if (isAdUrl(low)) return false
    val pathNoQuery = low.substringBefore("?")
    return pathNoQuery.endsWith(".vtt") || pathNoQuery.endsWith(".srt") ||
      low.contains("/subtitles/") && (low.contains(".vtt") || low.contains(".srt"))
  }

  private fun guessSubLabel(url: String, fallback: String): String {
    val low = url.lowercase()
    return when {
      low.contains("eng") || low.contains("english") -> "English"
      low.contains("spa") || low.contains("spanish") -> "Spanish"
      low.contains("por") || low.contains("portuguese") -> "Portuguese"
      low.contains("fre") || low.contains("fra") -> "French"
      low.contains("ara") || low.contains("arabic") -> "Arabic"
      low.contains("ind") -> "Indonesian"
      else -> fallback
    }
  }

  private fun scheduleEmitStream(session: ScrapeSession, streamUrl: String) {
    if (session.destroyed.get()) return
    mainHandler.post {
      if (session.destroyed.get()) return@post
      val isMaster = streamUrl.contains("master", ignoreCase = true) ||
        streamUrl.contains("index", ignoreCase = true)
      val alreadyHadMaster = session.capturedStreams.any {
        it.contains("master", ignoreCase = true) || it.contains("index", ignoreCase = true)
      }
      if (alreadyHadMaster && !isMaster && session.emitted.get()) return@post
      session.capturedStreams.add(streamUrl)

      session.pendingEmitRunnable?.let { mainHandler.removeCallbacks(it) }
      val emitTask = Runnable {
        if (session.destroyed.get()) return@Runnable
        val chosen = session.capturedStreams.firstOrNull {
          it.contains("master", ignoreCase = true)
        } ?: session.capturedStreams.lastOrNull() ?: return@Runnable

        session.emitted.set(true)
        val subsArr: WritableArray = Arguments.createArray()
        for ((idx, sub) in session.capturedSubtitles.withIndex()) {
          val m = Arguments.createMap()
          m.putString("file", sub.file)
          m.putString("label", sub.label)
          m.putBoolean("default", sub.isDefault || idx == 0)
          subsArr.pushMap(m)
        }
        val payload = Arguments.createMap()
        payload.putString("url", chosen)
        payload.putString("sessionId", session.sessionId)
        payload.putString("referer", session.referer)
        payload.putArray("subtitles", subsArr)
        sendEvent("streamCaptured", payload)
      }
      session.pendingEmitRunnable = emitTask
      mainHandler.postDelayed(emitTask, if (session.emitted.get()) 0L else 280L)
    }
  }

  private fun destroySessionInternal(sessionId: String) {
    val session = activeSessions.remove(sessionId) ?: return
    session.destroyed.set(true)
    session.pendingEmitRunnable?.let { mainHandler.removeCallbacks(it) }
    try {
      val wv = session.webView
      wv.stopLoading()
      wv.loadUrl("about:blank")
      (wv.parent as? ViewGroup)?.removeView(wv)
      wv.removeAllViews()
      wv.destroy()
    } catch (_: Throwable) {}
  }

  private fun attachScraperWebView(webView: WebView, activity: Activity, visible: Boolean) {
    val root = activity.findViewById<FrameLayout>(android.R.id.content) ?: return
    val lp = if (visible) {
      FrameLayout.LayoutParams(
        FrameLayout.LayoutParams.MATCH_PARENT,
        FrameLayout.LayoutParams.MATCH_PARENT,
        Gravity.CENTER
      )
    } else {
      FrameLayout.LayoutParams(1, 1)
    }
    webView.layoutParams = lp
    webView.alpha = if (visible) 1f else 0f
    webView.translationX = if (visible) 0f else -9999f
    if (webView.parent == null) {
      root.addView(webView)
    }
  }

  private fun configureScraperWebView(webView: WebView) {
    webView.settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = true
      databaseEnabled = true
      mediaPlaybackRequiresUserGesture = false
      mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
      userAgentString = UA_MOBILE
      useWideViewPort = true
      loadWithOverviewMode = true
      cacheMode = WebSettings.LOAD_DEFAULT
    }
    val cm = CookieManager.getInstance()
    cm.setAcceptCookie(true)
    cm.setAcceptThirdPartyCookies(webView, true)
  }

  @ReactMethod
  fun startScrape(url: String, referer: String, sessionId: String, promise: Promise) {
    val sid = if (sessionId.isBlank()) "default" else sessionId
    mainHandler.post {
      try {
        destroySessionInternal(sid)
        val activity = reactApplicationContext.currentActivity
        if (activity == null) {
          promise.reject("NO_ACTIVITY", "No active Activity for WebView scraper")
          return@post
        }

        val webView = WebView(activity)
        configureScraperWebView(webView)
        val session = ScrapeSession(sid, referer, webView)
        activeSessions[sid] = session

        webView.addJavascriptInterface(object {
          @JavascriptInterface
          fun onStreamFound(streamUrl: String?) {
            if (!streamUrl.isNullOrBlank() && isCandidateStreamUrl(streamUrl)) {
              scheduleEmitStream(session, streamUrl)
            }
          }

          @JavascriptInterface
          fun onSubtitleFound(subUrl: String?, label: String?, isDef: Boolean) {
            if (!subUrl.isNullOrBlank() && isSubtitleUrl(subUrl)) {
              mainHandler.post {
                if (session.subtitleUrlsSeen.add(subUrl)) {
                  session.capturedSubtitles.add(
                    SubtitleTrack(subUrl, label ?: guessSubLabel(subUrl, "English"), isDef)
                  )
                }
              }
            }
          }
        }, "AniPlayBridge")

        webView.webChromeClient = object : WebChromeClient() {}
        webView.webViewClient = object : WebViewClient() {
          override fun shouldInterceptRequest(
            view: WebView?,
            request: WebResourceRequest?
          ): WebResourceResponse? {
            val reqUrl = request?.url?.toString() ?: return null
            if (isAdUrl(reqUrl)) {
              return WebResourceResponse("text/plain", "utf-8", ByteArrayInputStream(ByteArray(0)))
            }
            if (isSubtitleUrl(reqUrl)) {
              mainHandler.post {
                if (session.subtitleUrlsSeen.add(reqUrl)) {
                  session.capturedSubtitles.add(
                    SubtitleTrack(
                      reqUrl,
                      guessSubLabel(reqUrl, "Track ${session.capturedSubtitles.size + 1}"),
                      session.capturedSubtitles.isEmpty()
                    )
                  )
                }
              }
            } else if (isCandidateStreamUrl(reqUrl)) {
              scheduleEmitStream(session, reqUrl)
            }
            return super.shouldInterceptRequest(view, request)
          }

          override fun onPageFinished(view: WebView?, pageUrl: String?) {
            super.onPageFinished(view, pageUrl)
            if (!session.destroyed.get()) {
              view?.evaluateJavascript(BOOSTER_JS, null)
            }
          }
        }

        attachScraperWebView(webView, activity, lastVisibilityState)
        val headers = hashMapOf<String, String>()
        if (referer.isNotBlank()) headers["Referer"] = referer
        webView.loadUrl(url, headers)
        promise.resolve(null)
      } catch (t: Throwable) {
        promise.reject("SCRAPE_ERROR", t.message ?: "Failed to start scrape", t)
      }
    }
  }

  @ReactMethod
  fun stopScrape(sessionId: String, promise: Promise) {
    val sid = if (sessionId.isBlank()) "default" else sessionId
    mainHandler.post {
      destroySessionInternal(sid)
      promise.resolve(null)
    }
  }

  @ReactMethod
  fun setWebViewVisibility(visible: Boolean, promise: Promise) {
    lastVisibilityState = visible
    mainHandler.post {
      val activity = reactApplicationContext.currentActivity
      if (activity != null) {
        for (session in activeSessions.values) {
          if (!session.destroyed.get()) {
            attachScraperWebView(session.webView, activity, visible)
          }
        }
      }
      promise.resolve(null)
    }
  }

  @ReactMethod
  fun getCookiesForUrl(url: String, promise: Promise) {
    try {
      val cookies = CookieManager.getInstance().getCookie(url) ?: ""
      val map = Arguments.createMap()
      map.putString("cookies", cookies)
      promise.resolve(map)
    } catch (t: Throwable) {
      val map = Arguments.createMap()
      map.putString("cookies", "")
      promise.resolve(map)
    }
  }

  @ReactMethod
  fun fetchViaWebView(url: String, referer: String, domainUrl: String, promise: Promise) {
    mainHandler.post {
      val activity = reactApplicationContext.currentActivity
      if (activity == null) {
        val res = Arguments.createMap()
        res.putString("body", JSONObject(mapOf("error" to "NO_ACTIVITY")).toString())
        promise.resolve(res)
        return@post
      }

      val resolved = AtomicBoolean(false)
      val wv = WebView(activity)
      configureScraperWebView(wv)
      attachScraperWebView(wv, activity, false)

      fun finish(jsonPayload: JSONObject) {
        if (!resolved.compareAndSet(false, true)) return
        mainHandler.post {
          try {
            wv.stopLoading()
            wv.loadUrl("about:blank")
            (wv.parent as? ViewGroup)?.removeView(wv)
            wv.destroy()
          } catch (_: Throwable) {}
          val res = Arguments.createMap()
          res.putString("body", jsonPayload.toString())
          promise.resolve(res)
        }
      }

      val timeoutRunnable = Runnable {
        finish(JSONObject(mapOf("error" to "WebView fetch timeout")))
      }
      mainHandler.postDelayed(timeoutRunnable, 12000L)

      val targetOriginUrl = if (domainUrl.isNotBlank()) domainUrl else referer.ifBlank { url }
      var didTriggerFetch = false

      wv.addJavascriptInterface(object {
        @JavascriptInterface
        fun onFetchResult(status: Int, bodyText: String?) {
          mainHandler.removeCallbacks(timeoutRunnable)
          val payload = JSONObject()
          payload.put("status", status)
          payload.put("body", bodyText ?: "")
          finish(payload)
        }

        @JavascriptInterface
        fun onFetchError(err: String?) {
          mainHandler.removeCallbacks(timeoutRunnable)
          finish(JSONObject(mapOf("error" to (err ?: "fetch failed"))))
        }
      }, "AniPlayFetchBridge")

      wv.webViewClient = object : WebViewClient() {
        override fun onPageFinished(view: WebView?, loadedUrl: String?) {
          super.onPageFinished(view, loadedUrl)
          if (didTriggerFetch || resolved.get()) return
          didTriggerFetch = true
          val safeUrlJson = JSONObject.quote(url)
          val safeRefJson = JSONObject.quote(referer)
          val js = """
            (function() {
              try {
                fetch($safeUrlJson, {
                  method: 'GET',
                  credentials: 'include',
                  headers: {
                    'X-Requested-With': 'XMLHttpRequest',
                    'Referer': $safeRefJson
                  }
                }).then(function(r) {
                  return r.text().then(function(t) {
                    window.AniPlayFetchBridge.onFetchResult(r.status, t);
                  });
                }).catch(function(e) {
                  window.AniPlayFetchBridge.onFetchError(String(e));
                });
              } catch (e) {
                window.AniPlayFetchBridge.onFetchError(String(e));
              }
            })();
          """.trimIndent()
          view?.evaluateJavascript(js, null)
        }
      }

      val headers = hashMapOf<String, String>()
      if (referer.isNotBlank()) headers["Referer"] = referer
      wv.loadUrl(targetOriginUrl, headers)
    }
  }

  @ReactMethod
  fun extractEmbedIds(url: String, referer: String, domainUrl: String, promise: Promise) {
    ioExecutor.execute {
      try {
        val html = httpFetchBytes(url, referer, 9000).toString(Charsets.UTF_8)
        val regex = Regex("""data-(?:id|link-id)=["'](\d+)["']""")
        val arr = JSONArray()
        for (m in regex.findAll(html)) {
          arr.put(m.groupValues[1])
        }
        val payload = JSONObject().put("ok", arr.length() > 0).put("ids", arr)
        val map = Arguments.createMap().apply { putString("body", payload.toString()) }
        promise.resolve(map)
      } catch (t: Throwable) {
        val map = Arguments.createMap().apply {
          putString("body", JSONObject().put("ok", false).put("error", t.message ?: "").toString())
        }
        promise.resolve(map)
      }
    }
  }

  @ReactMethod
  fun extractWatchLink(url: String, episode: Int, referer: String, promise: Promise) {
    ioExecutor.execute {
      try {
        val html = httpFetchBytes(url, referer, 9000).toString(Charsets.UTF_8)
        val regex = Regex("""href=["']([^"']*?/watch/[^"']+)["']""")
        val first = regex.find(html)?.groupValues?.getOrNull(1) ?: ""
        val payload = JSONObject().put("ok", first.isNotBlank()).put("watchUrl", first)
        val map = Arguments.createMap().apply { putString("body", payload.toString()) }
        promise.resolve(map)
      } catch (t: Throwable) {
        val map = Arguments.createMap().apply {
          putString("body", JSONObject().put("ok", false).put("error", t.message ?: "").toString())
        }
        promise.resolve(map)
      }
    }
  }

  private fun buildOkHttpRequest(targetUrl: String, referer: String): Request {
    val builder = Request.Builder()
      .url(targetUrl)
      .header("User-Agent", UA_MOBILE)
    if (referer.isNotBlank()) builder.header("Referer", referer)
    try {
      val ck = CookieManager.getInstance().getCookie(targetUrl)
      if (!ck.isNullOrBlank()) builder.header("Cookie", ck)
    } catch (_: Throwable) {}
    return builder.build()
  }

  private fun executePooledWithRedirects(
    targetUrl: String,
    referer: String,
    connectTimeoutMs: Long,
    readTimeoutMs: Long,
    maxRedirects: Int = 5
  ): okhttp3.Response {
    var currentUrl = targetUrl
    var hops = 0
    val client = scraperHttpClient.newBuilder()
      .connectTimeout(connectTimeoutMs, TimeUnit.MILLISECONDS)
      .readTimeout(readTimeoutMs, TimeUnit.MILLISECONDS)
      .build()
    while (true) {
      val response = client.newCall(buildOkHttpRequest(currentUrl, referer)).execute()
      val code = response.code
      if (code in listOf(301, 302, 303, 307, 308) && hops < maxRedirects) {
        val loc = response.header("Location")
        response.close()
        if (loc.isNullOrBlank()) {
          throw RuntimeException("Empty redirect location for $currentUrl")
        }
        currentUrl = URL(URL(currentUrl), loc).toString()
        hops++
      } else {
        return response
      }
    }
  }

  private fun httpFetchBytes(
    targetUrl: String,
    referer: String,
    timeoutMs: Int,
    redirectsLeft: Int = 5
  ): ByteArray {
    val tMs = timeoutMs.coerceAtLeast(1000).toLong()
    executePooledWithRedirects(targetUrl, referer, tMs, tMs, redirectsLeft).use { response ->
      return response.body?.bytes() ?: ByteArray(0)
    }
  }

  @ReactMethod
  fun fetchHtml(url: String, referer: String, timeoutMs: Int, promise: Promise) {
    ioExecutor.execute {
      try {
        val t = if (timeoutMs > 0) timeoutMs else 10000
        val bytes = httpFetchBytes(url, referer, t)
        val map = Arguments.createMap()
        map.putString("html", bytes.toString(Charsets.UTF_8))
        promise.resolve(map)
      } catch (t: Throwable) {
        val map = Arguments.createMap()
        map.putString("html", "")
        promise.resolve(map)
      }
    }
  }

  @ReactMethod
  fun fetchSegmentBinary(url: String, referer: String, promise: Promise) {
    ioExecutor.execute {
      try {
        val bytes = httpFetchBytes(url, referer, 12000)
        val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
        val map = Arguments.createMap()
        map.putString("data", b64)
        promise.resolve(map)
      } catch (t: Throwable) {
        promise.reject("SEGMENT_FETCH_ERROR", t.message ?: "Failed to fetch binary", t)
      }
    }
  }

  // ── Network State, Orientation, Immersive Mode, Brightness, Volume, Haptics ─

  @ReactMethod
  fun getNetworkState(promise: Promise) {
    val (connected, transport) = resolveNetworkSnapshot()
    val payload = Arguments.createMap().apply {
      putBoolean("isConnected", connected)
      putString("transport", transport)
    }
    promise.resolve(payload)
  }

  @ReactMethod
  fun setOrientation(orientation: String, promise: Promise) {
    mainHandler.post {
      val activity = reactApplicationContext.currentActivity
      if (activity != null) {
        activity.requestedOrientation = when (orientation.lowercase()) {
          "landscape" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
          "portrait" -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
          else -> ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        }
      }
      promise.resolve(null)
    }
  }

  @ReactMethod
  fun setImmersiveMode(enabled: Boolean, promise: Promise) {
    mainHandler.post {
      val activity = reactApplicationContext.currentActivity
      if (activity != null) {
        applyImmersiveWindowState(activity, enabled)
      }
      promise.resolve(null)
    }
  }

  /**
   * Atomically updates display cutout mode, system bars, and screen orientation in a single UI pass
   * so fullscreen <-> portrait switches never show system bars sideways or double-relayout.
   */
  @ReactMethod
  fun setPlayerWindowMode(fullscreen: Boolean, promise: Promise) {
    mainHandler.post {
      val activity = reactApplicationContext.currentActivity
      if (activity != null) {
        activity.requestedOrientation = if (fullscreen) {
          ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        } else {
          ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        }
        applyImmersiveWindowState(activity, fullscreen)
      }
      promise.resolve(null)
    }
  }

  @Volatile
  private var lastImmersiveEnabled: Boolean? = null

  private fun applyImmersiveWindowState(activity: Activity, enabled: Boolean) {
    val window = activity.window
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      val attrs = window.attributes
      val desiredCutout = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
      } else {
        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
      }
      if (attrs.layoutInDisplayCutoutMode != desiredCutout) {
        attrs.layoutInDisplayCutoutMode = desiredCutout
        window.attributes = attrs
      }
    }
    if (lastImmersiveEnabled == enabled) return
    lastImmersiveEnabled = enabled
    WindowCompat.setDecorFitsSystemWindows(window, false)
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    if (enabled) {
      controller.systemBarsBehavior =
        WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      controller.hide(WindowInsetsCompat.Type.systemBars())
    } else {
      controller.show(WindowInsetsCompat.Type.systemBars())
    }
  }

  @ReactMethod
  fun getBrightness(promise: Promise) {
    mainHandler.post {
      try {
        val activity = reactApplicationContext.currentActivity
        val current = activity?.window?.attributes?.screenBrightness ?: -1f
        if (current >= 0f) {
          promise.resolve(current.toDouble())
        } else {
          val sys = Settings.System.getInt(
            reactApplicationContext.contentResolver,
            Settings.System.SCREEN_BRIGHTNESS,
            128
          )
          promise.resolve((sys / 255.0).coerceIn(0.05, 1.0))
        }
      } catch (_: Throwable) {
        promise.resolve(0.6)
      }
    }
  }

  @ReactMethod
  fun setBrightness(value: Double, promise: Promise) {
    mainHandler.post {
      try {
        val activity = reactApplicationContext.currentActivity
        if (activity != null) {
          val lp = activity.window.attributes
          lp.screenBrightness = if (value < 0) -1f else value.toFloat().coerceIn(0.01f, 1.0f)
          activity.window.attributes = lp
        }
      } catch (_: Throwable) {}
      promise.resolve(null)
    }
  }

  /** Fire-and-forget frame-coalesced brightness update (zero Promise allocation). */
  @ReactMethod
  fun setBrightnessFast(value: Double) {
    pendingBrightness = if (value < 0) -1f else value.toFloat().coerceIn(0.01f, 1.0f)
    if (!brightnessPosted) {
      brightnessPosted = true
      mainHandler.post(brightnessApplyRunnable)
    }
  }

  @ReactMethod
  fun getVolume(promise: Promise) {
    try {
      val am = audioManager
      if (am != null) {
        val max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
        val cur = am.getStreamVolume(AudioManager.STREAM_MUSIC)
        lastVolumeTarget = cur
        promise.resolve(cur.toDouble() / max.toDouble())
      } else {
        promise.resolve(0.75)
      }
    } catch (_: Throwable) {
      promise.resolve(0.75)
    }
  }

  @ReactMethod
  fun setVolume(value: Double, promise: Promise) {
    try {
      val am = audioManager
      if (am != null) {
        val max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
        val target = (value.coerceIn(0.0, 1.0) * max).roundToInt()
        lastVolumeTarget = target
        am.setStreamVolume(AudioManager.STREAM_MUSIC, target, 0)
      }
    } catch (_: Throwable) {}
    promise.resolve(null)
  }

  /** Fire-and-forget deduplicated volume update (skips unchanged integer steps). */
  @ReactMethod
  fun setVolumeFast(value: Double) {
    try {
      val am = audioManager ?: return
      val max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
      val target = (value.coerceIn(0.0, 1.0) * max).roundToInt()
      if (target != lastVolumeTarget) {
        lastVolumeTarget = target
        am.setStreamVolume(AudioManager.STREAM_MUSIC, target, 0)
      }
    } catch (_: Throwable) {}
  }

  private fun getActiveVibrator(): Vibrator? {
    if (vibratorInitialized) return cachedVibrator
    val resolved = try {
      val v = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        (reactApplicationContext.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
      } else {
        @Suppress("DEPRECATION")
        reactApplicationContext.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
      }
      if (v != null && v.hasVibrator()) v else null
    } catch (_: Throwable) {
      null
    }
    cachedVibrator = resolved
    vibratorInitialized = true
    return resolved
  }

  private fun isSystemHapticsEnabled(): Boolean {
    val now = SystemClock.uptimeMillis()
    if (cachedSystemHapticsCheckedAtMs > 0L && now - cachedSystemHapticsCheckedAtMs < 10_000L) {
      return cachedSystemHapticsEnabled
    }
    val enabled = try {
      Settings.System.getInt(
        reactApplicationContext.contentResolver,
        Settings.System.HAPTIC_FEEDBACK_ENABLED,
        1
      ) != 0
    } catch (_: Throwable) {
      true
    }
    cachedSystemHapticsEnabled = enabled
    cachedSystemHapticsCheckedAtMs = now
    return enabled
  }

  private fun supportsPrimitive(vibrator: Vibrator, prim: Int): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return false
    supportedPrimitivesCache[prim]?.let { return it }
    val supported = try {
      vibrator.areAllPrimitivesSupported(prim)
    } catch (_: Throwable) {
      false
    }
    supportedPrimitivesCache[prim] = supported
    return supported
  }

  private fun performHapticInternal(type: String) {
    try {
      if (!isSystemHapticsEnabled()) return
      val low = type.lowercase()
      val vibrator = getActiveVibrator()

      // Prefer hardware LRA composition primitives on Android 11+ (API 30+) when supported
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && vibrator != null) {
        val effect = when (low) {
          "selection", "tick" -> {
            val prim = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
              VibrationEffect.Composition.PRIMITIVE_LOW_TICK
            } else {
              VibrationEffect.Composition.PRIMITIVE_TICK
            }
            if (supportsPrimitive(vibrator, prim)) {
              VibrationEffect.startComposition().addPrimitive(prim, 0.48f).compose()
            } else null
          }
          "soft" -> {
            val prim = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
              VibrationEffect.Composition.PRIMITIVE_LOW_TICK
            } else {
              VibrationEffect.Composition.PRIMITIVE_TICK
            }
            if (supportsPrimitive(vibrator, prim)) {
              VibrationEffect.startComposition().addPrimitive(prim, 0.36f).compose()
            } else null
          }
          "light" -> {
            if (supportsPrimitive(vibrator, VibrationEffect.Composition.PRIMITIVE_TICK)) {
              VibrationEffect.startComposition().addPrimitive(VibrationEffect.Composition.PRIMITIVE_TICK, 0.56f).compose()
            } else null
          }
          "medium", "rigid" -> {
            if (supportsPrimitive(vibrator, VibrationEffect.Composition.PRIMITIVE_CLICK)) {
              val scale = if (low == "rigid") 0.92f else 0.72f
              VibrationEffect.startComposition().addPrimitive(VibrationEffect.Composition.PRIMITIVE_CLICK, scale).compose()
            } else null
          }
          "heavy" -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
              supportsPrimitive(vibrator, VibrationEffect.Composition.PRIMITIVE_THUD)
            ) {
              VibrationEffect.startComposition().addPrimitive(VibrationEffect.Composition.PRIMITIVE_THUD, 0.88f).compose()
            } else if (supportsPrimitive(vibrator, VibrationEffect.Composition.PRIMITIVE_CLICK)) {
              VibrationEffect.startComposition().addPrimitive(VibrationEffect.Composition.PRIMITIVE_CLICK, 1.0f).compose()
            } else null
          }
          "boundary" -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
              supportsPrimitive(vibrator, VibrationEffect.Composition.PRIMITIVE_LOW_TICK) &&
              supportsPrimitive(vibrator, VibrationEffect.Composition.PRIMITIVE_TICK)
            ) {
              VibrationEffect.startComposition()
                .addPrimitive(VibrationEffect.Composition.PRIMITIVE_LOW_TICK, 0.50f, 0)
                .addPrimitive(VibrationEffect.Composition.PRIMITIVE_TICK, 0.74f, 24)
                .compose()
            } else if (supportsPrimitive(vibrator, VibrationEffect.Composition.PRIMITIVE_TICK)) {
              VibrationEffect.startComposition()
                .addPrimitive(VibrationEffect.Composition.PRIMITIVE_TICK, 0.72f)
                .compose()
            } else null
          }
          "success" -> {
            val second = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
              VibrationEffect.Composition.PRIMITIVE_QUICK_RISE
            } else {
              VibrationEffect.Composition.PRIMITIVE_CLICK
            }
            if (supportsPrimitive(vibrator, VibrationEffect.Composition.PRIMITIVE_TICK) &&
              supportsPrimitive(vibrator, second)
            ) {
              VibrationEffect.startComposition()
                .addPrimitive(VibrationEffect.Composition.PRIMITIVE_TICK, 0.54f, 0)
                .addPrimitive(second, 0.85f, 46)
                .compose()
            } else null
          }
          "warning" -> {
            if (supportsPrimitive(vibrator, VibrationEffect.Composition.PRIMITIVE_CLICK)) {
              VibrationEffect.startComposition()
                .addPrimitive(VibrationEffect.Composition.PRIMITIVE_CLICK, 0.65f, 0)
                .addPrimitive(VibrationEffect.Composition.PRIMITIVE_CLICK, 0.80f, 52)
                .compose()
            } else null
          }
          "error" -> {
            if (supportsPrimitive(vibrator, VibrationEffect.Composition.PRIMITIVE_CLICK)) {
              VibrationEffect.startComposition()
                .addPrimitive(VibrationEffect.Composition.PRIMITIVE_CLICK, 0.88f, 0)
                .addPrimitive(VibrationEffect.Composition.PRIMITIVE_CLICK, 0.96f, 38)
                .compose()
            } else null
          }
          else -> null
        }
        if (effect != null) {
          vibrator.vibrate(effect)
          return
        }
      }

      val view = reactApplicationContext.currentActivity?.window?.decorView
      if (view != null) {
        val code = when (low) {
          "selection", "tick", "soft" ->
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
              HapticFeedbackConstants.SEGMENT_FREQUENT_TICK
            } else {
              HapticFeedbackConstants.CLOCK_TICK
            }
          "light" ->
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
              HapticFeedbackConstants.SEGMENT_TICK
            } else {
              HapticFeedbackConstants.CLOCK_TICK
            }
          "heavy" -> HapticFeedbackConstants.LONG_PRESS
          "rigid", "medium" -> HapticFeedbackConstants.CONTEXT_CLICK
          "success", "boundary" ->
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.VIRTUAL_KEY
          "error", "warning" ->
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS
          else -> HapticFeedbackConstants.VIRTUAL_KEY
        }
        if (view.performHapticFeedback(code)) return
      }

      if (vibrator != null) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          val effectId = when (low) {
            "selection", "tick", "soft", "light" -> VibrationEffect.EFFECT_TICK
            "heavy" -> VibrationEffect.EFFECT_HEAVY_CLICK
            "error", "warning", "boundary" -> VibrationEffect.EFFECT_DOUBLE_CLICK
            else -> VibrationEffect.EFFECT_CLICK
          }
          vibrator.vibrate(VibrationEffect.createPredefined(effectId))
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          val ms = when (low) {
            "light", "selection", "tick", "soft" -> 10L
            "heavy", "rigid" -> 26L
            else -> 16L
          }
          vibrator.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE))
        } else {
          @Suppress("DEPRECATION")
          vibrator.vibrate(14L)
        }
      }
    } catch (_: Throwable) {}
  }

  /** Zero-Promise haptic dispatch with lightweight coalescing only for rapid tick streams. */
  @ReactMethod
  fun triggerHapticFast(type: String) {
    val now = SystemClock.uptimeMillis()
    val low = type.lowercase()
    val isStreamTick = low == "tick" || low == "selection" || low == "soft"
    if (isStreamTick && now - lastHapticUptimeMs < 10L) return
    lastHapticUptimeMs = now
    if (Looper.myLooper() == Looper.getMainLooper()) {
      performHapticInternal(type)
    } else {
      mainHandler.post { performHapticInternal(type) }
    }
  }

  @ReactMethod
  fun hapticFeedback(type: String, promise: Promise) {
    mainHandler.post {
      performHapticInternal(type)
      promise.resolve(null)
    }
  }

  @ReactMethod
  fun share(title: String, text: String, url: String, dialogTitle: String, promise: Promise) {
    mainHandler.post {
      try {
        val combined = listOf(text, url).filter { it.isNotBlank() }.joinToString("\n")
        val sendIntent = Intent(Intent.ACTION_SEND).apply {
          this.type = "text/plain"
          if (title.isNotBlank()) putExtra(Intent.EXTRA_SUBJECT, title)
          putExtra(Intent.EXTRA_TEXT, combined)
        }
        val chooser = Intent.createChooser(sendIntent, dialogTitle.ifBlank { "Share via" })
        val activity = reactApplicationContext.currentActivity
        if (activity != null) {
          activity.startActivity(chooser)
        } else {
          chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          reactApplicationContext.startActivity(chooser)
        }
        promise.resolve(true)
      } catch (t: Throwable) {
        promise.reject("SHARE_ERROR", t.message ?: "Share failed", t)
      }
    }
  }

  // ── Native Offline Episode Downloader (Muxed MP4 + Gallery MediaStore) ───────

  private fun getAppDownloadsDir(): File {
    val base = reactApplicationContext.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
      ?: reactApplicationContext.filesDir
    val dir = File(base, "AniPlay")
    if (!dir.exists()) dir.mkdirs()
    return dir
  }

  private fun getAppSubsDir(): File {
    val dir = File(getAppDownloadsDir(), "subs")
    if (!dir.exists()) dir.mkdirs()
    val noMedia = File(dir, ".nomedia")
    if (!noMedia.exists()) {
      try { noMedia.createNewFile() } catch (_: Throwable) {}
    }
    return dir
  }

  private fun getPublicMoviesDir(): File? {
    return try {
      val base = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES) ?: return null
      val dir = File(base, "AniPlay")
      if (!dir.exists()) dir.mkdirs()
      dir
    } catch (_: Throwable) {
      null
    }
  }

  private fun getPublicDownloadsDir(): File? {
    return try {
      val base = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS) ?: return null
      val dir = File(base, "AniPlay")
      if (!dir.exists()) dir.mkdirs()
      dir
    } catch (_: Throwable) {
      null
    }
  }

  private fun emitDownloadProgress(
    taskId: String,
    progress: Int,
    status: String,
    filePath: String? = null,
    subtitlePath: String? = null,
    downloadedBytes: Long = 0L,
    totalBytes: Long = 0L,
    error: String? = null,
    subtitlePathsJson: String? = null,
    publicSubtitlePath: String? = null,
    statusText: String? = null,
    videoWidth: Int = 0,
    videoHeight: Int = 0
  ) {
    val m = Arguments.createMap()
    m.putString("taskId", taskId)
    m.putInt("progress", progress.coerceIn(0, 100))
    m.putString("status", status)
    m.putDouble("downloadedBytes", downloadedBytes.toDouble())
    m.putDouble("totalBytes", totalBytes.toDouble())
    if (filePath != null) m.putString("filePath", filePath)
    if (subtitlePath != null) m.putString("subtitlePath", subtitlePath)
    if (subtitlePathsJson != null) m.putString("subtitlePathsJson", subtitlePathsJson)
    if (publicSubtitlePath != null) m.putString("publicSubtitlePath", publicSubtitlePath)
    if (error != null) m.putString("error", error)
    if (statusText != null) m.putString("statusText", statusText)
    if (videoWidth > 0) m.putInt("videoWidth", videoWidth)
    if (videoHeight > 0) m.putInt("videoHeight", videoHeight)
    sendEvent("downloadProgress", m)
  }

  private fun parseAttr(line: String, attrName: String): String? {
    val m = Regex("""(?:^|[,:\s])$attrName="([^"]+)"""", RegexOption.IGNORE_CASE).find(line)
      ?: Regex("""(?:^|[,:\s])$attrName=([^,\s]+)""", RegexOption.IGNORE_CASE).find(line)
    return m?.groupValues?.getOrNull(1)
  }

  private fun resolveRelativeUrl(baseUrl: String, rel: String, inheritQuery: Boolean = false): String {
    val resolved = if (rel.startsWith("http://") || rel.startsWith("https://")) {
      rel
    } else {
      URI(baseUrl).resolve(rel).toString()
    }
    if (inheritQuery && !resolved.contains('?')) {
      val q = try { URI(baseUrl).rawQuery } catch (_: Throwable) { null }
      if (!q.isNullOrBlank()) return "$resolved?$q"
    }
    return resolved
  }

  private fun httpFetchBytesChecked(
    targetUrl: String,
    referer: String,
    timeoutMs: Int,
    rejectHtml: Boolean = false
  ): ByteArray {
    val tMs = timeoutMs.coerceAtLeast(1500).toLong()
    executePooledWithRedirects(targetUrl, referer, tMs, tMs, 5).use { response ->
      if (!response.isSuccessful) {
        throw RuntimeException("HTTP ${response.code} fetching media")
      }
      val bytes = response.body?.bytes() ?: ByteArray(0)
      if (bytes.isEmpty()) {
        throw RuntimeException("Empty response body")
      }
      if (rejectHtml) {
        val head = bytes.copyOfRange(0, minOf(bytes.size, 192))
          .toString(Charsets.UTF_8)
          .trimStart()
          .lowercase()
        if (head.startsWith("<!doctype") || head.startsWith("<html")) {
          throw RuntimeException("Unexpected HTML response instead of media")
        }
      }
      return bytes
    }
  }

  private fun isLikelySubtitlePayload(bytes: ByteArray): Boolean {
    if (bytes.isEmpty()) return false
    val head = bytes.copyOfRange(0, minOf(bytes.size, 768))
      .toString(Charsets.UTF_8)
      .removePrefix("\uFEFF")
      .trimStart()
    val low = head.lowercase()
    if (low.startsWith("<!doctype") || low.startsWith("<html") || (low.startsWith("{") && low.contains("\"error"))) {
      return false
    }
    if (low.contains("#xywh=")) {
      return false
    }
    return low.contains("-->") || low.contains("webvtt") || low.contains("[script info]") || low.contains("dialogue:")
  }

  private fun formatSrtTimestampFromVtt(rawTs: String): String {
    val clean = rawTs.trim().replace(',', '.')
    val parts = clean.split(':')
    var h = 0
    var m = 0
    var secFloat = 0.0
    if (parts.size == 3) {
      h = parts[0].toIntOrNull() ?: 0
      m = parts[1].toIntOrNull() ?: 0
      secFloat = parts[2].toDoubleOrNull() ?: 0.0
    } else if (parts.size == 2) {
      m = parts[0].toIntOrNull() ?: 0
      secFloat = parts[1].toDoubleOrNull() ?: 0.0
    } else {
      secFloat = clean.toDoubleOrNull() ?: 0.0
    }
    val totalMs = ((h * 3600L + m * 60L) * 1000L + Math.round(secFloat * 1000.0)).coerceAtLeast(0L)
    val ms = (totalMs % 1000L).toInt()
    val totalSec = totalMs / 1000L
    val s = (totalSec % 60L).toInt()
    val min = ((totalSec / 60L) % 60L).toInt()
    val hr = (totalSec / 3600L).toInt()
    return String.format(java.util.Locale.US, "%02d:%02d:%02d,%03d", hr, min, s, ms)
  }

  private fun convertSubtitleBytesToSrt(bytes: ByteArray): ByteArray {
    val raw = bytes.toString(Charsets.UTF_8).removePrefix("\uFEFF")
    val out = StringBuilder(raw.length)
    var cueNum = 1

    if (raw.trimStart().startsWith("[Script Info]", ignoreCase = true) ||
      (raw.contains("[Events]", ignoreCase = true) && raw.contains("Dialogue:", ignoreCase = true))
    ) {
      var formatFields: List<String>? = null
      var inEvents = false
      for (rawLine in raw.lines()) {
        val line = rawLine.trim()
        if (line.isEmpty()) continue
        if (line.startsWith("[")) {
          inEvents = line.equals("[Events]", ignoreCase = true)
          continue
        }
        if (!inEvents) continue
        if (line.startsWith("Format:", ignoreCase = true)) {
          formatFields = line.substringAfter(":").split(",").map { it.trim().lowercase() }
          continue
        }
        if (line.startsWith("Dialogue:", ignoreCase = true)) {
          val rest = line.substringAfter(":").trim()
          val fields = formatFields ?: listOf("layer", "start", "end", "style", "name", "marginl", "marginr", "marginv", "effect", "text")
          val startIdx = fields.indexOf("start")
          val endIdx = fields.indexOf("end")
          val textIdx = fields.indexOf("text")
          if (startIdx < 0 || endIdx < 0 || textIdx < 0) continue
          val cols = mutableListOf<String>()
          var cursor = 0
          for (i in 0 until textIdx) {
            val comma = rest.indexOf(',', cursor)
            if (comma < 0) break
            cols.add(rest.substring(cursor, comma).trim())
            cursor = comma + 1
          }
          cols.add(rest.substring(cursor))
          val st = formatSrtTimestampFromVtt(cols.getOrNull(startIdx) ?: "")
          val en = formatSrtTimestampFromVtt(cols.getOrNull(endIdx) ?: "")
          val txt = (cols.getOrNull(textIdx) ?: "")
            .replace(Regex("""\{\\[^}]*\}"""), "")
            .replace("\\N", "\n")
            .replace("\\n", "\n")
            .trim()
          if (txt.isNotEmpty()) {
            out.append(cueNum++).append('\n').append(st).append(" --> ").append(en).append('\n').append(txt).append("\n\n")
          }
        }
      }
      val s = out.toString()
      return if (s.isNotBlank()) s.toByteArray(Charsets.UTF_8) else bytes
    }

    val normalized = raw.replace("\r\n", "\n").replace("\r", "\n")
    val blocks = normalized.split(Regex("""\n\s*\n"""))
    for (block in blocks) {
      val lines = block.trim().lines()
      if (lines.isEmpty()) continue
      val firstLow = lines[0].trim().lowercase()
      if (firstLow.startsWith("webvtt") || firstLow.startsWith("note") || firstLow.startsWith("style") || firstLow.startsWith("region")) {
        continue
      }
      val arrowIdx = lines.indexOfFirst { it.contains("-->") }
      if (arrowIdx < 0) continue
      val parts = lines[arrowIdx].split("-->", limit = 2)
      if (parts.size < 2) continue
      val startTs = formatSrtTimestampFromVtt(parts[0].trim())
      val endToken = parts[1].trim().split(Regex("""\s+""")).firstOrNull() ?: continue
      val endTs = formatSrtTimestampFromVtt(endToken)
      val body = lines.subList(arrowIdx + 1, lines.size)
        .joinToString("\n")
        .replace(Regex("""<c[^>]*>|</c>|<\d{2}:\d{2}(?::\d{2})?\.\d{3}>"""), "")
        .trim()
      if (body.isNotEmpty()) {
        out.append(cueNum++).append('\n').append(startTs).append(" --> ").append(endTs).append('\n').append(body).append("\n\n")
      }
    }
    val res = out.toString()
    return if (res.isNotBlank()) res.toByteArray(Charsets.UTF_8) else bytes
  }

  private fun fetchSubtitleSafely(subUrl: String, primaryReferer: String, fallbackReferer: String): ByteArray? {
    val refs = listOf(primaryReferer, fallbackReferer, "").distinct()
    for (ref in refs) {
      try {
        val data = httpFetchBytesChecked(subUrl, ref, 12000, rejectHtml = true)
        if (isLikelySubtitlePayload(data)) {
          return data
        }
      } catch (_: Throwable) {}
    }
    return null
  }

  private data class HlsSeg(val url: String, val keyUrl: String?, val ivHex: String?, val seq: Int)
  private data class ParsedHlsPlaylist(val segments: List<HlsSeg>, val initMapUrl: String?, val totalDurationSec: Double = 0.0)

  private fun parseMediaPlaylist(playlistUrl: String, playlistText: String): ParsedHlsPlaylist {
    val segments = mutableListOf<HlsSeg>()
    var initMapUrl: String? = null
    var currentKeyUrl: String? = null
    var currentIvHex: String? = null
    var mediaSeq = 0
    var totalDurationSec = 0.0

    for (rawLine in playlistText.lines()) {
      val line = rawLine.trim()
      if (line.isEmpty()) continue
      when {
        line.startsWith("#EXTINF:", ignoreCase = true) -> {
          val durStr = line.substringAfter(":").substringBefore(",").trim()
          durStr.toDoubleOrNull()?.let { if (it > 0.0 && it < 3600.0) totalDurationSec += it }
        }
        line.startsWith("#EXT-X-MEDIA-SEQUENCE:", ignoreCase = true) -> {
          mediaSeq = line.substringAfter(":").trim().toIntOrNull() ?: 0
        }
        line.startsWith("#EXT-X-MAP:", ignoreCase = true) -> {
          val mapUri = parseAttr(line, "URI")
          if (!mapUri.isNullOrBlank()) {
            initMapUrl = resolveRelativeUrl(playlistUrl, mapUri, inheritQuery = true)
          }
        }
        line.startsWith("#EXT-X-KEY:", ignoreCase = true) -> {
          val method = parseAttr(line, "METHOD") ?: "NONE"
          if (method.equals("AES-128", ignoreCase = true)) {
            val keyUri = parseAttr(line, "URI")
            currentKeyUrl = if (!keyUri.isNullOrBlank()) {
              resolveRelativeUrl(playlistUrl, keyUri, inheritQuery = true)
            } else null
            currentIvHex = parseAttr(line, "IV")
          } else if (method.equals("NONE", ignoreCase = true)) {
            currentKeyUrl = null
            currentIvHex = null
          }
        }
        !line.startsWith("#") -> {
          segments.add(
            HlsSeg(
              resolveRelativeUrl(playlistUrl, line, inheritQuery = true),
              currentKeyUrl,
              currentIvHex,
              mediaSeq + segments.size
            )
          )
        }
      }
    }
    return ParsedHlsPlaylist(segments, initMapUrl, totalDurationSec)
  }

  private fun pickSeparateAudioPlaylistUrl(
    masterUrl: String,
    masterText: String,
    preferredAudioGroupId: String?,
    wantDub: Boolean
  ): String? {
    data class AudioCand(
      val uri: String,
      val groupId: String,
      val lang: String,
      val name: String,
      val isDefault: Boolean,
      val autoSelect: Boolean
    )

    val allCands = mutableListOf<AudioCand>()
    for (raw in masterText.lines()) {
      val line = raw.trim()
      if (!line.startsWith("#EXT-X-MEDIA:", ignoreCase = true)) continue
      val type = parseAttr(line, "TYPE") ?: continue
      if (!type.equals("AUDIO", ignoreCase = true)) continue
      val uri = parseAttr(line, "URI") ?: continue
      if (uri.isBlank()) continue
      allCands.add(
        AudioCand(
          uri = resolveRelativeUrl(masterUrl, uri, inheritQuery = true),
          groupId = parseAttr(line, "GROUP-ID") ?: "",
          lang = (parseAttr(line, "LANGUAGE") ?: "").lowercase(),
          name = (parseAttr(line, "NAME") ?: "").lowercase(),
          isDefault = (parseAttr(line, "DEFAULT") ?: "").equals("YES", ignoreCase = true),
          autoSelect = (parseAttr(line, "AUTOSELECT") ?: "").equals("YES", ignoreCase = true)
        )
      )
    }
    if (allCands.isEmpty()) return null

    val scoped = if (!preferredAudioGroupId.isNullOrBlank()) {
      allCands.filter { it.groupId.equals(preferredAudioGroupId, ignoreCase = true) }.ifEmpty { allCands }
    } else {
      allCands
    }

    fun scoreCand(c: AudioCand): Int {
      var s = 0
      val isEn = c.lang == "en" || c.lang == "eng" || c.lang.startsWith("en-") ||
        c.name.contains("english") || c.name.contains("dub")
      val isJa = c.lang == "ja" || c.lang == "jp" || c.lang == "jpn" || c.lang.startsWith("ja-") ||
        c.name.contains("japanese") || c.name.contains("orig") || c.name.contains("sub")
      if (wantDub) {
        if (isEn) s += 100
      } else {
        if (isJa) s += 100 else if (!isEn && c.lang.isNotBlank()) s += 40
      }
      if (c.isDefault) s += 10
      if (c.autoSelect) s += 5
      return s
    }

    return scoped.maxByOrNull { scoreCand(it) }?.uri
  }

  private fun stripSpoofedTsPrefix(data: ByteArray): ByteArray {
    if (data.size < 376) return data
    // Leave valid MPEG-TS (0x47), ADTS AAC (0xFF Fx), or fMP4 moof/sidx/ftyp untouched
    if (data[0] == 0x47.toByte()) return data
    if ((data[0].toInt() and 0xFF) == 0xFF && (data[1].toInt() and 0xF0) == 0xF0) return data
    if (data.size >= 8) {
      val box = String(data, 4, 4, Charsets.US_ASCII)
      if (box == "moof" || box == "styp" || box == "sidx" || box == "ftyp" || box == "mdat") return data
    }
    val limit = minOf(data.size - 189, 512)
    for (i in 1 until limit) {
      if (data[i] == 0x47.toByte() && data[i + 188] == 0x47.toByte()) {
        return data.copyOfRange(i, data.size)
      }
    }
    return data
  }

  private fun downloadPlaylistSegmentsToDir(
    taskId: String,
    segDir: File,
    prefix: String,
    segments: List<HlsSeg>,
    referer: String,
    keyCache: ConcurrentHashMap<String, ByteArray>,
    segPool: java.util.concurrent.ExecutorService,
    doneCounter: AtomicInteger,
    totalAllSegments: Int,
    totalDownloaded: AtomicLong,
    progressLock: Any,
    lastPctRef: AtomicInteger,
    displayTitle: String,
    subFilePath: String?
  ) {
    val nextIdx = AtomicInteger(0)
    val count = segments.size
    val workerCount = minOf(3, count)
    val futures = (0 until workerCount).map {
      segPool.submit(Callable<Unit> {
        while (true) {
          if (cancelledDownloads[taskId] == true) return@Callable
          val idx = nextIdx.getAndIncrement()
          if (idx >= count) return@Callable

          val seg = segments[idx]
          val segFile = File(segDir, String.format("%s_seg_%05d.bin", prefix, idx))
          var segSize = if (segFile.exists() && segFile.length() > 0L) segFile.length() else -1L
          if (segSize <= 0L) {
            var attempt = 0
            var lastErr: Throwable? = null
            var decryptedBytes: ByteArray? = null
            while (attempt < 3 && decryptedBytes == null) {
              if (cancelledDownloads[taskId] == true) return@Callable
              attempt++
              try {
                var data = httpFetchBytesChecked(seg.url, referer, 20000, rejectHtml = true)
                if (seg.keyUrl != null) {
                  val keyBytes = keyCache[seg.keyUrl] ?: synchronized(keyCache) {
                    keyCache.getOrPut(seg.keyUrl) {
                      httpFetchBytesChecked(seg.keyUrl, referer, 12000, rejectHtml = false)
                    }
                  }
                  val ivBytes = if (!seg.ivHex.isNullOrBlank()) {
                    val cleanHex = seg.ivHex.removePrefix("0x").removePrefix("0X").padStart(32, '0')
                    ByteArray(16) { k -> cleanHex.substring(k * 2, k * 2 + 2).toInt(16).toByte() }
                  } else {
                    ByteArray(16).apply {
                      val seq = seg.seq
                      this[12] = ((seq shr 24) and 0xFF).toByte()
                      this[13] = ((seq shr 16) and 0xFF).toByte()
                      this[14] = ((seq shr 8) and 0xFF).toByte()
                      this[15] = (seq and 0xFF).toByte()
                    }
                  }
                  val cipher = Cipher.getInstance("AES/CBC/PKCS5Padding")
                  cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(keyBytes, "AES"), IvParameterSpec(ivBytes))
                  data = cipher.doFinal(data)
                }
                decryptedBytes = data
              } catch (err: Throwable) {
                lastErr = err
                if (attempt < 3 && cancelledDownloads[taskId] != true) {
                  try { Thread.sleep(350L * (1 shl (attempt - 1))) } catch (_: InterruptedException) {}
                }
              }
            }
            val bytesToWrite = decryptedBytes ?: throw (lastErr ?: RuntimeException("Segment $idx failed"))
            val tmpSeg = File(segDir, String.format("%s_seg_%05d.tmp", prefix, idx))
            tmpSeg.writeBytes(bytesToWrite)
            if (segFile.exists()) segFile.delete()
            tmpSeg.renameTo(segFile)
            segSize = bytesToWrite.size.toLong()
          }

          val finishedNow = doneCounter.incrementAndGet()
          val bytesNow = totalDownloaded.addAndGet(segSize)
          val pct = ((finishedNow * 90) / totalAllSegments).coerceIn(1, 90)
          synchronized(progressLock) {
            if (pct > lastPctRef.get()) {
              lastPctRef.set(pct)
              activeDownloadProgress[taskId] = displayTitle to pct
              syncDownloadForegroundNotification(force = (pct >= 88))
              emitDownloadProgress(taskId, pct, "downloading", null, subFilePath, bytesNow, 0L)
            }
          }
        }
      })
    }
    for (f: Future<Unit> in futures) {
      f.get()
    }
  }

  private fun assembleSegmentsToRawFile(
    segDir: File,
    prefix: String,
    count: Int,
    initBytes: ByteArray?,
    outRawFile: File,
    taskId: String,
    onProgress: ((Int, Int) -> Unit)? = null
  ): Boolean {
    val buf = ByteArray(512 * 1024)
    val stripTsPrefix = (initBytes == null)
    var lastStep = -1
    BufferedOutputStream(FileOutputStream(outRawFile, false), 512 * 1024).use { fos ->
      if (initBytes != null) {
        fos.write(initBytes)
      }
      for (idx in 0 until count) {
        if (cancelledDownloads[taskId] == true) return false
        val segFile = File(segDir, String.format("%s_seg_%05d.bin", prefix, idx))
        if (stripTsPrefix) {
          val raw = segFile.readBytes()
          val cleaned = stripSpoofedTsPrefix(raw)
          fos.write(cleaned)
        } else {
          FileInputStream(segFile).use { fis ->
            var n: Int
            while (fis.read(buf).also { n = it } != -1) {
              fos.write(buf, 0, n)
            }
          }
        }
        if (onProgress != null && count > 0) {
          val step = (((idx + 1) * 10) / count).coerceIn(0, 10)
          if (step != lastStep) {
            lastStep = step
            onProgress(idx + 1, count)
          }
        }
      }
    }
    return true
  }

  private data class Media3AudioSpillResult(
    val format: MediaFormat,
    val spillFile: File,
    val firstAudPtsUs: Long,
    val firstTsVideoPtsUs: Long,
    val sampleCount: Int
  )

  private fun synthesizeAacCsd0(sampleRate: Int, channelCount: Int, aacProfile: Int = 2): ByteArray {
    val freqTable = intArrayOf(
      96000, 88200, 64000, 48000, 44100, 32000, 24000,
      22050, 16000, 12000, 11025, 8000, 7350
    )
    var freqIdx = freqTable.indexOfFirst { it == sampleRate }
    if (freqIdx < 0) freqIdx = 3 // 48000 Hz fallback
    val objType = aacProfile.coerceIn(1, 4)
    val ch = channelCount.coerceIn(1, 7)
    val b0 = ((objType shl 3) or (freqIdx shr 1)) and 0xFF
    val b1 = (((freqIdx and 1) shl 7) or (ch shl 3)) and 0xFF
    return byteArrayOf(b0.toByte(), b1.toByte())
  }

  private fun buildCleanAudioMediaFormat(rawFmt: MediaFormat): MediaFormat {
    val mime = rawFmt.getString(MediaFormat.KEY_MIME) ?: "audio/mp4a-latm"
    val sr = if (rawFmt.containsKey(MediaFormat.KEY_SAMPLE_RATE)) rawFmt.getInteger(MediaFormat.KEY_SAMPLE_RATE) else 48000
    val ch = if (rawFmt.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) rawFmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT) else 2
    val clean = MediaFormat.createAudioFormat(mime, sr, ch)
    if (mime.equals("audio/mp4a-latm", ignoreCase = true)) {
      val profile = if (rawFmt.containsKey(MediaFormat.KEY_AAC_PROFILE)) {
        rawFmt.getInteger(MediaFormat.KEY_AAC_PROFILE)
      } else {
        MediaCodecInfo.CodecProfileLevel.AACObjectLC
      }
      clean.setInteger(MediaFormat.KEY_AAC_PROFILE, profile)
      val existingCsd = if (rawFmt.containsKey("csd-0")) rawFmt.getByteBuffer("csd-0") else null
      if (existingCsd != null && existingCsd.remaining() >= 2) {
        val copy = ByteArray(existingCsd.remaining())
        existingCsd.duplicate().get(copy)
        clean.setByteBuffer("csd-0", ByteBuffer.wrap(copy))
      } else {
        clean.setByteBuffer("csd-0", ByteBuffer.wrap(synthesizeAacCsd0(sr, ch, profile)))
      }
    } else if (rawFmt.containsKey("csd-0")) {
      rawFmt.getByteBuffer("csd-0")?.let { bb ->
        val copy = ByteArray(bb.remaining())
        bb.duplicate().get(copy)
        clean.setByteBuffer("csd-0", ByteBuffer.wrap(copy))
      }
    }
    return clean
  }

  private fun adtsHeaderSizeIfPresent(data: ByteArray, size: Int): Int {
    if (size <= 7 || data.size < size) return 0
    val b0 = data[0].toInt() and 0xFF
    val b1 = data[1].toInt() and 0xFF
    if (b0 != 0xFF || (b1 and 0xF6) != 0xF0) return 0
    val frameLen = ((data[3].toInt() and 0x03) shl 11) or
      ((data[4].toInt() and 0xFF) shl 3) or
      ((data[5].toInt() and 0xE0) shr 5)
    if (frameLen != size) return 0
    val protectionAbsent = (b1 and 0x01) != 0
    val hdrLen = if (protectionAbsent) 7 else 9
    return if (size > hdrLen) hdrLen else 0
  }

  private fun detectContainerType(file: File): String {
    if (!file.exists() || file.length() < 16L) return "unknown"
    return try {
      FileInputStream(file).use { fis ->
        val head = ByteArray(64)
        val n = fis.read(head)
        if (n < 8) return "unknown"
        if (head[0] == 0x47.toByte()) return "ts"
        if ((head[0].toInt() and 0xFF) == 0xFF && (head[1].toInt() and 0xF6) == 0xF0) return "adts"
        val box = String(head, 4, 4, Charsets.US_ASCII)
        if (box == "ftyp" || box == "styp" || box == "moof" || box == "moov") return "mp4"
        "unknown"
      }
    } catch (_: Throwable) {
      "unknown"
    }
  }

  /**
   * Uses Media3's TsExtractor (MODE_HLS, MODE_NO_OFFSET) / AdtsExtractor so late-starting audio PIDs
   * (e.g. >64KB into segment 0) and ADTS AudioSpecificConfig (csd-0) are NEVER dropped or mangled.
   */
  @OptIn(UnstableApi::class)
  private fun extractAudioSpillWithMedia3(
    sourceFile: File,
    isAdts: Boolean,
    spillFile: File,
    taskId: String,
    onProgress: ((Float) -> Unit)? = null
  ): Media3AudioSpillResult? {
    var raf: RandomAccessFile? = null
    var dos: DataOutputStream? = null
    try {
      val fileLen = sourceFile.length()
      if (fileLen <= 0L) return null
      raf = RandomAccessFile(sourceFile, "r")
      val outStream = BufferedOutputStream(FileOutputStream(spillFile, false), 256 * 1024)
      val outDos = DataOutputStream(outStream)
      dos = outDos

      var detectedFormat: MediaFormat? = null
      var firstAudPtsUs = -1L
      var firstVidPtsUs = -1L
      var sampleCount = 0
      val scratchSkipBuf = ByteArray(16384)

      val audOutput = object : TrackOutput {
        private var accBuf = ByteArray(65536)
        private var accLen = 0

        private fun ensureCap(extra: Int) {
          val needed = accLen + extra
          if (needed <= accBuf.size) return
          var cap = accBuf.size * 2
          while (cap < needed) cap *= 2
          accBuf = accBuf.copyOf(cap)
        }

        override fun format(format: Media3Format) {
          val mime = format.sampleMimeType ?: "audio/mp4a-latm"
          if (!mime.startsWith("audio/", ignoreCase = true)) return
          val sr = if (format.sampleRate > 0) format.sampleRate else 48000
          val ch = if (format.channelCount > 0) format.channelCount else 2
          val mf = MediaFormat.createAudioFormat(mime, sr, ch)
          val initBytes = format.initializationData.firstOrNull()
          if (initBytes != null && initBytes.isNotEmpty()) {
            mf.setByteBuffer("csd-0", ByteBuffer.wrap(initBytes))
          } else if (mime.equals("audio/mp4a-latm", ignoreCase = true)) {
            mf.setByteBuffer("csd-0", ByteBuffer.wrap(synthesizeAacCsd0(sr, ch, MediaCodecInfo.CodecProfileLevel.AACObjectLC)))
          }
          if (mime.equals("audio/mp4a-latm", ignoreCase = true)) {
            mf.setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
          }
          detectedFormat = mf
        }

        override fun sampleData(input: DataReader, length: Int, allowEndOfInput: Boolean, sampleDataPart: Int): Int {
          if (length <= 0) return 0
          ensureCap(length)
          val n = input.read(accBuf, accLen, length)
          if (n == C.RESULT_END_OF_INPUT) {
            if (allowEndOfInput) return C.RESULT_END_OF_INPUT
            throw EOFException()
          }
          if (n > 0) accLen += n
          return n
        }

        override fun sampleData(data: ParsableByteArray, length: Int, sampleDataPart: Int) {
          if (length <= 0) return
          ensureCap(length)
          data.readBytes(accBuf, accLen, length)
          accLen += length
        }

        override fun sampleMetadata(timeUs: Long, flags: Int, size: Int, offset: Int, cryptoData: TrackOutput.CryptoData?) {
          val sampleEnd = accLen - offset
          val sampleStart = sampleEnd - size
          if (sampleStart >= 0 && sampleEnd <= accLen && size > 0 && timeUs != C.TIME_UNSET) {
            if (firstAudPtsUs < 0L) firstAudPtsUs = timeUs
            val muxFlags = if ((flags and C.BUFFER_FLAG_KEY_FRAME) != 0) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0
            outDos.writeLong(timeUs)
            outDos.writeInt(muxFlags)
            outDos.writeInt(size)
            outDos.write(accBuf, sampleStart, size)
            sampleCount++
          }
          val keepTail = (accLen - sampleEnd).coerceAtLeast(0)
          if (keepTail > 0 && sampleEnd > 0) {
            System.arraycopy(accBuf, sampleEnd, accBuf, 0, keepTail)
          }
          accLen = keepTail
        }
      }

      val vidTimingOnlyOutput = object : TrackOutput {
        override fun format(format: Media3Format) {}
        override fun sampleData(input: DataReader, length: Int, allowEndOfInput: Boolean, sampleDataPart: Int): Int {
          var rem = length
          var totalRead = 0
          while (rem > 0) {
            val n = input.read(scratchSkipBuf, 0, minOf(rem, scratchSkipBuf.size))
            if (n == C.RESULT_END_OF_INPUT) {
              if (totalRead > 0) return totalRead
              if (allowEndOfInput) return C.RESULT_END_OF_INPUT
              throw EOFException()
            }
            if (n <= 0) break
            totalRead += n
            rem -= n
          }
          return totalRead
        }
        override fun sampleData(data: ParsableByteArray, length: Int, sampleDataPart: Int) {
          data.skipBytes(length)
        }
        override fun sampleMetadata(timeUs: Long, flags: Int, size: Int, offset: Int, cryptoData: TrackOutput.CryptoData?) {
          if (firstVidPtsUs < 0L && timeUs != C.TIME_UNSET) {
            firstVidPtsUs = timeUs
          }
        }
      }

      val noopOutput = object : TrackOutput {
        override fun format(format: Media3Format) {}
        override fun sampleData(input: DataReader, length: Int, allowEndOfInput: Boolean, sampleDataPart: Int): Int {
          var rem = length
          var totalRead = 0
          while (rem > 0) {
            val n = input.read(scratchSkipBuf, 0, minOf(rem, scratchSkipBuf.size))
            if (n == C.RESULT_END_OF_INPUT) {
              if (totalRead > 0) return totalRead
              if (allowEndOfInput) return C.RESULT_END_OF_INPUT
              throw EOFException()
            }
            if (n <= 0) break
            totalRead += n
            rem -= n
          }
          return totalRead
        }
        override fun sampleData(data: ParsableByteArray, length: Int, sampleDataPart: Int) {
          data.skipBytes(length)
        }
        override fun sampleMetadata(timeUs: Long, flags: Int, size: Int, offset: Int, cryptoData: TrackOutput.CryptoData?) {}
      }

      var audioTrackAssigned = false
      var videoTrackAssigned = false
      val extOutput = object : ExtractorOutput {
        override fun track(id: Int, type: Int): TrackOutput {
          if (type == C.TRACK_TYPE_AUDIO && !audioTrackAssigned) {
            audioTrackAssigned = true
            return audOutput
          }
          if (type == C.TRACK_TYPE_VIDEO && !videoTrackAssigned) {
            videoTrackAssigned = true
            return vidTimingOnlyOutput
          }
          return noopOutput
        }
        override fun endTracks() {}
        override fun seekMap(seekMap: SeekMap) {}
      }

      val extractor: Extractor = if (isAdts) {
        AdtsExtractor()
      } else {
        TsExtractor(
          TsExtractor.MODE_HLS,
          0,
          SubtitleParser.Factory.UNSUPPORTED,
          TimestampAdjuster(0L),
          DefaultTsPayloadReaderFactory(),
          TsExtractor.DEFAULT_TIMESTAMP_SEARCH_BYTES
        )
      }
      extractor.init(extOutput)

      // 256KB buffered RandomAccessFile reader eliminates hundreds of thousands of tiny syscalls on large TS files
      val readBuf = ByteArray(262144)
      var bufFileStart = 0L
      var bufPos = 0
      var bufLen = 0
      var logicalPos = 0L
      var lastReportedPct = -5

      fun reportReadProgress() {
        if (onProgress != null && fileLen > 0L) {
          val p = ((logicalPos * 100L) / fileLen).toInt().coerceIn(0, 100)
          if (p >= lastReportedPct + 5) {
            lastReportedPct = p
            onProgress(p / 100f)
          }
        }
      }

      fun bufferedSeek(pos: Long) {
        val clamped = pos.coerceIn(0L, fileLen)
        if (clamped >= bufFileStart && clamped < bufFileStart + bufLen) {
          bufPos = (clamped - bufFileStart).toInt()
          logicalPos = clamped
        } else {
          raf.seek(clamped)
          bufFileStart = clamped
          bufPos = 0
          bufLen = 0
          logicalPos = clamped
        }
      }

      val reader = object : DataReader {
        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
          if (length <= 0) return 0
          if (bufPos >= bufLen) {
            if (length >= readBuf.size) {
              raf.seek(logicalPos)
              val n = raf.read(buffer, offset, length)
              if (n < 0) return C.RESULT_END_OF_INPUT
              logicalPos += n
              bufFileStart = logicalPos
              bufPos = 0
              bufLen = 0
              reportReadProgress()
              return n
            }
            bufFileStart = logicalPos
            raf.seek(logicalPos)
            val n = raf.read(readBuf, 0, readBuf.size)
            if (n <= 0) return C.RESULT_END_OF_INPUT
            bufPos = 0
            bufLen = n
          }
          val toCopy = minOf(bufLen - bufPos, length)
          System.arraycopy(readBuf, bufPos, buffer, offset, toCopy)
          bufPos += toCopy
          logicalPos += toCopy
          reportReadProgress()
          return toCopy
        }
      }

      val posHolder = PositionHolder()
      var input = DefaultExtractorInput(reader, 0L, fileLen)
      while (true) {
        if (cancelledDownloads[taskId] == true) {
          extractor.release()
          return null
        }
        val res = try {
          extractor.read(input, posHolder)
        } catch (_: EOFException) {
          Extractor.RESULT_END_OF_INPUT
        }
        if (res == Extractor.RESULT_END_OF_INPUT) break
        if (res == Extractor.RESULT_SEEK) {
          bufferedSeek(posHolder.position)
          input = DefaultExtractorInput(reader, posHolder.position, fileLen)
        }
      }
      extractor.release()
      outDos.flush()
      outDos.close()
      dos = null

      val finalFmt = detectedFormat ?: return null
      if (sampleCount <= 0) return null
      return Media3AudioSpillResult(finalFmt, spillFile, firstAudPtsUs, firstVidPtsUs, sampleCount)
    } catch (_: Throwable) {
      return null
    } finally {
      try { dos?.close() } catch (_: Throwable) {}
      try { raf?.close() } catch (_: Throwable) {}
    }
  }

  /**
   * Remuxes video (+ embedded or separate audio) raw TS/fMP4 into a standard indexed MP4 file
   * with normalized monotonic timestamps so Android Gallery & ExoPlayer start/seek with 0ms latency.
   */
  private fun remuxTracksToMp4(
    vidRawFile: File,
    audRawFile: File?,
    outMp4File: File?,
    taskId: String,
    outFd: FileDescriptor? = null,
    expectedDurationUs: Long = 0L,
    onAudioProgress: ((Float) -> Unit)? = null,
    onProgress: ((Float) -> Unit)? = null
  ): Boolean {
    var vidExt: MediaExtractor? = null
    var audExt: MediaExtractor? = null
    var muxer: MediaMuxer? = null
    var audDis: DataInputStream? = null
    var m3SpillFile: File? = null
    var muxerStarted = false
    var wroteSamples = false

    try {
      vidExt = MediaExtractor().apply { setDataSource(vidRawFile.absolutePath) }
      var srcVidTrack = -1
      var srcEmbAudTrack = -1
      var maxInputSize = 4 * 1024 * 1024
      var vidDurationUs = expectedDurationUs

      for (i in 0 until vidExt.trackCount) {
        val fmt = vidExt.getTrackFormat(i)
        val mime = fmt.getString(MediaFormat.KEY_MIME) ?: ""
        if (fmt.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) {
          maxInputSize = maxOf(maxInputSize, fmt.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE))
        }
        if (srcVidTrack < 0 && mime.startsWith("video/", ignoreCase = true)) {
          srcVidTrack = i
          if (fmt.containsKey(MediaFormat.KEY_DURATION)) {
            val d = fmt.getLong(MediaFormat.KEY_DURATION)
            if (d > 0L) vidDurationUs = d
          }
        } else if (audRawFile == null && srcEmbAudTrack < 0 && mime.startsWith("audio/", ignoreCase = true)) {
          srcEmbAudTrack = i
        }
      }
      if (srcVidTrack < 0) return false

      // Prefer Media3 TsExtractor/AdtsExtractor for MPEG-TS & ADTS audio so late audio PIDs (>64KB)
      // and missing csd-0 / KEY_IS_ADTS never silently drop sound!
      val audSourceFile = audRawFile ?: vidRawFile
      val audContainer = detectContainerType(audSourceFile)
      var m3Audio: Media3AudioSpillResult? = null
      if (audContainer == "ts" || audContainer == "adts") {
        val candidateSpill = File(outMp4File?.parentFile ?: vidRawFile.parentFile, "$taskId.aud_m3.spill")
        m3SpillFile = candidateSpill
        m3Audio = extractAudioSpillWithMedia3(
          audSourceFile,
          isAdts = (audContainer == "adts"),
          spillFile = candidateSpill,
          taskId = taskId,
          onProgress = onAudioProgress
        )
      }

      var srcSepAudTrack = -1
      if (m3Audio == null) {
        if (audRawFile != null && audRawFile.exists() && audRawFile.length() > 0L) {
          audExt = MediaExtractor().apply { setDataSource(audRawFile.absolutePath) }
          for (i in 0 until audExt.trackCount) {
            val fmt = audExt.getTrackFormat(i)
            val mime = fmt.getString(MediaFormat.KEY_MIME) ?: ""
            if (fmt.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) {
              maxInputSize = maxOf(maxInputSize, fmt.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE))
            }
            if (mime.startsWith("audio/", ignoreCase = true)) {
              srcSepAudTrack = i
              break
            }
          }
        } else if (srcEmbAudTrack >= 0) {
          // Dedicated second MediaExtractor for embedded audio avoids single-extractor track contention
          audExt = MediaExtractor().apply { setDataSource(vidRawFile.absolutePath) }
          srcSepAudTrack = srcEmbAudTrack
        }
      }

      if (outFd != null) {
        muxer = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          MediaMuxer(outFd, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        } else {
          return false
        }
      } else if (outMp4File != null) {
        if (outMp4File.exists()) outMp4File.delete()
        muxer = MediaMuxer(outMp4File.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
      } else {
        return false
      }

      val muxVidTrack = muxer.addTrack(vidExt.getTrackFormat(srcVidTrack))
      vidExt.selectTrack(srcVidTrack)

      var muxAudTrack = -1
      var stripAdtsInFallback = false
      if (m3Audio != null) {
        try {
          muxAudTrack = muxer.addTrack(m3Audio.format)
        } catch (_: Throwable) {
          muxAudTrack = -1
        }
      } else if (audExt != null && srcSepAudTrack >= 0) {
        val rawAudFmt = audExt.getTrackFormat(srcSepAudTrack)
        stripAdtsInFallback = rawAudFmt.containsKey(MediaFormat.KEY_IS_ADTS) &&
          rawAudFmt.getInteger(MediaFormat.KEY_IS_ADTS) == 1
        try {
          muxAudTrack = muxer.addTrack(buildCleanAudioMediaFormat(rawAudFmt))
          audExt.selectTrack(srcSepAudTrack)
        } catch (_: Throwable) {
          muxAudTrack = -1
        }
      }

      muxer.start()
      muxerStarted = true

      var buf = ByteBuffer.allocateDirect(maxInputSize.coerceIn(2 * 1024 * 1024, 16 * 1024 * 1024))
      var m3ByteScratch = ByteArray(65536)
      val info = MediaCodec.BufferInfo()

      var basePtsUs: Long? = null
      var vidOffsetUs = 0L
      var audOffsetUs = 0L
      var maxVidPtsUs = -1L
      var lastAudPtsUs = -1L

      fun normalizeVideoPts(rawPts: Long): Long {
        val base = basePtsUs ?: (if (rawPts > 2_000_000L) rawPts else 0L).also { basePtsUs = it }
        var shifted = (rawPts - base) + vidOffsetUs
        if (maxVidPtsUs >= 0L && shifted < maxVidPtsUs - 2_000_000L) {
          vidOffsetUs += (maxVidPtsUs + 33_333L) - shifted
          shifted = (rawPts - base) + vidOffsetUs
        }
        if (shifted < 0L) shifted = 0L
        if (shifted > maxVidPtsUs) maxVidPtsUs = shifted
        return shifted
      }

      fun normalizeAudioPts(rawPts: Long): Long {
        val base = basePtsUs ?: (if (rawPts > 2_000_000L) rawPts else 0L).also { basePtsUs = it }
        var shifted = (rawPts - base) + audOffsetUs
        if (lastAudPtsUs >= 0L && shifted < lastAudPtsUs - 2_000_000L) {
          audOffsetUs += (lastAudPtsUs + 21_333L) - shifted
          shifted = (rawPts - base) + audOffsetUs
        }
        if (shifted < 0L) shifted = 0L
        if (lastAudPtsUs >= 0L && shifted <= lastAudPtsUs) {
          shifted = lastAudPtsUs + 1_000L
        }
        lastAudPtsUs = shifted
        return shifted
      }

      fun readWithSafeCapacity(ext: MediaExtractor): Int {
        buf.clear()
        return try {
          ext.readSampleData(buf, 0)
        } catch (_: IllegalArgumentException) {
          if (buf.capacity() < 16 * 1024 * 1024) {
            buf = ByteBuffer.allocateDirect(buf.capacity() * 2)
            buf.clear()
            ext.readSampleData(buf, 0)
          } else {
            -1
          }
        }
      }

      var lastMuxProgStep = -5
      fun reportMuxProgress(ptsUs: Long) {
        if (onProgress != null && vidDurationUs > 0L) {
          val step = ((ptsUs * 100L) / vidDurationUs).toInt().coerceIn(0, 100)
          if (step >= lastMuxProgStep + 5) {
            lastMuxProgStep = step
            onProgress(step / 100f)
          }
        }
      }

      if (m3Audio != null && muxAudTrack >= 0) {
        audDis = DataInputStream(BufferedInputStream(FileInputStream(m3Audio.spillFile), 256 * 1024))
        val firstVidExtPts = vidExt.sampleTime
        val audAlignDeltaUs = if (audRawFile == null && m3Audio.firstTsVideoPtsUs >= 0L && firstVidExtPts >= 0L) {
          firstVidExtPts - m3Audio.firstTsVideoPtsUs
        } else if (m3Audio.firstAudPtsUs >= 0L && firstVidExtPts >= 0L && abs(firstVidExtPts - m3Audio.firstAudPtsUs) > 1_000_000L) {
          firstVidExtPts - m3Audio.firstAudPtsUs
        } else {
          0L
        }
        val minFirst = listOf(firstVidExtPts, m3Audio.firstAudPtsUs + audAlignDeltaUs).filter { it >= 0L }.minOrNull() ?: 0L
        basePtsUs = if (minFirst > 2_000_000L) minFirst else 0L

        var hasPendingAud = false
        var pendingAudTimeUs = 0L
        var pendingAudFlags = 0
        var pendingAudSize = 0
        var audEof = false

        fun loadNextAud(): Boolean {
          if (audEof || hasPendingAud) return hasPendingAud
          return try {
            pendingAudTimeUs = audDis!!.readLong() + audAlignDeltaUs
            pendingAudFlags = audDis!!.readInt()
            pendingAudSize = audDis!!.readInt()
            if (pendingAudSize > m3ByteScratch.size) {
              m3ByteScratch = ByteArray(maxOf(pendingAudSize, m3ByteScratch.size * 2))
            }
            audDis!!.readFully(m3ByteScratch, 0, pendingAudSize)
            hasPendingAud = true
            true
          } catch (_: EOFException) {
            audEof = true
            false
          }
        }

        var vidDone = false
        while (!vidDone || !audEof) {
          if (cancelledDownloads[taskId] == true) return false
          val vIdx = if (!vidDone) vidExt.sampleTrackIndex else -1
          if (vIdx < 0) vidDone = true
          if (!audEof && !hasPendingAud) loadNextAud()
          if (vidDone && audEof) break

          val pickAudio = if (!audEof && hasPendingAud && !vidDone) {
            pendingAudTimeUs <= vidExt.sampleTime
          } else {
            !audEof && hasPendingAud
          }

          if (pickAudio) {
            hasPendingAud = false
            if (pendingAudSize > 0) {
              if (buf.capacity() < pendingAudSize) {
                buf = ByteBuffer.allocateDirect(maxOf(pendingAudSize, buf.capacity() * 2))
              }
              buf.clear()
              buf.put(m3ByteScratch, 0, pendingAudSize)
              buf.flip()
              info.offset = 0
              info.size = pendingAudSize
              info.presentationTimeUs = normalizeAudioPts(pendingAudTimeUs)
              info.flags = pendingAudFlags
              muxer.writeSampleData(muxAudTrack, buf, info)
              wroteSamples = true
            }
          } else if (!vidDone) {
            val sz = readWithSafeCapacity(vidExt)
            val rawPts = vidExt.sampleTime
            if (sz > 0 && rawPts >= 0L) {
              info.offset = 0
              info.size = sz
              info.presentationTimeUs = normalizeVideoPts(rawPts)
              info.flags = if ((vidExt.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC) != 0) {
                MediaCodec.BUFFER_FLAG_KEY_FRAME
              } else 0
              muxer.writeSampleData(muxVidTrack, buf, info)
              wroteSamples = true
              reportMuxProgress(info.presentationTimeUs)
            }
            vidExt.advance()
          }
        }
      } else if (audExt != null && muxAudTrack >= 0) {
        val tV = vidExt.sampleTime
        val tA = audExt.sampleTime
        val minFirst = listOf(tV, tA).filter { it >= 0L }.minOrNull() ?: 0L
        basePtsUs = if (minFirst > 2_000_000L) minFirst else 0L

        var vidDone = false
        var audDone = false
        while (!vidDone || !audDone) {
          if (cancelledDownloads[taskId] == true) return false
          val vIdx = if (!vidDone) vidExt.sampleTrackIndex else -1
          val aIdx = if (!audDone) audExt.sampleTrackIndex else -1
          if (vIdx < 0) vidDone = true
          if (aIdx < 0) audDone = true
          if (vidDone && audDone) break

          val pickAudio = if (!audDone && !vidDone) {
            audExt.sampleTime <= vidExt.sampleTime
          } else {
            !audDone
          }
          if (pickAudio) {
            val sz = readWithSafeCapacity(audExt)
            val rawPts = audExt.sampleTime
            if (sz > 0 && rawPts >= 0L) {
              var sampleOffset = 0
              var sampleLen = sz
              if (stripAdtsInFallback && sz > 7) {
                if (m3ByteScratch.size < sz) m3ByteScratch = ByteArray(maxOf(sz, m3ByteScratch.size * 2))
                buf.duplicate().apply { get(m3ByteScratch, 0, sz) }
                val skipAdts = adtsHeaderSizeIfPresent(m3ByteScratch, sz)
                if (skipAdts > 0) {
                  sampleOffset = skipAdts
                  sampleLen = sz - skipAdts
                }
              }
              if (sampleLen > 0) {
                info.offset = sampleOffset
                info.size = sampleLen
                info.presentationTimeUs = normalizeAudioPts(rawPts)
                info.flags = if ((audExt.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC) != 0) {
                  MediaCodec.BUFFER_FLAG_KEY_FRAME
                } else 0
                muxer.writeSampleData(muxAudTrack, buf, info)
                wroteSamples = true
              }
            }
            audExt.advance()
          } else {
            val sz = readWithSafeCapacity(vidExt)
            val rawPts = vidExt.sampleTime
            if (sz > 0 && rawPts >= 0L) {
              info.offset = 0
              info.size = sz
              info.presentationTimeUs = normalizeVideoPts(rawPts)
              info.flags = if ((vidExt.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC) != 0) {
                MediaCodec.BUFFER_FLAG_KEY_FRAME
              } else 0
              muxer.writeSampleData(muxVidTrack, buf, info)
              wroteSamples = true
              reportMuxProgress(info.presentationTimeUs)
            }
            vidExt.advance()
          }
        }
      } else {
        while (true) {
          if (cancelledDownloads[taskId] == true) return false
          val trk = vidExt.sampleTrackIndex
          if (trk < 0) break
          val sz = readWithSafeCapacity(vidExt)
          if (sz < 0) break
          val rawPts = vidExt.sampleTime
          if (trk == srcVidTrack && sz > 0 && rawPts >= 0L) {
            info.offset = 0
            info.size = sz
            info.presentationTimeUs = normalizeVideoPts(rawPts)
            info.flags = if ((vidExt.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC) != 0) {
              MediaCodec.BUFFER_FLAG_KEY_FRAME
            } else 0
            muxer.writeSampleData(muxVidTrack, buf, info)
            wroteSamples = true
            reportMuxProgress(info.presentationTimeUs)
          }
          vidExt.advance()
        }
      }

      if (!wroteSamples) return false
      muxer.stop()
      muxerStarted = false
      return if (outFd != null) true else (outMp4File != null && outMp4File.exists() && outMp4File.length() > 1024L)
    } catch (_: Throwable) {
      return false
    } finally {
      try { audDis?.close() } catch (_: Throwable) {}
      try { m3SpillFile?.delete() } catch (_: Throwable) {}
      try { if (muxerStarted) muxer?.stop() } catch (_: Throwable) {}
      try { muxer?.release() } catch (_: Throwable) {}
      try { vidExt?.release() } catch (_: Throwable) {}
      try { audExt?.release() } catch (_: Throwable) {}
    }
  }

  /**
   * 2MB write-buffered SeekableMuxerOutput so Media3 Mp4Muxer coalesces ~100,000 tiny audio/video
   * frame writes into ~312 large sequential writes (critical for Android 11+ MediaStore FUSE speed!).
   */
  private class BufferedSeekableMuxerOutput(
    private val channel: FileChannel,
    private val closeChannel: Boolean,
    bufferBytes: Int = 2 * 1024 * 1024
  ) : SeekableMuxerOutput {
    private val buf = ByteArray(bufferBytes)
    private var bufStart = 0L
    private var bufLen = 0
    private var logicalPos = 0L
    private var open = true

    private fun flush() {
      if (bufLen <= 0) return
      channel.position(bufStart)
      val bb = ByteBuffer.wrap(buf, 0, bufLen)
      while (bb.hasRemaining()) {
        channel.write(bb)
      }
      bufLen = 0
    }

    override fun getPosition(): Long = logicalPos

    override fun getSize(): Long {
      flush()
      return channel.size()
    }

    override fun setPosition(position: Long) {
      if (bufLen > 0 && position == logicalPos) return
      flush()
      logicalPos = position
      bufStart = position
      channel.position(position)
    }

    override fun truncate(size: Long) {
      flush()
      channel.truncate(size)
      if (logicalPos > size) logicalPos = size
      bufStart = logicalPos
    }

    override fun write(src: ByteBuffer): Int {
      val total = src.remaining()
      if (total == 0) return 0
      if (bufLen > 0 && logicalPos != bufStart + bufLen) {
        flush()
      }
      if (bufLen == 0) bufStart = logicalPos
      if (total >= buf.size) {
        flush()
        channel.position(logicalPos)
        while (src.hasRemaining()) {
          channel.write(src)
        }
        logicalPos += total
        bufStart = logicalPos
        return total
      }
      while (src.hasRemaining()) {
        if (bufLen == buf.size) {
          flush()
          bufStart = logicalPos
        }
        val n = minOf(src.remaining(), buf.size - bufLen)
        src.get(buf, bufLen, n)
        bufLen += n
        logicalPos += n
      }
      return total
    }

    override fun isOpen(): Boolean = open

    override fun close() {
      if (!open) return
      open = false
      try {
        flush()
      } finally {
        if (closeChannel) {
          try { channel.close() } catch (_: Throwable) {}
        }
      }
    }
  }

  /**
   * Single-pass zero-temp TS -> MP4 remuxer streaming directly from downloaded HLS segment files
   * via Media3 TsExtractor -> Media3 Mp4Muxer (in-process, no vid_raw.bin, no audio spill file,
   * no remote media.extractor Binder IPC, and 2MB buffered writes to eliminate FUSE thrashing).
   */
  @OptIn(UnstableApi::class)
  private fun remuxTsSegmentsDirectWithMedia3(
    segDir: File,
    prefix: String,
    segCount: Int,
    outFd: FileDescriptor?,
    outMp4File: File?,
    taskId: String,
    outVideoDims: IntArray? = null,
    onProgress: ((Float) -> Unit)? = null
  ): Boolean {
    if (segCount <= 0) return false
    var curSegRaf: RandomAccessFile? = null
    var muxer: Mp4Muxer? = null
    var seekableOut: BufferedSeekableMuxerOutput? = null
    var backingRaf: RandomAccessFile? = null
    var muxerClosed = false

    try {
      // Pre-scan first 512 bytes of each segment to compute exact spoofed-header strip offsets
      val segFiles = Array(segCount) { idx -> File(segDir, String.format("%s_seg_%05d.bin", prefix, idx)) }
      val stripOffsets = IntArray(segCount)
      val cumOffsets = LongArray(segCount + 1)
      val probeBuf = ByteArray(512)

      for (idx in 0 until segCount) {
        if (cancelledDownloads[taskId] == true) return false
        val f = segFiles[idx]
        if (!f.exists() || f.length() <= 0L) return false
        val fLen = f.length()
        val toRead = minOf(fLen, 512L).toInt()
        val readN = FileInputStream(f).use { it.read(probeBuf, 0, toRead) }
        if (readN <= 0) return false
        var off = 0
        if (probeBuf[0] != 0x47.toByte()) {
          if (readN >= 8) {
            val box = String(probeBuf, 4, 4, Charsets.US_ASCII)
            if (box == "moof" || box == "styp" || box == "sidx" || box == "ftyp" || box == "mdat") {
              return false // fMP4 segment — use legacy fallback path
            }
          }
          var found = -1
          val limit = minOf(readN - 189, 512)
          for (i in 1 until limit) {
            if (probeBuf[i] == 0x47.toByte() && probeBuf[i + 188] == 0x47.toByte()) {
              found = i
              break
            }
          }
          if (found < 0) return false
          off = found
        }
        stripOffsets[idx] = off
        cumOffsets[idx + 1] = cumOffsets[idx] + (fLen - off)
      }
      val totalLen = cumOffsets[segCount]
      if (totalLen <= 1024L) return false

      val outChannel: FileChannel = if (outFd != null) {
        FileOutputStream(outFd).channel
      } else if (outMp4File != null) {
        if (outMp4File.exists()) outMp4File.delete()
        backingRaf = RandomAccessFile(outMp4File, "rw")
        backingRaf.channel
      } else {
        return false
      }

      seekableOut = BufferedSeekableMuxerOutput(outChannel, closeChannel = (outFd == null))
      val m = Mp4Muxer.Builder(seekableOut)
        .setAttemptStreamableOutputEnabled(false)
        .setSampleBatchingEnabled(true)
        .setSampleCopyingEnabled(true)
        .build()
      muxer = m

      var basePtsUs: Long? = null
      var vidOffsetUs = 0L
      var audOffsetUs = 0L
      var maxVidPtsUs = -1L
      var lastAudPtsUs = -1L
      var vidTrackId = -1
      var audTrackId = -1
      var vidSampleCount = 0
      var audSampleCount = 0
      var audioTrackSeen = false
      var fatalMuxErr: Throwable? = null

      fun normalizeVideoPts(rawPts: Long): Long {
        val base = basePtsUs ?: (if (rawPts > 2_000_000L) rawPts else 0L).also { basePtsUs = it }
        var shifted = (rawPts - base) + vidOffsetUs
        if (maxVidPtsUs >= 0L && shifted < maxVidPtsUs - 2_000_000L) {
          vidOffsetUs += (maxVidPtsUs + 33_333L) - shifted
          shifted = (rawPts - base) + vidOffsetUs
        }
        if (shifted < 0L) shifted = 0L
        if (shifted > maxVidPtsUs) maxVidPtsUs = shifted
        return shifted
      }

      fun normalizeAudioPts(rawPts: Long): Long {
        val base = basePtsUs ?: (if (rawPts > 2_000_000L) rawPts else 0L).also { basePtsUs = it }
        var shifted = (rawPts - base) + audOffsetUs
        if (lastAudPtsUs >= 0L && shifted < lastAudPtsUs - 2_000_000L) {
          audOffsetUs += (lastAudPtsUs + 21_333L) - shifted
          shifted = (rawPts - base) + audOffsetUs
        }
        if (shifted < 0L) shifted = 0L
        if (lastAudPtsUs >= 0L && shifted <= lastAudPtsUs) {
          shifted = lastAudPtsUs + 1_000L
        }
        lastAudPtsUs = shifted
        return shifted
      }

      fun makeMuxTrackOutput(isVideo: Boolean): TrackOutput = object : TrackOutput {
        private var accBuf = ByteArray(if (isVideo) 262144 else 32768)
        private var accLen = 0

        private fun ensureCap(extra: Int) {
          val needed = accLen + extra
          if (needed <= accBuf.size) return
          var cap = accBuf.size * 2
          while (cap < needed) cap *= 2
          accBuf = accBuf.copyOf(cap)
        }

        override fun format(format: Media3Format) {
          if (fatalMuxErr != null) return
          try {
            if (isVideo) {
              if (vidTrackId >= 0) return
              val mime = format.sampleMimeType ?: return
              if (!Mp4Muxer.SUPPORTED_VIDEO_SAMPLE_MIME_TYPES.contains(mime)) {
                fatalMuxErr = IllegalArgumentException("Unsupported video mime: $mime")
                return
              }
              vidTrackId = m.addTrack(format)
              if (outVideoDims != null && outVideoDims.size >= 2) {
                if (format.width > 0) outVideoDims[0] = format.width
                if (format.height > 0) outVideoDims[1] = format.height
              }
            } else {
              if (audTrackId >= 0) return
              audioTrackSeen = true
              val mime = format.sampleMimeType ?: "audio/mp4a-latm"
              if (!Mp4Muxer.SUPPORTED_AUDIO_SAMPLE_MIME_TYPES.contains(mime)) return
              val finalFmt = if (mime.equals("audio/mp4a-latm", ignoreCase = true) && format.initializationData.isEmpty()) {
                val sr = if (format.sampleRate > 0) format.sampleRate else 48000
                val ch = if (format.channelCount > 0) format.channelCount else 2
                format.buildUpon().setInitializationData(listOf(synthesizeAacCsd0(sr, ch, 2))).build()
              } else {
                format
              }
              audTrackId = m.addTrack(finalFmt)
            }
          } catch (t: Throwable) {
            fatalMuxErr = t
          }
        }

        override fun sampleData(input: DataReader, length: Int, allowEndOfInput: Boolean, sampleDataPart: Int): Int {
          if (length <= 0) return 0
          ensureCap(length)
          val n = input.read(accBuf, accLen, length)
          if (n == C.RESULT_END_OF_INPUT) {
            if (allowEndOfInput) return C.RESULT_END_OF_INPUT
            throw EOFException()
          }
          if (n > 0) accLen += n
          return n
        }

        override fun sampleData(data: ParsableByteArray, length: Int, sampleDataPart: Int) {
          if (length <= 0) return
          ensureCap(length)
          data.readBytes(accBuf, accLen, length)
          accLen += length
        }

        override fun sampleMetadata(timeUs: Long, flags: Int, size: Int, offset: Int, cryptoData: TrackOutput.CryptoData?) {
          val sampleEnd = accLen - offset
          val sampleStart = sampleEnd - size
          if (fatalMuxErr == null && sampleStart >= 0 && sampleEnd <= accLen && size > 0 && timeUs != C.TIME_UNSET) {
            val tid = if (isVideo) vidTrackId else audTrackId
            if (tid >= 0) {
              try {
                val ptsUs = if (isVideo) normalizeVideoPts(timeUs) else normalizeAudioPts(timeUs)
                val m3Flags = if ((flags and C.BUFFER_FLAG_KEY_FRAME) != 0) C.BUFFER_FLAG_KEY_FRAME else 0
                val bb = ByteBuffer.wrap(accBuf, sampleStart, size)
                m.writeSampleData(tid, bb, Media3BufferInfo(ptsUs, size, m3Flags))
                if (isVideo) vidSampleCount++ else audSampleCount++
              } catch (t: Throwable) {
                fatalMuxErr = t
              }
            }
          }
          val keepTail = (accLen - sampleEnd).coerceAtLeast(0)
          if (keepTail > 0 && sampleEnd > 0) {
            System.arraycopy(accBuf, sampleEnd, accBuf, 0, keepTail)
          }
          accLen = keepTail
        }
      }

      val skipScratch = ByteArray(16384)
      val noopOutput = object : TrackOutput {
        override fun format(format: Media3Format) {}
        override fun sampleData(input: DataReader, length: Int, allowEndOfInput: Boolean, sampleDataPart: Int): Int {
          var rem = length
          var totalRead = 0
          while (rem > 0) {
            val n = input.read(skipScratch, 0, minOf(rem, skipScratch.size))
            if (n == C.RESULT_END_OF_INPUT) {
              if (totalRead > 0) return totalRead
              if (allowEndOfInput) return C.RESULT_END_OF_INPUT
              throw EOFException()
            }
            if (n <= 0) break
            totalRead += n
            rem -= n
          }
          return totalRead
        }
        override fun sampleData(data: ParsableByteArray, length: Int, sampleDataPart: Int) {
          data.skipBytes(length)
        }
        override fun sampleMetadata(timeUs: Long, flags: Int, size: Int, offset: Int, cryptoData: TrackOutput.CryptoData?) {}
      }

      val vidOut = makeMuxTrackOutput(isVideo = true)
      val audOut = makeMuxTrackOutput(isVideo = false)
      var vidAssigned = false
      var audAssigned = false
      val extOutput = object : ExtractorOutput {
        override fun track(id: Int, type: Int): TrackOutput {
          if (type == C.TRACK_TYPE_VIDEO && !vidAssigned) {
            vidAssigned = true
            return vidOut
          }
          if (type == C.TRACK_TYPE_AUDIO && !audAssigned) {
            audAssigned = true
            return audOut
          }
          return noopOutput
        }
        override fun endTracks() {}
        override fun seekMap(seekMap: SeekMap) {}
      }

      val extractor = TsExtractor(
        TsExtractor.MODE_HLS,
        0,
        SubtitleParser.Factory.UNSUPPORTED,
        TimestampAdjuster(0L),
        DefaultTsPayloadReaderFactory(),
        TsExtractor.DEFAULT_TIMESTAMP_SEARCH_BYTES
      )
      extractor.init(extOutput)

      // Virtual buffered sequential reader across all .bin segment files
      val readBuf = ByteArray(512 * 1024)
      var bufPos = 0
      var bufLen = 0
      var logicalPos = 0L
      var curSegIdx = -1
      var lastProgStep = -2

      fun reportProg() {
        if (onProgress != null && totalLen > 0L) {
          val p = ((logicalPos * 100L) / totalLen).toInt().coerceIn(0, 100)
          if (p >= lastProgStep + 2) {
            lastProgStep = p
            onProgress(p / 100f)
          }
        }
      }

      fun findSegForPos(pos: Long): Int {
        var lo = 0
        var hi = segCount - 1
        while (lo <= hi) {
          val mid = (lo + hi) ushr 1
          if (pos < cumOffsets[mid]) hi = mid - 1
          else if (pos >= cumOffsets[mid + 1]) lo = mid + 1
          else return mid
        }
        return segCount
      }

      fun seekVirtual(pos: Long) {
        val clamped = pos.coerceIn(0L, totalLen)
        val delta = clamped - logicalPos
        val candidateBufPos = bufPos + delta
        if (candidateBufPos >= 0L && candidateBufPos < bufLen.toLong()) {
          bufPos = candidateBufPos.toInt()
          logicalPos = clamped
          return
        }
        bufPos = 0
        bufLen = 0
        logicalPos = clamped
        val targetSeg = findSegForPos(clamped)
        if (targetSeg >= segCount) {
          try { curSegRaf?.close() } catch (_: Throwable) {}
          curSegRaf = null
          curSegIdx = segCount
          return
        }
        if (targetSeg != curSegIdx || curSegRaf == null) {
          try { curSegRaf?.close() } catch (_: Throwable) {}
          curSegRaf = RandomAccessFile(segFiles[targetSeg], "r")
          curSegIdx = targetSeg
        }
        val insideOffset = stripOffsets[targetSeg] + (clamped - cumOffsets[targetSeg])
        curSegRaf!!.seek(insideOffset)
      }

      fun refillBuf(): Boolean {
        val fillBase = logicalPos
        val targetSeg = findSegForPos(fillBase)
        if (targetSeg >= segCount) return false
        if (targetSeg != curSegIdx || curSegRaf == null) {
          try { curSegRaf?.close() } catch (_: Throwable) {}
          curSegRaf = RandomAccessFile(segFiles[targetSeg], "r")
          curSegIdx = targetSeg
          curSegRaf!!.seek(stripOffsets[targetSeg] + (fillBase - cumOffsets[targetSeg]))
        }
        var filled = 0
        while (filled < readBuf.size && curSegIdx < segCount) {
          val segEnd = cumOffsets[curSegIdx + 1]
          val availInSeg = segEnd - (fillBase + filled)
          if (availInSeg <= 0L) {
            curSegIdx++
            try { curSegRaf?.close() } catch (_: Throwable) {}
            curSegRaf = null
            if (curSegIdx < segCount) {
              curSegRaf = RandomAccessFile(segFiles[curSegIdx], "r")
              curSegRaf!!.seek(stripOffsets[curSegIdx].toLong())
            }
            continue
          }
          val want = minOf((readBuf.size - filled).toLong(), availInSeg).toInt()
          val n = curSegRaf!!.read(readBuf, filled, want)
          if (n <= 0) {
            curSegIdx++
            try { curSegRaf?.close() } catch (_: Throwable) {}
            curSegRaf = null
            if (curSegIdx < segCount) {
              curSegRaf = RandomAccessFile(segFiles[curSegIdx], "r")
              curSegRaf!!.seek(stripOffsets[curSegIdx].toLong())
            }
            continue
          }
          filled += n
        }
        if (filled <= 0) return false
        bufPos = 0
        bufLen = filled
        return true
      }

      val reader = object : DataReader {
        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
          if (length <= 0) return 0
          if (bufPos >= bufLen) {
            if (!refillBuf()) return C.RESULT_END_OF_INPUT
          }
          val toCopy = minOf(bufLen - bufPos, length)
          System.arraycopy(readBuf, bufPos, buffer, offset, toCopy)
          bufPos += toCopy
          logicalPos += toCopy
          reportProg()
          return toCopy
        }
      }

      val posHolder = PositionHolder()
      var input = DefaultExtractorInput(reader, 0L, totalLen)
      while (true) {
        if (cancelledDownloads[taskId] == true || fatalMuxErr != null) {
          extractor.release()
          return false
        }
        val res = try {
          extractor.read(input, posHolder)
        } catch (_: EOFException) {
          Extractor.RESULT_END_OF_INPUT
        }
        if (res == Extractor.RESULT_END_OF_INPUT) break
        if (res == Extractor.RESULT_SEEK) {
          seekVirtual(posHolder.position)
          input = DefaultExtractorInput(reader, posHolder.position, totalLen)
        }
      }
      extractor.release()

      if (fatalMuxErr != null || vidSampleCount <= 0 || (audioTrackSeen && audSampleCount <= 0)) {
        return false
      }
      m.close()
      muxerClosed = true
      return if (outFd != null) true else (outMp4File != null && outMp4File.exists() && outMp4File.length() > 1024L)
    } catch (_: Throwable) {
      return false
    } finally {
      try { curSegRaf?.close() } catch (_: Throwable) {}
      if (!muxerClosed) {
        try { muxer?.close() } catch (_: Throwable) {}
      }
      try { seekableOut?.close() } catch (_: Throwable) {}
      try { backingRaf?.close() } catch (_: Throwable) {}
    }
  }

  private fun publishSubtitleToPublicDir(
    srtBytes: ByteArray?,
    safeBase: String,
    displayTitle: String
  ): String? {
    if (srtBytes == null || srtBytes.isEmpty()) return null
    val subName = "$safeBase.srt"
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val resolver = reactApplicationContext.contentResolver
      val relPath = "${Environment.DIRECTORY_DOWNLOADS}/AniPlay"
      try {
        resolver.delete(
          MediaStore.Downloads.EXTERNAL_CONTENT_URI,
          "${MediaStore.MediaColumns.DISPLAY_NAME}=? AND ${MediaStore.MediaColumns.RELATIVE_PATH}=?",
          arrayOf(subName, "$relPath/")
        )
      } catch (_: Throwable) {}

      val guessedMime = try {
        android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension("srt")
      } catch (_: Throwable) {
        null
      }
      val mimesToTry = listOfNotNull(
        guessedMime?.takeIf { it.isNotBlank() && !it.startsWith("text/") },
        "application/x-subrip",
        "application/octet-stream"
      ).distinct()

      val urisToTry = listOf(
        MediaStore.Downloads.EXTERNAL_CONTENT_URI,
        MediaStore.Files.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
      )

      for (collectionUri in urisToTry) {
        for (mime in mimesToTry) {
          var insertedUri: Uri? = null
          try {
            val values = ContentValues().apply {
              put(MediaStore.MediaColumns.DISPLAY_NAME, subName)
              put(MediaStore.MediaColumns.TITLE, displayTitle)
              put(MediaStore.MediaColumns.MIME_TYPE, mime)
              put(MediaStore.MediaColumns.RELATIVE_PATH, relPath)
              put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            insertedUri = resolver.insert(collectionUri, values)
            if (insertedUri != null) {
              resolver.openOutputStream(insertedUri, "w")?.use { os ->
                os.write(srtBytes)
              }
              values.clear()
              values.put(MediaStore.MediaColumns.IS_PENDING, 0)
              resolver.update(insertedUri, values, null, null)

              var scanSrtPath: String? = null
              try {
                resolver.query(insertedUri, arrayOf(MediaStore.MediaColumns.DATA), null, null, null)?.use { c ->
                  if (c.moveToFirst()) {
                    val idx = c.getColumnIndex(MediaStore.MediaColumns.DATA)
                    if (idx >= 0) scanSrtPath = c.getString(idx)
                  }
                }
              } catch (_: Throwable) {}
              if (scanSrtPath.isNullOrBlank()) {
                val pubDir = getPublicDownloadsDir()
                if (pubDir != null) scanSrtPath = File(pubDir, subName).absolutePath
              }
              if (!scanSrtPath.isNullOrBlank()) {
                MediaScannerConnection.scanFile(
                  reactApplicationContext,
                  arrayOf(scanSrtPath),
                  arrayOf(mime),
                  null
                )
              }
              return insertedUri.toString()
            }
          } catch (_: Throwable) {
            if (insertedUri != null) {
              try { resolver.delete(insertedUri, null, null) } catch (_: Throwable) {}
            }
          }
        }
      }
      return null
    } else {
      val pubDir = getPublicDownloadsDir() ?: return null
      return try {
        val outSrt = File(pubDir, subName)
        outSrt.writeBytes(srtBytes)
        MediaScannerConnection.scanFile(
          reactApplicationContext,
          arrayOf(outSrt.absolutePath),
          arrayOf("application/x-subrip"),
          null
        )
        outSrt.absolutePath
      } catch (_: Throwable) {
        null
      }
    }
  }

  private fun publishVideoToGallery(
    sourceFile: File,
    safeBase: String,
    ext: String,
    mimeType: String,
    displayTitle: String,
    taskId: String,
    onCopyProgress: ((Float) -> Unit)? = null
  ): String {
    val dir = getAppDownloadsDir()
    val fallbackFile = File(dir, "$safeBase.$ext")
    val srcTotalBytes = sourceFile.length().coerceAtLeast(1L)

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val resolver = reactApplicationContext.contentResolver
      // Save video + matching .srt together in Download/AniPlay so MX Player & external players
      // automatically detect & load the subtitle alongside the video, AND scan into MediaStore.Video!
      val relDlPath = "${Environment.DIRECTORY_DOWNLOADS}/AniPlay"
      val fileNameWithExt = "$safeBase.$ext"

      try {
        resolver.delete(
          MediaStore.Downloads.EXTERNAL_CONTENT_URI,
          "${MediaStore.MediaColumns.DISPLAY_NAME}=? AND ${MediaStore.MediaColumns.RELATIVE_PATH}=?",
          arrayOf(fileNameWithExt, "$relDlPath/")
        )
      } catch (_: Throwable) {}
      try {
        resolver.delete(
          MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
          "${MediaStore.MediaColumns.DISPLAY_NAME}=? AND ${MediaStore.MediaColumns.RELATIVE_PATH}=?",
          arrayOf(fileNameWithExt, "${Environment.DIRECTORY_MOVIES}/AniPlay/")
        )
      } catch (_: Throwable) {}

      var insertedUri: Uri? = null
      try {
        val values = ContentValues().apply {
          put(MediaStore.MediaColumns.DISPLAY_NAME, fileNameWithExt)
          put(MediaStore.MediaColumns.TITLE, displayTitle)
          put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
          put(MediaStore.MediaColumns.RELATIVE_PATH, relDlPath)
          put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        insertedUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
        if (insertedUri != null) {
          resolver.openOutputStream(insertedUri, "w")?.use { outStream ->
            FileInputStream(sourceFile).use { ins ->
              val copyBuf = ByteArray(512 * 1024)
              var copied = 0L
              var lastPct = -5
              var readN: Int
              while (ins.read(copyBuf).also { readN = it } != -1) {
                if (cancelledDownloads[taskId] == true) {
                  try { resolver.delete(insertedUri, null, null) } catch (_: Throwable) {}
                  return ""
                }
                outStream.write(copyBuf, 0, readN)
                copied += readN
                if (onCopyProgress != null) {
                  val p = ((copied * 100L) / srcTotalBytes).toInt().coerceIn(0, 100)
                  if (p >= lastPct + 10) {
                    lastPct = p
                    onCopyProgress(p / 100f)
                  }
                }
              }
            }
          }
          values.clear()
          values.put(MediaStore.MediaColumns.IS_PENDING, 0)
          resolver.update(insertedUri, values, null, null)
          sourceFile.delete()

          // Trigger MediaScanner on the concrete path so Phone Videos/Gallery indexes the MP4 immediately
          var scanPath: String? = null
          try {
            resolver.query(insertedUri, arrayOf(MediaStore.MediaColumns.DATA), null, null, null)?.use { c ->
              if (c.moveToFirst()) {
                val idx = c.getColumnIndex(MediaStore.MediaColumns.DATA)
                if (idx >= 0) scanPath = c.getString(idx)
              }
            }
          } catch (_: Throwable) {}
          if (scanPath.isNullOrBlank()) {
            val pubDir = getPublicDownloadsDir()
            if (pubDir != null) scanPath = File(pubDir, fileNameWithExt).absolutePath
          }
          if (!scanPath.isNullOrBlank()) {
            MediaScannerConnection.scanFile(
              reactApplicationContext,
              arrayOf(scanPath),
              arrayOf(mimeType),
              null
            )
          }
          return insertedUri.toString()
        }
      } catch (_: Throwable) {
        if (insertedUri != null) {
          try { resolver.delete(insertedUri, null, null) } catch (_: Throwable) {}
        }
      }

      // Secondary Android 10+ fallback: MediaStore.Video.Media (Movies/AniPlay) if Downloads URI rejected
      val relMoviesPath = "${Environment.DIRECTORY_MOVIES}/AniPlay"
      var insertedVidUri: Uri? = null
      try {
        val vidValues = ContentValues().apply {
          put(MediaStore.MediaColumns.DISPLAY_NAME, fileNameWithExt)
          put(MediaStore.MediaColumns.TITLE, displayTitle)
          put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
          put(MediaStore.MediaColumns.RELATIVE_PATH, relMoviesPath)
          put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        insertedVidUri = resolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, vidValues)
        if (insertedVidUri != null) {
          resolver.openOutputStream(insertedVidUri, "w")?.use { outStream ->
            FileInputStream(sourceFile).use { ins ->
              val copyBuf = ByteArray(512 * 1024)
              var readN: Int
              while (ins.read(copyBuf).also { readN = it } != -1) {
                if (cancelledDownloads[taskId] == true) {
                  try { resolver.delete(insertedVidUri, null, null) } catch (_: Throwable) {}
                  return ""
                }
                outStream.write(copyBuf, 0, readN)
              }
            }
          }
          vidValues.clear()
          vidValues.put(MediaStore.MediaColumns.IS_PENDING, 0)
          resolver.update(insertedVidUri, vidValues, null, null)
          sourceFile.delete()
          return insertedVidUri.toString()
        }
      } catch (_: Throwable) {
        if (insertedVidUri != null) {
          try { resolver.delete(insertedVidUri, null, null) } catch (_: Throwable) {}
        }
      }
    } else {
      val pubDir = getPublicDownloadsDir() ?: getPublicMoviesDir()
      if (pubDir != null) {
        try {
          val pubFile = File(pubDir, "$safeBase.$ext")
          if (pubFile.exists()) pubFile.delete()
          FileInputStream(sourceFile).use { ins ->
            FileOutputStream(pubFile, false).use { fos ->
              val copyBuf = ByteArray(512 * 1024)
              var readN: Int
              while (ins.read(copyBuf).also { readN = it } != -1) {
                if (cancelledDownloads[taskId] == true) {
                  pubFile.delete()
                  return ""
                }
                fos.write(copyBuf, 0, readN)
              }
            }
          }
          sourceFile.delete()
          MediaScannerConnection.scanFile(
            reactApplicationContext,
            arrayOf(pubFile.absolutePath),
            arrayOf(mimeType),
            null
          )
          return pubFile.absolutePath
        } catch (_: Throwable) {}
      }
    }

    if (sourceFile.absolutePath != fallbackFile.absolutePath) {
      if (fallbackFile.exists()) fallbackFile.delete()
      sourceFile.renameTo(fallbackFile)
    }
    return fallbackFile.absolutePath
  }

  @ReactMethod
  fun getDownloadsDir(promise: Promise) {
    promise.resolve(getAppDownloadsDir().absolutePath)
  }

  @ReactMethod
  fun downloadEpisode(
    taskId: String,
    url: String,
    referer: String,
    fileName: String,
    isHls: Boolean,
    subtitleUrl: String,
    preferredHeight: Int,
    audioTrack: String,
    subtitleReferer: String,
    extraSubtitlesJson: String,
    promise: Promise
  ) {
    cancelledDownloads.remove(taskId)
    promise.resolve(true)

    downloadExecutor.execute {
      val dir = getAppDownloadsDir()
      val subsDir = getAppSubsDir()
      val safeBase = fileName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
      val partFile = File(dir, "$safeBase.part")
      val segDir = File(dir, ".seg_$safeBase")
      val displayTitle = safeBase.replace('_', ' ').take(48).ifBlank { "AniPlay Episode" }
      var subFilePath: String? = null
      var publicSubFilePath: String? = null
      var subtitlePathsJsonStr: String? = null
      activeDownloadSegDirs[taskId] = segDir
      activeDownloadProgress[taskId] = displayTitle to 0
      activeDownloadStage.remove(taskId)
      syncDownloadForegroundNotification(force = true)

      try {
        emitDownloadProgress(taskId, 0, "downloading")

        // Download all companion subtitle tracks (validated UTF-8 subtitles, proper referer + no-ref fallback)
        // AND publish a clean .srt sidecar to Download/AniPlay/<safeBase>.srt so MX Player auto-loads it.
        var primarySubBytes: ByteArray? = null
        val savedSubEntries = JSONArray()
        if (extraSubtitlesJson.isNotBlank()) {
          try {
            val arr = JSONArray(extraSubtitlesJson)
            for (i in 0 until arr.length()) {
              val obj = arr.optJSONObject(i) ?: continue
              val sUrl = obj.optString("url", "")
              if (sUrl.isBlank()) continue
              val sRef = obj.optString("referer", "")
              val sIdx = obj.optInt("idx", i)
              val subBytes = fetchSubtitleSafely(sUrl, sRef.ifBlank { subtitleReferer }, referer)
              if (subBytes != null && subBytes.isNotEmpty()) {
                val subFile = File(subsDir, "${safeBase}_sub$sIdx.vtt")
                subFile.writeBytes(subBytes)
                val absPath = subFile.absolutePath
                if (subFilePath == null) {
                  subFilePath = absPath
                  primarySubBytes = subBytes
                }
                savedSubEntries.put(JSONObject().put("idx", sIdx).put("localPath", absPath))
              }
            }
          } catch (_: Throwable) {}
        }
        if (subFilePath == null && subtitleUrl.isNotBlank()) {
          val subBytes = fetchSubtitleSafely(subtitleUrl, subtitleReferer, referer)
          if (subBytes != null && subBytes.isNotEmpty()) {
            val subFile = File(subsDir, "$safeBase.vtt")
            subFile.writeBytes(subBytes)
            subFilePath = subFile.absolutePath
            primarySubBytes = subBytes
            savedSubEntries.put(JSONObject().put("idx", 0).put("localPath", subFile.absolutePath))
          }
        }
        if (savedSubEntries.length() > 0) {
          subtitlePathsJsonStr = savedSubEntries.toString()
        }
        if (primarySubBytes != null) {
          val srtBytes = convertSubtitleBytesToSrt(primarySubBytes)
          publicSubFilePath = publishSubtitleToPublicDir(srtBytes, safeBase, displayTitle)
        }

        if (!isHls && !url.contains(".m3u8", ignoreCase = true)) {
          // Direct MP4 stream download via shared pooled OkHttp client with byte-range resume support
          val existingBytes = if (partFile.exists()) partFile.length() else 0L
          var appendMode = false
          var downloaded = existingBytes

          val reqBuilder = buildOkHttpRequest(url, referer).newBuilder()
          if (existingBytes > 0L) {
            reqBuilder.header("Range", "bytes=$existingBytes-")
          }

          val directClient = OkHttpClientProvider.getOkHttpClient().newBuilder()
            .connectTimeout(15000L, TimeUnit.MILLISECONDS)
            .readTimeout(30000L, TimeUnit.MILLISECONDS)
            .followRedirects(true)
            .followSslRedirects(true)
            .build()

          directClient.newCall(reqBuilder.build()).execute().use { response ->
            val code = response.code
            if (code == 416 && existingBytes > 0L) {
              partFile.delete()
              downloaded = 0L
              throw RuntimeException("Range invalid, please retry")
            }
            if (code >= 400) {
              throw RuntimeException("HTTP $code downloading episode")
            }
            appendMode = (code == 206 && existingBytes > 0L)
            if (!appendMode) {
              downloaded = 0L
            }
            val body = response.body ?: throw RuntimeException("Empty body downloading episode")
            val bodyLen = body.contentLength().coerceAtLeast(0L)
            val total = if (appendMode && bodyLen > 0L) existingBytes + bodyLen else bodyLen
            var lastPct = -1

            FileOutputStream(partFile, appendMode).use { fos ->
              body.byteStream().use { ins ->
                val buf = ByteArray(32768)
                var n: Int
                while (ins.read(buf).also { n = it } != -1) {
                  if (cancelledDownloads[taskId] == true) {
                    partFile.delete()
                    emitDownloadProgress(taskId, 0, "cancelled")
                    return@execute
                  }
                  fos.write(buf, 0, n)
                  downloaded += n
                  val pct = if (total > 0) ((downloaded * 96L) / total).toInt().coerceIn(0, 96) else 0
                  if (pct != lastPct) {
                    lastPct = pct
                    activeDownloadProgress[taskId] = displayTitle to pct
                    syncDownloadForegroundNotification(force = (pct >= 90))
                    emitDownloadProgress(taskId, pct, "downloading", null, subFilePath, downloaded, total, null, subtitlePathsJsonStr)
                  }
                }
              }
            }
            val stageMp4 = File(dir, "$safeBase.stage.mp4")
            if (stageMp4.exists()) stageMp4.delete()
            partFile.renameTo(stageMp4)
            val finalSize = stageMp4.length()
            activeDownloadProgress[taskId] = displayTitle to 97
            activeDownloadStage[taskId] = "Saving video..."
            syncDownloadForegroundNotification(force = true)
            emitDownloadProgress(taskId, 97, "downloading", null, subFilePath, finalSize, finalSize, null, subtitlePathsJsonStr, null, "Saving video...")
            val publishedPath = publishVideoToGallery(stageMp4, safeBase, "mp4", "video/mp4", displayTitle, taskId) { frac ->
              val p = (97 + (frac * 2f).toInt()).coerceIn(97, 99)
              activeDownloadProgress[taskId] = displayTitle to p
              activeDownloadStage[taskId] = "Saving video..."
              syncDownloadForegroundNotification(force = true)
              emitDownloadProgress(taskId, p, "downloading", null, subFilePath, finalSize, finalSize, null, subtitlePathsJsonStr, null, "Saving video...")
            }
            if (cancelledDownloads[taskId] == true || publishedPath.isBlank()) {
              emitDownloadProgress(taskId, 0, "cancelled")
              return@execute
            }
            emitDownloadProgress(
              taskId,
              100,
              "completed",
              publishedPath,
              subFilePath,
              finalSize,
              finalSize,
              null,
              subtitlePathsJsonStr,
              publicSubFilePath
            )
            return@execute
          }
        }

        // HLS m3u8 playlist download (supports master -> quality-matched video + #EXT-X-MEDIA:TYPE=AUDIO track,
        // parallel workers, AES-128 keys, MediaExtractor+MediaMuxer MP4 remuxing, and Gallery MediaStore export)
        var playlistUrl = url
        var playlistText = httpFetchBytesChecked(playlistUrl, referer, 15000, rejectHtml = true).toString(Charsets.UTF_8)
        var separateAudioPlaylistUrl: String? = null
        val wantDub = audioTrack.equals("dub", ignoreCase = true)

        if (playlistText.contains("#EXT-X-STREAM-INF")) {
          val masterUrl = playlistUrl
          val masterText = playlistText
          data class VariantCand(val url: String, val bw: Long, val height: Int, val audioGroupId: String?)
          val variants = mutableListOf<VariantCand>()
          val lines = masterText.lines()
          for (i in lines.indices) {
            val l = lines[i].trim()
            if (l.startsWith("#EXT-X-STREAM-INF")) {
              val bw = parseAttr(l, "BANDWIDTH")?.toLongOrNull() ?: 0L
              val resAttr = parseAttr(l, "RESOLUTION") ?: ""
              val h = Regex("""\d+x(\d+)""").find(resAttr)?.groupValues?.getOrNull(1)?.toIntOrNull() ?: 0
              val audioGrp = parseAttr(l, "AUDIO")
              var j = i + 1
              while (j < lines.size && (lines[j].isBlank() || lines[j].startsWith("#"))) j++
              if (j < lines.size) {
                variants.add(
                  VariantCand(
                    resolveRelativeUrl(masterUrl, lines[j].trim(), inheritQuery = true),
                    bw,
                    h,
                    audioGrp
                  )
                )
              }
            }
          }
          val chosenVariant = if (variants.isNotEmpty() && preferredHeight > 0) {
            val withHeight = variants.filter { it.height > 0 }
            if (withHeight.isNotEmpty()) {
              withHeight.minWithOrNull(
                compareBy<VariantCand> { abs(it.height - preferredHeight) }
                  .thenByDescending { it.height <= preferredHeight }
                  .thenByDescending { it.bw }
              )
            } else {
              variants.maxByOrNull { it.bw }
            }
          } else {
            variants.maxByOrNull { it.bw }
          }
          if (chosenVariant != null) {
            playlistUrl = chosenVariant.url
            playlistText = httpFetchBytesChecked(playlistUrl, referer, 15000, rejectHtml = true).toString(Charsets.UTF_8)
            separateAudioPlaylistUrl = pickSeparateAudioPlaylistUrl(
              masterUrl,
              masterText,
              chosenVariant.audioGroupId,
              wantDub
            )
          }
        }

        val parsedVideo = parseMediaPlaylist(playlistUrl, playlistText)
        if (parsedVideo.segments.isEmpty()) {
          throw RuntimeException("No segments found in HLS playlist")
        }

        var parsedAudio: ParsedHlsPlaylist? = null
        if (!separateAudioPlaylistUrl.isNullOrBlank()) {
          try {
            val audText = httpFetchBytesChecked(separateAudioPlaylistUrl, referer, 15000, rejectHtml = true).toString(Charsets.UTF_8)
            val pa = parseMediaPlaylist(separateAudioPlaylistUrl, audText)
            if (pa.segments.isNotEmpty()) {
              parsedAudio = pa
            }
          } catch (_: Throwable) {}
        }

        if (!segDir.exists()) segDir.mkdirs()

        var vidInitBytes: ByteArray? = null
        if (parsedVideo.initMapUrl != null) {
          val initFile = File(segDir, "vid_init.bin")
          vidInitBytes = if (initFile.exists() && initFile.length() > 0L) {
            initFile.readBytes()
          } else {
            val fetched = httpFetchBytesChecked(parsedVideo.initMapUrl, referer, 15000, rejectHtml = true)
            initFile.writeBytes(fetched)
            fetched
          }
        }

        var audInitBytes: ByteArray? = null
        if (parsedAudio?.initMapUrl != null) {
          val aInitFile = File(segDir, "aud_init.bin")
          audInitBytes = if (aInitFile.exists() && aInitFile.length() > 0L) {
            aInitFile.readBytes()
          } else {
            val fetched = httpFetchBytesChecked(parsedAudio.initMapUrl, referer, 15000, rejectHtml = true)
            aInitFile.writeBytes(fetched)
            fetched
          }
        }

        val keyCache = ConcurrentHashMap<String, ByteArray>()
        val doneSegCount = AtomicInteger(0)
        val totalAllSegments = parsedVideo.segments.size + (parsedAudio?.segments?.size ?: 0)
        val totalDownloaded = AtomicLong((vidInitBytes?.size ?: 0).toLong() + (audInitBytes?.size ?: 0).toLong())
        val progressLock = Any()
        val lastPctRef = AtomicInteger(-1)
        val segPool = Executors.newFixedThreadPool(minOf(3, maxOf(1, totalAllSegments)))

        try {
          downloadPlaylistSegmentsToDir(
            taskId, segDir, "vid", parsedVideo.segments, referer, keyCache, segPool,
            doneSegCount, totalAllSegments, totalDownloaded, progressLock, lastPctRef, displayTitle, subFilePath
          )
          if (parsedAudio != null && cancelledDownloads[taskId] != true) {
            downloadPlaylistSegmentsToDir(
              taskId, segDir, "aud", parsedAudio.segments, referer, keyCache, segPool,
              doneSegCount, totalAllSegments, totalDownloaded, progressLock, lastPctRef, displayTitle, subFilePath
            )
          }
        } finally {
          segPool.shutdownNow()
        }

        if (cancelledDownloads[taskId] == true) {
          partFile.delete()
          segDir.deleteRecursively()
          emitDownloadProgress(taskId, 0, "cancelled")
          return@execute
        }

        var lastStagePct = -1
        fun emitStage(pct: Int, stageLabel: String, bytesNow: Long = totalDownloaded.get()) {
          val clamped = pct.coerceIn(0, 99)
          if (clamped == lastStagePct && activeDownloadStage[taskId] == stageLabel) return
          lastStagePct = clamped
          activeDownloadProgress[taskId] = displayTitle to clamped
          activeDownloadStage[taskId] = stageLabel
          syncDownloadForegroundNotification(force = true)
          emitDownloadProgress(taskId, clamped, "downloading", null, subFilePath, bytesNow, 0L, null, subtitlePathsJsonStr, null, stageLabel)
        }

        var directMediaStoreUri: String? = null
        var directMediaStoreSize = 0L
        var remuxOk = false
        val detectedVideoDims = IntArray(2)
        val stageMp4File = File(dir, "$safeBase.mux.mp4")

        // Ultra-fast single-pass TS -> MP4 (no vid_raw.bin, no audio spill, no MediaExtractor Binder IPC,
        // 2MB buffered writes directly into Download/AniPlay/*.mp4 on Android 10+!)
        if (parsedVideo.initMapUrl == null && parsedAudio == null && cancelledDownloads[taskId] != true) {
          emitStage(90, "Saving video...")
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val resolver = reactApplicationContext.contentResolver
            val relDlPath = "${Environment.DIRECTORY_DOWNLOADS}/AniPlay"
            val fileNameWithExt = "$safeBase.mp4"
            try {
              resolver.delete(
                MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                "${MediaStore.MediaColumns.DISPLAY_NAME}=? AND ${MediaStore.MediaColumns.RELATIVE_PATH}=?",
                arrayOf(fileNameWithExt, "$relDlPath/")
              )
            } catch (_: Throwable) {}
            try {
              resolver.delete(
                MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
                "${MediaStore.MediaColumns.DISPLAY_NAME}=? AND ${MediaStore.MediaColumns.RELATIVE_PATH}=?",
                arrayOf(fileNameWithExt, "${Environment.DIRECTORY_MOVIES}/AniPlay/")
              )
            } catch (_: Throwable) {}

            var insertedUri: Uri? = null
            try {
              val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, fileNameWithExt)
                put(MediaStore.MediaColumns.TITLE, displayTitle)
                put(MediaStore.MediaColumns.MIME_TYPE, "video/mp4")
                put(MediaStore.MediaColumns.RELATIVE_PATH, relDlPath)
                put(MediaStore.MediaColumns.IS_PENDING, 1)
              }
              insertedUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
              if (insertedUri != null) {
                var writtenBytes = 0L
                val fdOk = resolver.openFileDescriptor(insertedUri, "rw")?.use { pfd ->
                  val ok = remuxTsSegmentsDirectWithMedia3(
                    segDir, "vid", parsedVideo.segments.size, pfd.fileDescriptor, null, taskId, detectedVideoDims
                  ) { frac ->
                    emitStage(90 + (frac * 9f).toInt().coerceIn(0, 9), "Saving video...")
                  }
                  if (ok) writtenBytes = pfd.statSize
                  ok
                } ?: false

                if (fdOk && cancelledDownloads[taskId] != true) {
                  values.clear()
                  values.put(MediaStore.MediaColumns.IS_PENDING, 0)
                  resolver.update(insertedUri, values, null, null)
                  if (writtenBytes <= 1024L) {
                    try {
                      resolver.query(insertedUri, arrayOf(MediaStore.MediaColumns.SIZE), null, null, null)?.use { c ->
                        if (c.moveToFirst()) {
                          val sIdx = c.getColumnIndex(MediaStore.MediaColumns.SIZE)
                          if (sIdx >= 0) writtenBytes = c.getLong(sIdx)
                        }
                      }
                    } catch (_: Throwable) {}
                  }
                  if (writtenBytes > 1024L) {
                    var scanPath: String? = null
                    try {
                      resolver.query(insertedUri, arrayOf(MediaStore.MediaColumns.DATA), null, null, null)?.use { c ->
                        if (c.moveToFirst()) {
                          val idx = c.getColumnIndex(MediaStore.MediaColumns.DATA)
                          if (idx >= 0) scanPath = c.getString(idx)
                        }
                      }
                    } catch (_: Throwable) {}
                    if (scanPath.isNullOrBlank()) {
                      val pubDir = getPublicDownloadsDir()
                      if (pubDir != null) scanPath = File(pubDir, fileNameWithExt).absolutePath
                    }
                    if (!scanPath.isNullOrBlank()) {
                      MediaScannerConnection.scanFile(
                        reactApplicationContext,
                        arrayOf(scanPath),
                        arrayOf("video/mp4"),
                        null
                      )
                    }
                    remuxOk = true
                    directMediaStoreUri = insertedUri.toString()
                    directMediaStoreSize = writtenBytes
                  } else {
                    try { resolver.delete(insertedUri, null, null) } catch (_: Throwable) {}
                  }
                } else {
                  try { resolver.delete(insertedUri, null, null) } catch (_: Throwable) {}
                }
              }
            } catch (_: Throwable) {
              if (insertedUri != null) {
                try { resolver.delete(insertedUri, null, null) } catch (_: Throwable) {}
              }
            }
          }

          if (!remuxOk && cancelledDownloads[taskId] != true) {
            remuxOk = remuxTsSegmentsDirectWithMedia3(
              segDir, "vid", parsedVideo.segments.size, null, stageMp4File, taskId, detectedVideoDims
            ) { frac ->
              emitStage(90 + (frac * 8f).toInt().coerceIn(0, 8), "Saving video...")
            }
          }
        }

        // Fallback path for fMP4 (initMapUrl != null), separate audio playlists, or exotic TS streams.
        // Always mux to app-private ext4/f2fs first (NEVER MediaMuxer straight onto FUSE MediaStore FD!).
        var vidRawFile: File? = null
        if (!remuxOk && cancelledDownloads[taskId] != true) {
          emitStage(90, "Merging segments...")
          val candidateVidRaw = File(segDir, "vid_raw.bin")
          if (!assembleSegmentsToRawFile(segDir, "vid", parsedVideo.segments.size, vidInitBytes, candidateVidRaw, taskId) { done, tot ->
              val p = 90 + ((done * 2) / tot.coerceAtLeast(1)).coerceIn(0, 2)
              emitStage(p, "Merging segments...")
            }
          ) {
            partFile.delete()
            segDir.deleteRecursively()
            emitDownloadProgress(taskId, 0, "cancelled")
            return@execute
          }
          vidRawFile = candidateVidRaw

          var audRawFile: File? = null
          if (parsedAudio != null) {
            val candidateAudRaw = File(segDir, "aud_raw.bin")
            if (!assembleSegmentsToRawFile(segDir, "aud", parsedAudio.segments.size, audInitBytes, candidateAudRaw, taskId)) {
              partFile.delete()
              segDir.deleteRecursively()
              emitDownloadProgress(taskId, 0, "cancelled")
              return@execute
            }
            audRawFile = candidateAudRaw
          }

          val expectedDurationUs = (parsedVideo.totalDurationSec * 1_000_000.0).toLong().coerceAtLeast(0L)
          emitStage(92, "Preparing audio...")
          remuxOk = remuxTracksToMp4(
            vidRawFile,
            audRawFile,
            stageMp4File,
            taskId,
            expectedDurationUs = expectedDurationUs,
            onAudioProgress = { frac ->
              emitStage(92 + (frac * 2f).toInt().coerceIn(0, 2), "Preparing audio...")
            },
            onProgress = { frac ->
              emitStage(94 + (frac * 4f).toInt().coerceIn(0, 4), "Saving video...")
            }
          )
        }

        if (cancelledDownloads[taskId] == true) {
          stageMp4File.delete()
          partFile.delete()
          segDir.deleteRecursively()
          emitDownloadProgress(taskId, 0, "cancelled")
          return@execute
        }

        val finalPlayableUri: String
        val finalSize: Long
        if (directMediaStoreUri != null) {
          segDir.deleteRecursively()
          finalSize = directMediaStoreSize
          finalPlayableUri = directMediaStoreUri
        } else if (remuxOk) {
          segDir.deleteRecursively()
          finalSize = stageMp4File.length()
          emitStage(98, "Saving video...", finalSize)
          finalPlayableUri = publishVideoToGallery(stageMp4File, safeBase, "mp4", "video/mp4", displayTitle, taskId) { frac ->
            emitStage(98 + (frac * 1f).toInt().coerceIn(0, 1), "Saving video...", finalSize)
          }
        } else {
          stageMp4File.delete()
          val fallbackExt = if (parsedVideo.initMapUrl != null) "mp4" else "ts"
          val fallbackMime = if (fallbackExt == "mp4") "video/mp4" else "video/mp2t"
          val stageFallback = File(dir, "$safeBase.fallback.$fallbackExt")
          if (stageFallback.exists()) stageFallback.delete()
          vidRawFile?.renameTo(stageFallback)
          segDir.deleteRecursively()
          finalSize = stageFallback.length()
          emitStage(98, "Saving video...", finalSize)
          finalPlayableUri = if (fallbackExt == "mp4") {
            publishVideoToGallery(stageFallback, safeBase, "mp4", fallbackMime, displayTitle, taskId)
          } else {
            val outTs = File(dir, "$safeBase.ts")
            if (outTs.exists()) outTs.delete()
            stageFallback.renameTo(outTs)
            outTs.absolutePath
          }
        }

        if (cancelledDownloads[taskId] == true || finalPlayableUri.isBlank()) {
          emitDownloadProgress(taskId, 0, "cancelled")
          return@execute
        }

        emitDownloadProgress(
          taskId,
          100,
          "completed",
          finalPlayableUri,
          subFilePath,
          finalSize,
          finalSize,
          null,
          subtitlePathsJsonStr,
          publicSubFilePath,
          null,
          detectedVideoDims[0],
          detectedVideoDims[1]
        )
      } catch (t: Throwable) {
        val msg = t.cause?.message ?: t.message ?: "Download failed"
        if (cancelledDownloads[taskId] == true) {
          partFile.delete()
          segDir.deleteRecursively()
          emitDownloadProgress(taskId, 0, "cancelled")
        } else {
          // Retain segDir checkpoint files on transient HLS errors so Retry resumes already-fetched segments
          if (!isHls && !url.contains(".m3u8", ignoreCase = true)) {
            // Keep partFile for HTTP 206 resume
          } else {
            partFile.delete()
          }
          emitDownloadProgress(taskId, 0, "error", null, null, 0L, 0L, msg)
        }
      } finally {
        activeDownloadProgress.remove(taskId)
        activeDownloadStage.remove(taskId)
        activeDownloadSegDirs.remove(taskId)
        syncDownloadForegroundNotification(force = true)
      }
    }
  }

  @ReactMethod
  fun cancelDownload(taskId: String, promise: Promise) {
    cancelledDownloads[taskId] = true
    activeDownloadProgress.remove(taskId)
    activeDownloadStage.remove(taskId)
    syncDownloadForegroundNotification(force = true)
    ioExecutor.execute {
      activeDownloadSegDirs.remove(taskId)?.let { dir ->
        try { dir.deleteRecursively() } catch (_: Throwable) {}
      }
    }
    promise.resolve(true)
  }

  @ReactMethod
  fun deleteLocalFile(filePath: String, promise: Promise) {
    ioExecutor.execute {
      try {
        if (filePath.startsWith("content://")) {
          val deletedRows = reactApplicationContext.contentResolver.delete(Uri.parse(filePath), null, null)
          promise.resolve(deletedRows > 0)
          return@execute
        }
        val clean = filePath.removePrefix("file://")
        val target = File(clean).canonicalFile
        val appDir = getAppDownloadsDir().canonicalFile
        val pubMoviesDir = getPublicMoviesDir()?.canonicalFile
        val pubDlDir = getPublicDownloadsDir()?.canonicalFile
        val inAllowedDir = target.path.startsWith(appDir.path) ||
          (pubMoviesDir != null && target.path.startsWith(pubMoviesDir.path)) ||
          (pubDlDir != null && target.path.startsWith(pubDlDir.path))
        val deleted = if (inAllowedDir && target.exists()) {
          target.delete()
        } else {
          false
        }
        promise.resolve(deleted)
      } catch (_: Throwable) {
        promise.resolve(false)
      }
    }
  }

  @ReactMethod
  fun fileExists(filePath: String, promise: Promise) {
    try {
      if (filePath.startsWith("content://")) {
        val uri = Uri.parse(filePath)
        var exists = false
        try {
          reactApplicationContext.contentResolver.query(
            uri,
            arrayOf(MediaStore.MediaColumns.SIZE),
            null,
            null,
            null
          )?.use { cursor ->
            if (cursor.moveToFirst()) {
              val sizeIdx = cursor.getColumnIndex(MediaStore.MediaColumns.SIZE)
              val sz = if (sizeIdx >= 0) cursor.getLong(sizeIdx) else 1L
              exists = sz > 0L
            }
          }
        } catch (_: Throwable) {
          exists = try {
            reactApplicationContext.contentResolver.openAssetFileDescriptor(uri, "r")?.use { afd ->
              afd.length != 0L
            } ?: false
          } catch (_: Throwable) {
            false
          }
        }
        promise.resolve(exists)
        return
      }
      val f = File(filePath.removePrefix("file://"))
      promise.resolve(f.exists() && f.length() > 0L)
    } catch (_: Throwable) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun readTextFile(filePath: String, promise: Promise) {
    ioExecutor.execute {
      try {
        val f = File(filePath.removePrefix("file://"))
        if (!f.exists()) {
          promise.resolve("")
          return@execute
        }
        promise.resolve(f.readText(Charsets.UTF_8))
      } catch (t: Throwable) {
        promise.reject("READ_ERROR", t.message ?: "Read failed", t)
      }
    }
  }

  @ReactMethod
  fun pickAvatarImage(promise: Promise) {
    mainHandler.post {
      try {
        val activity = reactApplicationContext.currentActivity
        if (activity == null) {
          promise.reject("NO_ACTIVITY", "Current activity unavailable")
          return@post
        }
        avatarPickerPromise?.resolve(null)
        avatarPickerPromise = promise

        val launched = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          try {
            val pickerIntent = Intent(MediaStore.ACTION_PICK_IMAGES).apply {
              type = "image/*"
              addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            activity.startActivityForResult(pickerIntent, AVATAR_PICK_REQUEST_CODE)
            true
          } catch (_: Throwable) {
            false
          }
        } else {
          false
        }

        if (!launched) {
          val getContent = Intent(Intent.ACTION_GET_CONTENT).apply {
            type = "image/*"
            addCategory(Intent.CATEGORY_OPENABLE)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
          }
          try {
            activity.startActivityForResult(getContent, AVATAR_PICK_REQUEST_CODE)
          } catch (_: Throwable) {
            val mediaPick = Intent(Intent.ACTION_PICK, MediaStore.Images.Media.EXTERNAL_CONTENT_URI).apply {
              type = "image/*"
              addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            activity.startActivityForResult(mediaPick, AVATAR_PICK_REQUEST_CODE)
          }
        }
      } catch (t: Throwable) {
        avatarPickerPromise = null
        promise.reject("AVATAR_PICK_ERROR", t.message ?: "Failed to open gallery", t)
      }
    }
  }

  @ReactMethod
  fun writeTextFile(fileName: String, content: String, promise: Promise) {
    ioExecutor.execute {
      try {
        val safeName = fileName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
        val file = File(getAppDownloadsDir(), safeName)
        file.writeText(content, Charsets.UTF_8)
        promise.resolve(file.absolutePath)
      } catch (t: Throwable) {
        promise.reject("WRITE_ERROR", t.message ?: "Write failed", t)
      }
    }
  }

  /**
   * Offloads MegaPlay AES-256-CBC stream payload decryption from Hermes JS thread to ioExecutor.
   */
  @ReactMethod
  fun decryptMegaPlay(encStr: String, promise: Promise) {
    ioExecutor.execute {
      try {
        if (encStr.isBlank()) {
          promise.resolve(null)
          return@execute
        }
        val keyBytes = ByteArray(32)
        val rawKey = "i?LMTAx0Q6,:}50U".toByteArray(Charsets.ISO_8859_1)
        System.arraycopy(rawKey, 0, keyBytes, 0, minOf(rawKey.size, 32))

        val ivBytes = ByteArray(16)
        val rawIv = "W0;27ToaUpl_P%'c".toByteArray(Charsets.ISO_8859_1)
        System.arraycopy(rawIv, 0, ivBytes, 0, minOf(rawIv.size, 16))

        var b64 = encStr.replace('-', '+').replace('_', '/')
        val rem = b64.length % 4
        if (rem != 0) {
          b64 += "=".repeat(4 - rem)
        }
        val cipherBytes = Base64.decode(b64, Base64.DEFAULT)
        val cipher = Cipher.getInstance("AES/CBC/PKCS5Padding")
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(keyBytes, "AES"), IvParameterSpec(ivBytes))
        val plain = cipher.doFinal(cipherBytes).toString(Charsets.UTF_8)
        promise.resolve(if (plain.isNotEmpty()) plain else null)
      } catch (_: Throwable) {
        promise.resolve(null)
      }
    }
  }

  /**
   * Offloads MegaPlay HMAC-SHA256 CDN token signing from Hermes JS thread to ioExecutor.
   */
  @ReactMethod
  fun signMegaPlayToken(m3u8Url: String, promise: Promise) {
    ioExecutor.execute {
      try {
        if (m3u8Url.isBlank() || Regex("[?&]token=").containsMatchIn(m3u8Url)) {
          promise.resolve(m3u8Url)
          return@execute
        }
        val match = Regex("/([a-f0-9]{32})/([a-f0-9]{32})/", RegexOption.IGNORE_CASE).find(m3u8Url)
        if (match == null) {
          promise.resolve(m3u8Url)
          return@execute
        }
        val pathKey = "${match.groupValues[1].lowercase()}/${match.groupValues[2].lowercase()}"
        val expiry = (System.currentTimeMillis() / 1000L) + 7200L
        val payloadStr = "$expiry|$pathKey"
        val payloadBytes = payloadStr.toByteArray(Charsets.UTF_8)

        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec("MpCdnT0k3n!9f2K#xQ7vL5mR8wN1pY4s".toByteArray(Charsets.UTF_8), "HmacSHA256"))
        val sigBytes = mac.doFinal(payloadBytes)

        val b64Flags = Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP
        val payloadB64 = Base64.encodeToString(payloadBytes, b64Flags)
        val sigB64 = Base64.encodeToString(sigBytes, b64Flags)
        val token = "$payloadB64.$sigB64"
        val sep = if (m3u8Url.contains("?")) "&" else "?"
        promise.resolve("$m3u8Url${sep}token=$token")
      } catch (_: Throwable) {
        promise.resolve(m3u8Url)
      }
    }
  }

  /**
   * Big-company cold-start warmup pass: compiles RenderThread HWUI Skia shaders (round-rect, gradient,
   * alpha), ART animation classes, CookieManager, and Media3/MediaCodec codec tables off the critical
   * user-interaction path so first-time popups, sheets, and player opens never drop Frame-0 shaders.
   */
  @ReactMethod
  fun warmUpPipeline(promise: Promise) {
    if (!pipelineWarmed.compareAndSet(false, true)) {
      promise.resolve(true)
      return
    }
    ioExecutor.execute {
      try {
        try {
          CookieManager.getInstance()
        } catch (_: Throwable) {}
        try {
          audioManager
        } catch (_: Throwable) {}
        try {
          getActiveVibrator()
          isSystemHapticsEnabled()
        } catch (_: Throwable) {}
        try {
          // Pre-scan hardware video/audio decoders off main thread before first AniNativePlayer mount
          android.media.MediaCodecList(android.media.MediaCodecList.REGULAR_CODECS).codecInfos
        } catch (_: Throwable) {}
        try {
          val exoClasses = arrayOf(
            "androidx.media3.exoplayer.ExoPlayer",
            "androidx.media3.exoplayer.hls.HlsMediaSource",
            "androidx.media3.exoplayer.trackselection.DefaultTrackSelector",
            "expo.modules.video.player.VideoPlayer"
          )
          for (cls in exoClasses) {
            try { Class.forName(cls) } catch (_: Throwable) {}
          }
        } catch (_: Throwable) {}
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          try {
            val ir = android.media.ImageReader.newInstance(32, 32, android.graphics.PixelFormat.RGBA_8888, 1)
            val renderer = android.graphics.HardwareRenderer()
            val node = android.graphics.RenderNode("aniplay_shader_warmup")
            node.setPosition(0, 0, 32, 32)
            val canvas = node.beginRecording(32, 32)
            val p = Paint(Paint.ANTI_ALIAS_FLAG).apply {
              shader = android.graphics.LinearGradient(
                0f, 0f, 32f, 32f,
                Color.argb(220, 108, 99, 255),
                Color.argb(180, 236, 72, 153),
                android.graphics.Shader.TileMode.CLAMP
              )
            }
            canvas.drawRoundRect(2f, 2f, 30f, 30f, 10f, 10f, p)
            p.shader = null
            p.color = Color.argb(140, 0, 0, 0)
            canvas.drawCircle(16f, 16f, 8f, p)
            node.endRecording()
            renderer.setSurface(ir.surface)
            renderer.setContentRoot(node)
            renderer.createRenderRequest().setWaitForPresent(false).syncAndDraw()
            renderer.destroy()
            node.discardDisplayList()
            ir.close()
          } catch (_: Throwable) {}
        }
      } finally {
        try {
          nativePinProcessHotThreads()
        } catch (_: Throwable) {}
        mainHandler.post {
          applyCurrentThreadPerformanceProfile(Process.THREAD_PRIORITY_DISPLAY, includeMidCores = true)
          promise.resolve(true)
        }
      }
    }
  }

  @ReactMethod
  fun prepareTabTransition(durationMs: Int) {
    mainHandler.post {
      try {
        AniPlayScopedBlurView.invalidateAllImmediate()
      } catch (_: Throwable) {}
    }
  }

  @ReactMethod
  fun prepareScreenTransition(isClosing: Boolean) {
    try {
      (reactApplicationContext.currentActivity as? MainActivity)?.prepareTransitionLayers(isClosing)
    } catch (_: Throwable) {}
  }

  @ReactMethod
  fun endScreenTransition() {
    try {
      (reactApplicationContext.currentActivity as? MainActivity)?.clearTransitionLayers()
    } catch (_: Throwable) {}
  }

  private external fun nativeInstallJsi(runtimePtr: Long, kvFilePath: String): Boolean
  private external fun nativePinCurrentThreadToBigCores(includeMidCores: Boolean): Boolean
  private external fun nativeGetCpuTopologySummary(): String
  private external fun nativePinProcessHotThreads(): Int

  private fun applyCurrentThreadPerformanceProfile(
    targetPriority: Int,
    includeMidCores: Boolean = true,
  ): Boolean {
    try {
      Process.setThreadPriority(targetPriority)
    } catch (_: Throwable) {}
    return try {
      nativePinCurrentThreadToBigCores(includeMidCores)
    } catch (_: Throwable) {
      false
    }
  }

  /**
   * Best-effort YouTube-style thread scheduling: keeps JS and Main UI threads scheduled on
   * big/mid performance cores and background IO/downloads on lower-priority efficiency queues.
   */
  @ReactMethod
  fun configureThreadAffinity(promise: Promise) {
    val jsPinned = applyCurrentThreadPerformanceProfile(
      Process.THREAD_PRIORITY_MORE_FAVORABLE,
      includeMidCores = true,
    )
    mainHandler.post {
      applyCurrentThreadPerformanceProfile(Process.THREAD_PRIORITY_DISPLAY, includeMidCores = true)
    }
    val hotPinned = try {
      nativePinProcessHotThreads()
    } catch (_: Throwable) {
      0
    }
    val topology = try {
      nativeGetCpuTopologySummary()
    } catch (_: Throwable) {
      "unavailable"
    }
    val res = Arguments.createMap().apply {
      putBoolean("jsPinned", jsPinned)
      putInt("hotPinned", hotPinned)
      putString("topology", topology)
    }
    promise.resolve(res)
  }

  /**
   * Re-scans `/proc/self/task/<tid>/comm` after player start to pin ExoPlayer/MediaCodec
   * and RenderThread workers onto big/mid performance cores cleanly.
   */
  @ReactMethod
  fun pinPlaybackThreads() {
    ioExecutor.execute {
      try {
        nativePinProcessHotThreads()
      } catch (_: Throwable) {}
    }
  }

  /**
   * Warms the next-episode HLS master playlist, primary variant playlist, and first segment
   * range off the JS thread via OkHttp + shared HTTP cache so episode transitions start fast.
   */
  @ReactMethod
  fun prewarmStreamUrl(
    videoUrl: String,
    referer: String?,
    origin: String?,
    userAgent: String?,
  ) {
    if (!videoUrl.startsWith("http://") && !videoUrl.startsWith("https://")) return
    val now = SystemClock.uptimeMillis()
    val prev = prewarmedStreamUrls[videoUrl]
    if (prev != null && now - prev < 180_000L) return
    if (prewarmedStreamUrls.size >= 32) {
      prewarmedStreamUrls.clear()
    }
    prewarmedStreamUrls[videoUrl] = now

    try {
      expo.modules.video.ExpoVideoHlsPrefetcher.prewarmStream(
        videoUrl,
        referer,
        origin,
        userAgent,
      )
    } catch (_: Throwable) {}
  }

  /**
   * Synchronizes the JS PlaybackBandwidthGate Red/Green zone into ExoVideoHlsPrefetcher so
   * speculative i+1 segment fetches yield 100% of cellular bandwidth while live buffer < 12s.
   */
  @ReactMethod
  fun setBackgroundPrefetchAllowed(allowed: Boolean) {
    try {
      expo.modules.video.ExpoVideoHlsPrefetcher.allowBackgroundPrefetch = allowed
    } catch (_: Throwable) {}
  }

  /**
   * Registers an alternate CDN master stream for segment-level standby chunk stitching
   * if the active CDN hits a transient timeout / 5xx on aligned HLS playlists.
   */
  @ReactMethod
  fun setStandbyStream(primaryUrl: String?, standbyUrl: String?, referer: String?) {
    try {
      expo.modules.video.ExpoVideoHlsPrefetcher.setStandbyStream(primaryUrl, standbyUrl, referer)
    } catch (_: Throwable) {}
  }

  /**
   * Controls automatic Cronet (HTTP/3 QUIC + BoringSSL) fallback on TLS/transport errors.
   */
  @ReactMethod
  fun setCronetFallbackEnabled(enabled: Boolean) {
    try {
      expo.modules.video.ExpoVideoHlsPrefetcher.cronetFallbackEnabled = enabled
    } catch (_: Throwable) {}
  }

  @ReactMethod(isBlockingSynchronousMethod = true)
  fun isCronetAvailable(): Boolean {
    return try {
      expo.modules.video.ExpoVideoHlsPrefetcher.isCronetReady()
    } catch (_: Throwable) {
      false
    }
  }

  @ReactMethod
  fun enqueueSyncOutbox(
    supabaseUrl: String,
    anonKey: String,
    accessToken: String,
    userId: String,
    animeId: String,
    op: String,
    payloadJson: String?,
  ) {
    ioExecutor.execute {
      try {
        AniPlaySyncOutbox.enqueue(
          reactApplicationContext,
          supabaseUrl,
          anonKey,
          accessToken,
          userId,
          animeId,
          op,
          payloadJson,
        )
      } catch (_: Throwable) {}
    }
  }

  @ReactMethod
  fun getPendingSyncOutbox(promise: Promise) {
    ioExecutor.execute {
      try {
        promise.resolve(AniPlaySyncOutbox.getPendingJson(reactApplicationContext))
      } catch (_: Throwable) {
        promise.resolve("[]")
      }
    }
  }

  @ReactMethod
  fun clearSyncOutboxKeys(keys: ReadableArray, promise: Promise) {
    ioExecutor.execute {
      try {
        val list = ArrayList<String>(keys.size())
        for (i in 0 until keys.size()) {
          val k = keys.getString(i)
          if (!k.isNullOrBlank()) list.add(k)
        }
        AniPlaySyncOutbox.clearKeys(reactApplicationContext, list)
      } catch (_: Throwable) {}
      promise.resolve(true)
    }
  }

  @ReactMethod
  fun clearSyncOutbox() {
    ioExecutor.execute {
      try {
        AniPlaySyncOutbox.clearAll(reactApplicationContext)
      } catch (_: Throwable) {}
    }
  }

  @ReactMethod
  fun beginLaunchSignature() {
    try {
      MainActivity.signatureRevealListener = {
        sendEvent("aniplayLaunchReveal", Arguments.createMap())
      }
      (reactApplicationContext.currentActivity as? MainActivity)?.beginSignatureLaunch()
    } catch (_: Throwable) {}
  }

  @ReactMethod
  fun markLaunchAppReady() {
    try {
      (reactApplicationContext.currentActivity as? MainActivity)?.markSignatureAppReady()
    } catch (_: Throwable) {}
  }

  @ReactMethod(isBlockingSynchronousMethod = true)
  fun isNativeLaunchSignatureActive(): Boolean {
    return MainActivity.isSignatureIntroActive
  }

  /**
   * Synchronously installs the C++ JSI native computation & storage engine (`__AniPlayCppEngine`)
   * directly onto the active Hermes JSI runtime without bridge hops.
   */
  @ReactMethod(isBlockingSynchronousMethod = true)
  fun installCppEngine(): Boolean {
    return try {
      val ptr = reactApplicationContext.javaScriptContextHolder?.get() ?: 0L
      if (ptr == 0L) return false
      val kvFile = File(reactApplicationContext.filesDir, "aniplay_kv.bin")
      val ok = nativeInstallJsi(ptr, kvFile.absolutePath)
      if (ok) {
        applyCurrentThreadPerformanceProfile(Process.THREAD_PRIORITY_MORE_FAVORABLE, includeMidCores = true)
        mainHandler.post {
          applyCurrentThreadPerformanceProfile(Process.THREAD_PRIORITY_DISPLAY, includeMidCores = true)
        }
      }
      ok
    } catch (_: Throwable) {
      false
    }
  }

  // ── In-App GitHub Release Self-Updater (matching com.aniplay.aniplay) ─────

  private val activeUpdateDownload = AtomicBoolean(false)

  private fun canInstallPackagesInternal(): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      try {
        reactApplicationContext.packageManager.canRequestPackageInstalls()
      } catch (_: Throwable) {
        false
      }
    } else {
      true
    }
  }

  private fun launchApkInstallerIntent(apkFile: File): Boolean {
    return try {
      val ctx = reactApplicationContext
      val apkUri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", apkFile)
      val intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(apkUri, "application/vnd.android.package-archive")
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      ctx.startActivity(intent)
      true
    } catch (_: Throwable) {
      false
    }
  }

  @ReactMethod
  fun getAppVersion(promise: Promise) {
    try {
      val ctx = reactApplicationContext
      val pm = ctx.packageManager
      val pInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        pm.getPackageInfo(ctx.packageName, android.content.pm.PackageManager.PackageInfoFlags.of(0))
      } else {
        @Suppress("DEPRECATION")
        pm.getPackageInfo(ctx.packageName, 0)
      }
      val res = Arguments.createMap().apply {
        putString("versionName", pInfo.versionName ?: "5.0.0")
        putInt("versionCode", PackageInfoCompat.getLongVersionCode(pInfo).toInt())
        putString("packageName", ctx.packageName)
      }
      promise.resolve(res)
    } catch (t: Throwable) {
      promise.reject("VERSION_ERROR", t.message ?: "Failed to read package version", t)
    }
  }

  @ReactMethod(isBlockingSynchronousMethod = true)
  fun isAdminBuild(): Boolean = BuildConfig.IS_ADMIN_APP

  @ReactMethod(isBlockingSynchronousMethod = true)
  fun getAdminApiKey(): String = if (BuildConfig.IS_ADMIN_APP) BuildConfig.ADMIN_API_KEY else ""

  @ReactMethod(isBlockingSynchronousMethod = true)
  fun getDeviceInfoSummary(): String {
    return try {
      val manu = Build.MANUFACTURER?.trim()?.replaceFirstChar { it.uppercase() } ?: "Android"
      val model = Build.MODEL?.trim() ?: "Device"
      val fullModel = if (model.lowercase().startsWith(manu.lowercase())) model else "$manu $model"
      "$fullModel · Android ${Build.VERSION.RELEASE} (SDK ${Build.VERSION.SDK_INT})"
    } catch (_: Throwable) {
      "Android Device"
    }
  }

  @ReactMethod
  fun configureAdminMonitor(config: ReadableMap, promise: Promise) {
    if (!BuildConfig.IS_ADMIN_APP) {
      promise.resolve(false)
      return
    }
    ioExecutor.execute {
      try {
        val enabled = if (config.hasKey("enabled")) config.getBoolean("enabled") else true
        val fgService = if (config.hasKey("foregroundService")) config.getBoolean("foregroundService") else true
        val intervalSec = if (config.hasKey("intervalSec")) config.getInt("intervalSec") else 12
        val lastEventId = if (config.hasKey("lastSeenEventId")) config.getInt("lastSeenEventId") else 0
        val baseUrl = if (config.hasKey("baseUrl")) config.getString("baseUrl") else null
        val types = if (config.hasKey("enabledTypes")) AniPlayAdminMonitor.readableArrayToList(config.getArray("enabledTypes")) else null
        AniPlayAdminMonitor.configure(
          context = reactApplicationContext,
          enabled = enabled,
          foregroundService = fgService,
          intervalSec = intervalSec,
          lastEventId = lastEventId,
          enabledTypes = types,
          baseUrl = baseUrl,
        )
        promise.resolve(AniPlayAdminMonitor.getStatusMap(reactApplicationContext))
      } catch (t: Throwable) {
        promise.reject("ADMIN_CFG_ERROR", t.message ?: "Failed to configure admin monitor", t)
      }
    }
  }

  @ReactMethod
  fun getAdminMonitorStatus(promise: Promise) {
    promise.resolve(AniPlayAdminMonitor.getStatusMap(reactApplicationContext))
  }

  @ReactMethod
  fun pollAdminEventsNow(promise: Promise) {
    if (!BuildConfig.IS_ADMIN_APP) {
      promise.resolve(0)
      return
    }
    ioExecutor.execute {
      try {
        val count = AniPlayAdminMonitor.pollOnceBlocking(reactApplicationContext)
        promise.resolve(count)
      } catch (t: Throwable) {
        promise.reject("ADMIN_POLL_ERROR", t.message ?: "Poll failed", t)
      }
    }
  }

  @ReactMethod
  fun showAdminNotification(
    title: String,
    body: String,
    eventId: Int,
    category: String,
    ticketId: Int,
    animeId: String?,
    promise: Promise,
  ) {
    if (!BuildConfig.IS_ADMIN_APP) {
      promise.resolve(false)
      return
    }
    try {
      AniPlayAdminMonitor.postAdminAlertNotification(
        context = reactApplicationContext,
        title = title,
        body = body,
        eventId = eventId,
        eventType = category,
        ticketId = ticketId,
        animeId = animeId,
      )
      promise.resolve(true)
    } catch (t: Throwable) {
      promise.reject("ADMIN_NOTIF_ERROR", t.message ?: "Notification failed", t)
    }
  }

  @ReactMethod
  fun consumePendingAdminLaunchIntent(promise: Promise) {
    promise.resolve(AniPlayAdminMonitor.consumePendingLaunchPayload())
  }

  @ReactMethod
  fun checkInstallPermission(promise: Promise) {
    promise.resolve(canInstallPackagesInternal())
  }

  @ReactMethod
  fun requestInstallPermission(promise: Promise) {
    mainHandler.post {
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          val ctx = reactApplicationContext
          val intent = Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:${ctx.packageName}")
          ).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          }
          ctx.startActivity(intent)
        }
        promise.resolve(true)
      } catch (t: Throwable) {
        promise.reject("INSTALL_PERM_ERROR", t.message ?: "Failed to open install permission settings", t)
      }
    }
  }

  @ReactMethod
  fun openExternalUrl(url: String, promise: Promise) {
    if (url.isBlank()) {
      promise.reject("INVALID_URL", "URL is required")
      return
    }
    mainHandler.post {
      try {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        reactApplicationContext.startActivity(intent)
        promise.resolve(true)
      } catch (t: Throwable) {
        promise.reject("OPEN_URL_ERROR", t.message ?: "Failed to open URL", t)
      }
    }
  }

  @ReactMethod
  fun installCachedUpdate(promise: Promise) {
    val apkFile = File(reactApplicationContext.cacheDir, "aniplay-update.apk")
    if (!apkFile.exists() || apkFile.length() < 512_000L) {
      promise.resolve(false)
      return
    }
    if (!canInstallPackagesInternal()) {
      promise.resolve(false)
      return
    }
    mainHandler.post {
      promise.resolve(launchApkInstallerIntent(apkFile))
    }
  }

  @ReactMethod
  fun downloadAndInstallUpdate(url: String, promise: Promise) {
    if (url.isBlank()) {
      promise.reject("INVALID_URL", "Update APK URL is required")
      return
    }
    if (!activeUpdateDownload.compareAndSet(false, true)) {
      promise.reject("UPDATE_IN_PROGRESS", "An update download is already in progress")
      return
    }

    downloadExecutor.execute {
      val cacheDir = reactApplicationContext.cacheDir
      val partFile = File(cacheDir, "aniplay-update.apk.part")
      val outFile = File(cacheDir, "aniplay-update.apk")
      var response: okhttp3.Response? = null
      try {
        if (partFile.exists()) partFile.delete()
        if (outFile.exists()) outFile.delete()

        val client = OkHttpClientProvider.getOkHttpClient().newBuilder()
          .connectTimeout(20_000L, TimeUnit.MILLISECONDS)
          .readTimeout(45_000L, TimeUnit.MILLISECONDS)
          .followRedirects(true)
          .followSslRedirects(true)
          .build()

        val req = Request.Builder()
          .url(url)
          .header("User-Agent", UA_MOBILE)
          .header("Accept", "application/vnd.android.package-archive,application/octet-stream,*/*")
          .build()

        response = client.newCall(req).execute()
        if (!response.isSuccessful) {
          throw RuntimeException("HTTP ${response.code} downloading update APK")
        }
        val body = response.body ?: throw RuntimeException("Empty update APK response body")
        val totalBytes = body.contentLength().coerceAtLeast(0L)
        var receivedBytes = 0L
        var lastPct = -1
        var lastEmitAt = 0L
        val buf = ByteArray(32768)
        val header = ByteArray(4)
        var headerLen = 0

        BufferedInputStream(body.byteStream(), 32768).use { ins ->
          FileOutputStream(partFile, false).use { fos ->
            var n: Int
            while (ins.read(buf).also { n = it } != -1) {
              if (headerLen < 4) {
                val take = minOf(n, 4 - headerLen)
                System.arraycopy(buf, 0, header, headerLen, take)
                headerLen += take
                if (headerLen >= 2 && (header[0] != 0x50.toByte() || header[1] != 0x4B.toByte())) {
                  throw RuntimeException("Invalid APK file received (not a valid package archive)")
                }
              }
              fos.write(buf, 0, n)
              receivedBytes += n
              val now = SystemClock.uptimeMillis()
              val pct = if (totalBytes > 0L) {
                ((receivedBytes * 100L) / totalBytes).toInt().coerceIn(0, 100)
              } else {
                0
              }
              if (pct != lastPct && (now - lastEmitAt >= 120L || pct == 100)) {
                lastPct = pct
                lastEmitAt = now
                val evt = Arguments.createMap().apply {
                  putInt("progress", pct)
                  putDouble("receivedBytes", receivedBytes.toDouble())
                  putDouble("totalBytes", totalBytes.toDouble())
                }
                sendEvent("apkUpdateProgress", evt)
              }
            }
          }
        }

        if (receivedBytes < 1_000_000L || !partFile.exists()) {
          throw RuntimeException("Downloaded APK appears incomplete (${receivedBytes} bytes)")
        }
        if (outFile.exists()) outFile.delete()
        if (!partFile.renameTo(outFile)) {
          throw RuntimeException("Failed to stage update APK for installation")
        }

        val canInstall = canInstallPackagesInternal()
        val installedStarted = if (canInstall) launchApkInstallerIntent(outFile) else false

        val completeMap = Arguments.createMap().apply {
          putString("status", if (installedStarted) "installing" else "needs_permission")
          putString("filePath", outFile.absolutePath)
          putDouble("fileLength", receivedBytes.toDouble())
          putBoolean("needsInstallPermission", !installedStarted)
        }
        sendEvent("apkUpdateComplete", completeMap)

        val resolveMap = Arguments.createMap().apply {
          putString("status", if (installedStarted) "installing" else "needs_permission")
          putString("filePath", outFile.absolutePath)
          putDouble("fileLength", receivedBytes.toDouble())
          putBoolean("needsInstallPermission", !installedStarted)
        }
        promise.resolve(resolveMap)
      } catch (t: Throwable) {
        if (partFile.exists()) partFile.delete()
        val msg = t.cause?.message ?: t.message ?: "Failed to download update"
        val errMap = Arguments.createMap().apply {
          putString("error", msg)
        }
        sendEvent("apkUpdateError", errMap)
        promise.reject("UPDATE_DOWNLOAD_ERROR", msg, t)
      } finally {
        try { response?.close() } catch (_: Throwable) {}
        activeUpdateDownload.set(false)
      }
    }
  }

  /**
   * One-time read of legacy Capacitor v1.x/v2.x storage (`CapacitorStorage` SharedPreferences
   * + Chromium WebView `localStorage` at https://localhost and http://localhost).
   * Fresh installs have no WebView database or Capacitor prefs and return immediately in <1ms
   * without instantiating any WebView.
   */
  @ReactMethod
  fun readLegacyCapacitorStorage(promise: Promise) {
    ioExecutor.execute {
      try {
        val prefsMap = HashMap<String, String>()
        try {
          val prefs = reactApplicationContext.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE)
          val all = prefs?.all
          if (all != null) {
            for ((k, rawVal) in all) {
              if (k.isNullOrBlank() || rawVal == null) continue
              val strVal = when (rawVal) {
                is String -> rawVal
                is Boolean -> rawVal.toString()
                is Number -> rawVal.toString()
                else -> null
              }
              if (strVal != null) {
                prefsMap[k] = strVal
              }
            }
          }
        } catch (_: Throwable) {}

        val dataDir = reactApplicationContext.applicationInfo?.dataDir?.let { File(it) }
          ?: reactApplicationContext.filesDir?.parentFile
        val webViewDir = if (dataDir != null) File(dataDir, "app_webview") else null
        val hasWebStorage = webViewDir != null && (
          File(webViewDir, "Default/Local Storage").exists() ||
          File(webViewDir, "Local Storage").exists()
        )

        if (!hasWebStorage) {
          val result = Arguments.createMap().apply {
            putBoolean("found", prefsMap.isNotEmpty())
            putMap("preferences", Arguments.createMap().apply {
              for ((k, v) in prefsMap) putString(k, v)
            })
            putMap("localStorage", Arguments.createMap())
          }
          promise.resolve(result)
          return@execute
        }

        mainHandler.post {
          val webLsMap = LinkedHashMap<String, String>()
          val settled = AtomicBoolean(false)
          val origins = arrayOf(
            "https://localhost/_aniplay_migrate.html",
            "http://localhost/_aniplay_migrate.html"
          )
          var originIdx = 0
          var webView: WebView? = null

          fun cleanupAndResolve() {
            if (!settled.compareAndSet(false, true)) return
            try {
              webView?.stopLoading()
              webView?.webChromeClient = null
              webView?.destroy()
            } catch (_: Throwable) {}
            webView = null
            val result = Arguments.createMap().apply {
              putBoolean("found", prefsMap.isNotEmpty() || webLsMap.isNotEmpty())
              putMap("preferences", Arguments.createMap().apply {
                for ((k, v) in prefsMap) putString(k, v)
              })
              putMap("localStorage", Arguments.createMap().apply {
                for ((k, v) in webLsMap) putString(k, v)
              })
            }
            promise.resolve(result)
          }

          val timeoutRunnable = Runnable { cleanupAndResolve() }
          mainHandler.postDelayed(timeoutRunnable, 2600L)

          try {
            val wv = WebView(reactApplicationContext)
            webView = wv
            wv.settings.apply {
              javaScriptEnabled = true
              domStorageEnabled = true
              databaseEnabled = true
              allowFileAccess = false
              allowContentAccess = false
              cacheMode = WebSettings.LOAD_NO_CACHE
            }

            fun loadCurrentOrigin() {
              if (settled.get()) return
              if (originIdx >= origins.size) {
                mainHandler.removeCallbacks(timeoutRunnable)
                cleanupAndResolve()
                return
              }
              wv.loadUrl(origins[originIdx])
            }

            wv.webViewClient = object : WebViewClient() {
              override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
              ): WebResourceResponse? {
                val urlStr = request?.url?.toString() ?: ""
                return if (urlStr.contains("_aniplay_migrate.html")) {
                  WebResourceResponse(
                    "text/html",
                    "utf-8",
                    200,
                    "OK",
                    emptyMap(),
                    ByteArrayInputStream("<!doctype html><html><head><meta charset=\"utf-8\"></head><body></body></html>".toByteArray(Charsets.UTF_8))
                  )
                } else {
                  WebResourceResponse(
                    "text/plain",
                    "utf-8",
                    200,
                    "OK",
                    emptyMap(),
                    ByteArrayInputStream(ByteArray(0))
                  )
                }
              }

              override fun onPageFinished(view: WebView?, url: String?) {
                if (settled.get() || originIdx >= origins.size) return
                val expectedPrefix = if (originIdx == 0) "https://localhost" else "http://localhost"
                if (url.isNullOrEmpty() || !url.startsWith(expectedPrefix)) return
                val currentStep = originIdx
                view?.evaluateJavascript(
                  "(function(){try{var o={};for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);if(k)o[k]=localStorage.getItem(k);}return JSON.stringify(o);}catch(e){return '{}';}})()"
                ) { raw ->
                  if (settled.get() || currentStep != originIdx) return@evaluateJavascript
                  try {
                    if (!raw.isNullOrBlank() && raw != "null") {
                      val decoded = org.json.JSONTokener(raw).nextValue()
                      val jsonStr = decoded as? String ?: raw
                      if (jsonStr.startsWith("{")) {
                        val obj = JSONObject(jsonStr)
                        val keys = obj.keys()
                        while (keys.hasNext()) {
                          val k = keys.next()
                          val v = obj.opt(k)
                          if (!k.isNullOrBlank() && v != null && v !== JSONObject.NULL && !webLsMap.containsKey(k)) {
                            webLsMap[k] = v.toString()
                          }
                        }
                      }
                    }
                  } catch (_: Throwable) {}
                  originIdx += 1
                  loadCurrentOrigin()
                }
              }
            }

            loadCurrentOrigin()
          } catch (_: Throwable) {
            mainHandler.removeCallbacks(timeoutRunnable)
            cleanupAndResolve()
          }
        }
      } catch (_: Throwable) {
        val emptyResult = Arguments.createMap().apply {
          putBoolean("found", false)
          putMap("preferences", Arguments.createMap())
          putMap("localStorage", Arguments.createMap())
        }
        promise.resolve(emptyResult)
      }
    }
  }
}
