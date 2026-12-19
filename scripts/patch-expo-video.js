const fs = require('fs');
const path = require('path');

const androidBase = path.join(__dirname, '..', 'node_modules', 'expo-video', 'android');
const base = path.join(androidBase, 'src', 'main', 'java', 'expo', 'modules', 'video');

function patchRootFile(fullPath, marker, replacer) {
  if (!fs.existsSync(fullPath)) return;
  const orig = fs.readFileSync(fullPath, 'utf8');
  if (orig.includes(marker)) return;
  const next = replacer(orig);
  if (next && next !== orig) {
    fs.writeFileSync(fullPath, next, 'utf8');
    console.log(`[patch-expo-video] Patched ${path.relative(androidBase, fullPath)}`);
  }
}

function patchFile(relPath, marker, replacer) {
  patchRootFile(path.join(base, relPath), marker, replacer);
}

function writeHelperFile(relPath, marker, content) {
  const fullPath = path.join(base, relPath);
  const existing = fs.existsSync(fullPath) ? fs.readFileSync(fullPath, 'utf8') : '';
  if (existing.includes(marker) && existing === content) return;
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf8');
  console.log(`[patch-expo-video] Wrote ${path.relative(androidBase, fullPath)}`);
}

writeHelperFile(
  'utils/ExpoVideoHlsPrefetcher.kt',
  'ANIPLAY_HLS_PREFETCH_V5',
  `// ANIPLAY_HLS_PREFETCH_V5
package expo.modules.video

import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.TransferListener
import okhttp3.ConnectionPool
import okhttp3.Dispatcher
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.URI
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

@OptIn(UnstableApi::class)
object ExpoVideoHlsPrefetcher {
  private const val MAX_SEGMENT_BYTES = 16 * 1024 * 1024
  private const val MAX_CACHE_TOTAL_BYTES = 28L * 1024L * 1024L
  private const val MAX_CACHED_SEGMENTS = 10
  private const val ENTRY_TTL_MS = 180_000L
  private const val DEFAULT_UA =
    "Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36"

  val videoOkHttpClient: OkHttpClient by lazy {
    val dispatcher = Dispatcher().apply {
      maxRequests = 48
      maxRequestsPerHost = 12
    }
    OkHttpClient.Builder()
      .dispatcher(dispatcher)
      .connectionPool(ConnectionPool(16, 120, TimeUnit.SECONDS))
      .protocols(listOf(Protocol.HTTP_2, Protocol.HTTP_1_1))
      .connectTimeout(5, TimeUnit.SECONDS)
      .readTimeout(12, TimeUnit.SECONDS)
      .writeTimeout(12, TimeUnit.SECONDS)
      .retryOnConnectionFailure(true)
      .followRedirects(true)
      .followSslRedirects(true)
      .build()
  }

  private val segmentExecutor = Executors.newFixedThreadPool(3)
  private val standbyExecutor = Executors.newSingleThreadExecutor()
  private val playlistEpoch = AtomicLong(1L)
  private val sessionGeneration = AtomicLong(1L)
  @Volatile var allowBackgroundPrefetch: Boolean = true

  data class StandbyStreamSpec(
    val standbyUrl: String,
    val referer: String,
    val attemptedVariants: MutableSet<String> = Collections.newSetFromMap(ConcurrentHashMap()),
  )

  data class AlignedStandbyPlaylist(
    val segments: List<String>,
    val headers: Map<String, String>,
  )

  data class SegmentLocator(
    val playlistUrl: String,
    val index: Int,
    val total: Int,
    val epoch: Long,
    val generation: Long,
    val hasMultipleVariants: Boolean,
  )

  class StreamingEntry(
    val url: String,
    val epoch: Long,
    val generation: Long,
  ) {
    private val lock = Object()
    private var buf = ByteArray(131_072)
    private var count = 0
    @Volatile var headersReady = false
      private set
    @Volatile var headersOk = false
      private set
    @Volatile var completed = false
      private set
    @Volatile var failed = false
      private set
    @Volatile var wasCompletedBeforeAttach = false
      private set
    @Volatile var contentLength: Long = C.LENGTH_UNSET.toLong()
      private set
    @Volatile var resolvedUri: Uri = Uri.parse(url)
      private set
    @Volatile var responseHeaders: Map<String, List<String>> = emptyMap()
      private set
    val createdAt = System.currentTimeMillis()
    @Volatile var lastAccessAt = createdAt

    fun markAttached() {
      synchronized(lock) {
        wasCompletedBeforeAttach = completed
        lastAccessAt = System.currentTimeMillis()
      }
    }

    fun setHeaders(ok: Boolean, len: Long, uri: Uri, respHeaders: Map<String, List<String>>) {
      synchronized(lock) {
        headersOk = ok
        contentLength = len
        resolvedUri = uri
        responseHeaders = respHeaders
        headersReady = true
        lock.notifyAll()
      }
    }

    fun append(src: ByteArray, len: Int): Boolean {
      synchronized(lock) {
        if (failed) return false
        if (count + len > MAX_SEGMENT_BYTES) {
          failed = true
          headersReady = true
          lock.notifyAll()
          return false
        }
        if (count + len > buf.size) {
          val nextCap = maxOf(buf.size * 2, count + len)
          buf = buf.copyOf(nextCap)
        }
        System.arraycopy(src, 0, buf, count, len)
        count += len
        lock.notifyAll()
        return true
      }
    }

    fun markCompleted() {
      synchronized(lock) {
        if (!failed) {
          if (contentLength <= 0L && count > 0) {
            contentLength = count.toLong()
          }
          completed = true
        }
        headersReady = true
        lock.notifyAll()
      }
    }

    fun markFailed() {
      synchronized(lock) {
        failed = true
        headersReady = true
        lock.notifyAll()
      }
    }

    fun currentBytes(): Int = synchronized(lock) { count }

    fun awaitHeaders(timeoutMs: Long): Boolean {
      val deadline = System.currentTimeMillis() + timeoutMs
      synchronized(lock) {
        while (!headersReady && !failed) {
          val rem = deadline - System.currentTimeMillis()
          if (rem <= 0L) return false
          try {
            lock.wait(rem)
          } catch (_: InterruptedException) {
            return false
          }
        }
        return headersOk && !failed
      }
    }

    fun readAt(pos: Int, target: ByteArray, offset: Int, len: Int): Int {
      if (len == 0) return 0
      val deadline = System.currentTimeMillis() + 4_500L
      synchronized(lock) {
        while (pos >= count && !completed && !failed) {
          val rem = deadline - System.currentTimeMillis()
          if (rem <= 0L) throw IOException("Prefetch read timed out")
          try {
            lock.wait(rem)
          } catch (_: InterruptedException) {
            throw IOException("Prefetch read interrupted")
          }
        }
        if (pos < count) {
          val n = minOf(len, count - pos)
          System.arraycopy(buf, pos, target, offset, n)
          lastAccessAt = System.currentTimeMillis()
          return n
        }
        if (failed) {
          throw IOException("Prefetched segment failed mid-stream")
        }
        return C.RESULT_END_OF_INPUT
      }
    }
  }

  private val knownSegmentUrls = ConcurrentHashMap<String, SegmentLocator>()
  private val playlistSegments = ConcurrentHashMap<String, List<String>>()
  private val playlistEpochs = ConcurrentHashMap<String, Long>()
  private val playlistHashes = ConcurrentHashMap<String, Int>()
  private val masterVariants = ConcurrentHashMap<String, Boolean>()
  private val playlistVodFlags = ConcurrentHashMap<String, Boolean>()
  private val variantToMaster = ConcurrentHashMap<String, String>()
  private val variantHeights = ConcurrentHashMap<String, Int>()
  private val standbyRegistry = ConcurrentHashMap<String, StandbyStreamSpec>()
  private val alignedStandbyPlaylists = ConcurrentHashMap<String, AlignedStandbyPlaylist>()
  private val segmentCache = ConcurrentHashMap<String, StreamingEntry>()
  private val inFlightUrls = Collections.newSetFromMap(ConcurrentHashMap<String, Boolean>())

  fun resetAll() {
    sessionGeneration.incrementAndGet()
    val curEpoch = playlistEpoch.incrementAndGet()
    segmentCache.values.forEach { it.markFailed() }
    segmentCache.clear()
    knownSegmentUrls.clear()
    playlistSegments.clear()
    playlistEpochs.clear()
    playlistHashes.clear()
    masterVariants.clear()
    playlistVodFlags.clear()
    variantToMaster.clear()
    variantHeights.clear()
    standbyRegistry.clear()
    alignedStandbyPlaylists.clear()
    inFlightUrls.clear()
    if (curEpoch > 100_000L) playlistEpoch.set(1L)
  }

  fun setStandbyStream(primaryUrl: String?, standbyUrl: String?, referer: String?) {
    if (primaryUrl.isNullOrEmpty() || standbyUrl.isNullOrEmpty() || primaryUrl == standbyUrl) return
    val spec = StandbyStreamSpec(standbyUrl, referer ?: "")
    standbyRegistry[primaryUrl] = spec
    try {
      standbyRegistry[stripQuery(primaryUrl)] = spec
    } catch (_: Throwable) {}
  }

  private fun stripQuery(url: String): String {
    val qIdx = url.indexOf('?')
    return if (qIdx > 0) url.substring(0, qIdx) else url
  }

  private fun calibrateBandwidth(declaredBw: Long, height: Int): Long {
    if (declaredBw <= 0L || height <= 0) return declaredBw
    return when {
      height <= 360 && declaredBw > 900_000L -> minOf(declaredBw, 550_000L)
      height in 361..480 && declaredBw > 1_400_000L -> minOf(declaredBw, 750_000L)
      height in 481..720 && declaredBw > 2_000_000L -> minOf(declaredBw, 1_100_000L)
      height in 721..1080 && declaredBw > 3_500_000L -> minOf(declaredBw, 2_100_000L)
      else -> declaredBw
    }
  }

  private fun canonicalResLabel(height: Int): String? = when {
    height <= 0 -> null
    height <= 360 -> "360p"
    height <= 480 -> "480p"
    height <= 720 -> "720p"
    height <= 1080 -> "1080p"
    else -> "\${height}p"
  }

  private fun isMatchingAudioLine(line: String, wantDub: Boolean): Boolean {
    val lang = Regex("LANGUAGE=\\\\x22([^\\\\x22]+)\\\\x22", RegexOption.IGNORE_CASE).find(line)?.groupValues?.get(1)?.trim()?.lowercase() ?: ""
    val name = Regex("NAME=\\\\x22([^\\\\x22]+)\\\\x22", RegexOption.IGNORE_CASE).find(line)?.groupValues?.get(1)?.trim()?.lowercase() ?: ""
    return if (wantDub) {
      lang == "en" || lang == "eng" || lang.startsWith("en-") || name.contains("english") || name == "dub"
    } else {
      lang == "ja" || lang == "jp" || lang == "jpn" || lang.startsWith("ja-") || name.contains("japanese")
    }
  }

  private fun upsertPlaylistAttr(line: String, attr: String, value: String): String {
    val re = Regex("(\\\\b" + attr + "=)(?:\\\\x22[^\\\\x22]*\\\\x22|[^,\\\\s]+)", RegexOption.IGNORE_CASE)
    return if (re.containsMatchIn(line)) re.replace(line, "$1$value") else "$line,$attr=$value"
  }

  fun normalizePlaylistManifest(text: String, preferredAudio: String): String {
    if (!text.contains("#EXTM3U")) return text
    if (!text.contains("#EXT-X-MEDIA:") && !text.contains("#EXT-X-STREAM-INF:")) return text

    val wantDub = preferredAudio.equals("en", ignoreCase = true) || preferredAudio.equals("dub", ignoreCase = true)
    val lines = text.lines()

    val matchedGroups = HashSet<String>()
    for (rawLine in lines) {
      val t = rawLine.trim()
      if (!t.startsWith("#EXT-X-MEDIA:") || !t.contains("TYPE=AUDIO", ignoreCase = true)) continue
      if (isMatchingAudioLine(t, wantDub)) {
        val grp = Regex("GROUP-ID=\\\\x22([^\\\\x22]+)\\\\x22", RegexOption.IGNORE_CASE).find(t)?.groupValues?.get(1) ?: "__default__"
        matchedGroups.add(grp)
      }
    }

    val sb = StringBuilder(text.length + 128)
    val q = '"'
    for (i in lines.indices) {
      val line = lines[i]
      val trimmed = line.trim()
      var updated = line

      if (trimmed.startsWith("#EXT-X-MEDIA:") && trimmed.contains("TYPE=AUDIO", ignoreCase = true)) {
        val grp = Regex("GROUP-ID=\\\\x22([^\\\\x22]+)\\\\x22", RegexOption.IGNORE_CASE).find(trimmed)?.groupValues?.get(1) ?: "__default__"
        if (matchedGroups.contains(grp)) {
          val matches = isMatchingAudioLine(trimmed, wantDub)
          updated = upsertPlaylistAttr(updated, "DEFAULT", if (matches) "YES" else "NO")
          updated = upsertPlaylistAttr(updated, "AUTOSELECT", if (matches) "YES" else "NO")
        }
      } else if (trimmed.startsWith("#EXT-X-STREAM-INF:")) {
        val resMatch = Regex("RESOLUTION=\\\\s*(\\\\d+)\\\\s*x\\\\s*(\\\\d+)", RegexOption.IGNORE_CASE).find(trimmed)
        val height = resMatch?.groupValues?.get(2)?.toIntOrNull()
          ?: Regex("NAME=\\\\x22\\\\s*(\\\\d{3,4})p\\\\s*\\\\x22", RegexOption.IGNORE_CASE).find(trimmed)?.groupValues?.get(1)?.toIntOrNull()
          ?: 0
        if (height > 0) {
          val bwMatch = Regex("\\\\bBANDWIDTH=(\\\\d+)", RegexOption.IGNORE_CASE).find(updated)
          if (bwMatch != null) {
            val origBw = bwMatch.groupValues[1].toLongOrNull() ?: 0L
            val calBw = calibrateBandwidth(origBw, height)
            if (calBw > 0L && calBw != origBw) {
              updated = updated.replace(Regex("\\\\bBANDWIDTH=\\\\d+", RegexOption.IGNORE_CASE), "BANDWIDTH=$calBw")
              val avgMatch = Regex("\\\\bAVERAGE-BANDWIDTH=(\\\\d+)", RegexOption.IGNORE_CASE).find(updated)
              val origAvg = avgMatch?.groupValues?.get(1)?.toLongOrNull() ?: 0L
              if (origAvg > calBw) {
                val calAvg = (calBw * 9L) / 10L
                updated = updated.replace(Regex("\\\\bAVERAGE-BANDWIDTH=\\\\d+", RegexOption.IGNORE_CASE), "AVERAGE-BANDWIDTH=$calAvg")
              }
            }
          }
          val label = canonicalResLabel(height)
          if (label != null) {
            val nameMatch = Regex("\\\\bNAME=\\\\x22(\\\\d{3,4}p)\\\\x22", RegexOption.IGNORE_CASE).find(updated)
            if (nameMatch != null && !nameMatch.groupValues[1].equals(label, ignoreCase = true)) {
              updated = updated.replace(Regex("\\\\bNAME=\\\\x22\\\\d{3,4}p\\\\x22", RegexOption.IGNORE_CASE), "NAME=$q$label$q")
            }
          }
        }
      }

      sb.append(updated)
      if (i < lines.lastIndex) sb.append('\\n')
    }
    return sb.toString()
  }

  private fun parseSegmentsAndDurations(playlistUrl: String, text: String): Pair<List<String>, List<Double>> {
    val urls = ArrayList<String>(256)
    val durs = ArrayList<Double>(256)
    val baseUri = try { URI(playlistUrl) } catch (_: Throwable) { null } ?: return urls to durs
    var pendingDur = 0.0
    for (rawLine in text.lineSequence()) {
      val line = rawLine.trim()
      if (line.isEmpty()) continue
      if (line.startsWith("#EXTINF:")) {
        pendingDur = Regex("^#EXTINF:\\\\s*([0-9.]+)", RegexOption.IGNORE_CASE)
          .find(line)?.groupValues?.get(1)?.toDoubleOrNull() ?: 0.0
        continue
      }
      if (line.startsWith("#")) continue
      val resolved = try { baseUri.resolve(line).toString() } catch (_: Throwable) { null } ?: continue
      urls.add(resolved)
      durs.add(pendingDur)
      pendingDur = 0.0
    }
    return urls to durs
  }

  private fun areSegmentsAligned(dursA: List<Double>, dursB: List<Double>): Boolean {
    val n = dursA.size
    if (n < 4 || dursB.size != n) return false
    val checks = listOf(0, 1, n / 2, (n - 2).coerceAtLeast(0)).distinct()
    for (i in checks) {
      val a = dursA[i]
      val b = dursB[i]
      if (a <= 0.0 || b <= 0.0 || kotlin.math.abs(a - b) > 0.25) return false
    }
    return true
  }

  private fun prepareStandbyForVariant(variantUrl: String, primaryDurs: List<Double>, expectedCount: Int) {
    val masterUrl = variantToMaster[variantUrl] ?: variantUrl
    val spec = standbyRegistry[masterUrl] ?: standbyRegistry[stripQuery(masterUrl)] ?: standbyRegistry.values.firstOrNull() ?: return
    if (!spec.attemptedVariants.add(variantUrl)) return
    val gen = sessionGeneration.get()
    val targetH = variantHeights[variantUrl] ?: 720

    standbyExecutor.execute {
      try {
        if (gen != sessionGeneration.get()) return@execute
        val hdrs = HashMap<String, String>()
        if (spec.referer.isNotEmpty()) {
          hdrs["Referer"] = spec.referer
          try {
            val u = URI(spec.referer)
            if (u.scheme != null && u.host != null) hdrs["Origin"] = "\${u.scheme}://\${u.host}"
          } catch (_: Throwable) {}
        }
        hdrs["User-Agent"] = DEFAULT_UA

        fun fetchTxt(target: String): Pair<String, String>? {
          val rb = Request.Builder().url(target).get()
          hdrs.forEach { (k, v) -> rb.header(k, v) }
          videoOkHttpClient.newCall(rb.build()).execute().use { r ->
            if (!r.isSuccessful) return null
            val txt = r.body?.string() ?: return null
            if (!txt.contains("#EXTM3U") || txt.length > 512 * 1024) return null
            return r.request.url.toString() to txt
          }
        }

        var (sbUrl, sbTxt) = fetchTxt(spec.standbyUrl) ?: return@execute
        if (sbTxt.contains("#EXT-X-STREAM-INF:")) {
          val lines = sbTxt.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.toList()
          var bestUrl: String? = null
          var bestDiff = Int.MAX_VALUE
          for (i in 0 until lines.size - 1) {
            if (!lines[i].startsWith("#EXT-X-STREAM-INF:")) continue
            val h = Regex("RESOLUTION=\\\\s*\\\\d+\\\\s*x\\\\s*(\\\\d+)", RegexOption.IGNORE_CASE).find(lines[i])?.groupValues?.get(1)?.toIntOrNull() ?: 720
            val next = lines[i + 1]
            if (!next.startsWith("#")) {
              val d = kotlin.math.abs(h - targetH)
              if (d < bestDiff) {
                bestDiff = d
                bestUrl = try { URI(sbUrl).resolve(next).toString() } catch (_: Throwable) { null }
              }
            }
          }
          if (bestUrl == null) return@execute
          val lv = fetchTxt(bestUrl) ?: return@execute
          sbUrl = lv.first
          sbTxt = lv.second
        }

        val (sbSegs, sbDurs) = parseSegmentsAndDurations(sbUrl, sbTxt)
        if (sbSegs.size != expectedCount || !areSegmentsAligned(primaryDurs, sbDurs)) return@execute
        alignedStandbyPlaylists[variantUrl] = AlignedStandbyPlaylist(sbSegs, hdrs)
      } catch (_: Throwable) {}
    }
  }

  fun fetchAlignedStandbySegment(locator: SegmentLocator): StreamingEntry? {
    val aligned = alignedStandbyPlaylists[locator.playlistUrl] ?: return null
    val fallbackUrl = aligned.segments.getOrNull(locator.index) ?: return null
    val entry = StreamingEntry(fallbackUrl, locator.epoch, locator.generation)
    val rb = Request.Builder().url(fallbackUrl).get()
    aligned.headers.forEach { (k, v) -> if (v.isNotEmpty()) rb.header(k, v) }
    try {
      videoOkHttpClient.newCall(rb.build()).execute().use { resp ->
        val ct = resp.header("Content-Type")?.lowercase() ?: ""
        if (!resp.isSuccessful || ct.contains("text/html")) {
          entry.markFailed()
          return null
        }
        val body = resp.body ?: run {
          entry.markFailed()
          return null
        }
        val finalUri = Uri.parse(resp.request.url.toString())
        val len = body.contentLength().let { if (it > 0L) it else C.LENGTH_UNSET.toLong() }
        entry.setHeaders(true, len, finalUri, resp.headers.toMultimap())
        val stream = body.byteStream()
        val tmp = ByteArray(32_768)
        while (true) {
          val n = stream.read(tmp)
          if (n <= 0) break
          if (!entry.append(tmp, n)) {
            entry.markFailed()
            return null
          }
        }
        entry.markCompleted()
        return entry
      }
    } catch (_: Throwable) {
      entry.markFailed()
      return null
    }
  }

  fun onPlaylistLoaded(playlistUrl: String, text: String, @Suppress("UNUSED_PARAMETER") requestHeaders: Map<String, String>) {
    if (!text.contains("#EXTM3U")) return
    if (text.contains("#EXT-X-STREAM-INF:")) {
      masterVariants[playlistUrl] = text.split("#EXT-X-STREAM-INF:").size > 2
      val masterUri = try { URI(playlistUrl) } catch (_: Throwable) { null }
      if (masterUri != null) {
        val mLines = text.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.toList()
        for (i in 0 until mLines.size - 1) {
          if (mLines[i].startsWith("#EXT-X-STREAM-INF:") && !mLines[i + 1].startsWith("#")) {
            val h = Regex("RESOLUTION=\\\\s*\\\\d+\\\\s*x\\\\s*(\\\\d+)", RegexOption.IGNORE_CASE).find(mLines[i])?.groupValues?.get(1)?.toIntOrNull() ?: 720
            val child = try { masterUri.resolve(mLines[i + 1]).toString() } catch (_: Throwable) { null }
            if (child != null) {
              variantToMaster[child] = playlistUrl
              variantHeights[child] = h
            }
          }
        }
      }
      return
    }
    if (!text.contains("#EXTINF:")) return

    val h = text.hashCode()
    if (playlistHashes[playlistUrl] == h && playlistEpochs.containsKey(playlistUrl)) return

    val (resolvedSegs, resolvedDurs) = parseSegmentsAndDurations(playlistUrl, text)
    if (resolvedSegs.isEmpty()) return

    val epoch = playlistEpoch.incrementAndGet()
    val gen = sessionGeneration.get()
    val hasMulti = masterVariants.values.any { it }

    if (playlistSegments.size >= 16) {
      val evictKey = playlistSegments.keys.firstOrNull { it != playlistUrl }
      if (evictKey != null) {
        playlistSegments.remove(evictKey)
        playlistEpochs.remove(evictKey)
        playlistHashes.remove(evictKey)
      }
    }
    if (knownSegmentUrls.size >= 3_000) {
      knownSegmentUrls.clear()
    }
    playlistSegments[playlistUrl] = resolvedSegs
    playlistEpochs[playlistUrl] = epoch
    playlistHashes[playlistUrl] = h
    val isVod =
      text.contains("#EXT-X-ENDLIST", ignoreCase = true) ||
      text.contains("#EXT-X-PLAYLIST-TYPE:VOD", ignoreCase = true) ||
      (!playlistUrl.contains("live", ignoreCase = true) && resolvedSegs.size >= 4)
    playlistVodFlags[playlistUrl] = isVod
    val total = resolvedSegs.size
    resolvedSegs.forEachIndexed { idx, segUrl ->
      knownSegmentUrls[segUrl] = SegmentLocator(playlistUrl, idx, total, epoch, gen, hasMulti)
    }

    if (resolvedSegs.size >= 4 && allowBackgroundPrefetch) {
      prepareStandbyForVariant(playlistUrl, resolvedDurs, resolvedSegs.size)
    }
  }

  fun lookupSegment(url: String): SegmentLocator? = knownSegmentUrls[url]

  fun isCacheableMediaSegment(url: String): Boolean {
    val clean = url.substringBefore('?').lowercase()
    if (clean.endsWith(".m3u8") || clean.endsWith("/master.txt") || clean.endsWith(".m3u")) return false
    val locator = knownSegmentUrls[url] ?: return false
    return playlistVodFlags[locator.playlistUrl] == true
  }

  fun getCachedEntry(url: String, epoch: Long, generation: Long): StreamingEntry? {
    val e = segmentCache[url] ?: return null
    val now = System.currentTimeMillis()
    if (now - e.createdAt > ENTRY_TTL_MS || e.failed || e.epoch != epoch || e.generation != generation) {
      segmentCache.remove(url, e)
      return null
    }
    e.markAttached()
    return e
  }

  fun prefetchNext(locator: SegmentLocator, requestHeaders: Map<String, String>) {
    if (!allowBackgroundPrefetch) return
    val nextIdx = locator.index + 1
    // Every 4th segment intentionally bypasses prefetch so DefaultBandwidthMeter samples real upstream speed without wasted bytes
    if (nextIdx % 4 == 0) return
    prefetchRange(locator.playlistUrl, nextIdx, 1, requestHeaders, locator.epoch, locator.generation)
  }

  private fun prefetchRange(
    playlistUrl: String,
    startIdx: Int,
    count: Int,
    requestHeaders: Map<String, String>,
    epoch: Long,
    generation: Long,
  ) {
    val segs = playlistSegments[playlistUrl] ?: return
    val endIdx = minOf(segs.size, startIdx + count)
    for (idx in maxOf(0, startIdx) until endIdx) {
      val url = segs[idx]
      scheduleSegmentFetch(url, playlistUrl, requestHeaders, epoch, generation)
    }
  }

  private fun evictIfNeeded() {
    val now = System.currentTimeMillis()
    var totalBytes = 0L
    for ((k, v) in segmentCache) {
      if (v.failed || now - v.createdAt > ENTRY_TTL_MS) {
        segmentCache.remove(k, v)
      } else {
        totalBytes += v.currentBytes().toLong()
      }
    }
    while (segmentCache.size >= MAX_CACHED_SEGMENTS || totalBytes > MAX_CACHE_TOTAL_BYTES) {
      val oldest = segmentCache.entries.minByOrNull { it.value.lastAccessAt } ?: break
      segmentCache.remove(oldest.key, oldest.value)
      totalBytes -= oldest.value.currentBytes().toLong()
      if (segmentCache.isEmpty()) break
    }
  }

  private fun scheduleSegmentFetch(
    url: String,
    playlistUrl: String,
    headers: Map<String, String>,
    epoch: Long,
    generation: Long,
  ) {
    if (!allowBackgroundPrefetch) return
    val cur = segmentCache[url]
    if (cur != null && !cur.failed && cur.epoch == epoch && cur.generation == generation && (System.currentTimeMillis() - cur.createdAt) < ENTRY_TTL_MS) {
      return
    }
    if (!inFlightUrls.add(url)) return

    evictIfNeeded()
    val entry = StreamingEntry(url, epoch, generation)
    segmentCache[url] = entry

    val headerCopy = HashMap(headers)
    segmentExecutor.execute {
      try {
        if (!allowBackgroundPrefetch || generation != sessionGeneration.get() || playlistEpochs[playlistUrl] != epoch) {
          entry.markFailed()
          segmentCache.remove(url, entry)
          return@execute
        }
        val reqBuilder = Request.Builder().url(url).get()
        var hasUa = false
        for ((k, v) in headerCopy) {
          if (k.equals("User-Agent", ignoreCase = true)) hasUa = true
          if (v.isNotEmpty()) reqBuilder.header(k, v)
        }
        if (!hasUa) reqBuilder.header("User-Agent", DEFAULT_UA)

        videoOkHttpClient.newCall(reqBuilder.build()).execute().use { resp ->
          if (!resp.isSuccessful) {
            entry.setHeaders(false, C.LENGTH_UNSET.toLong(), Uri.parse(url), emptyMap())
            entry.markFailed()
            segmentCache.remove(url, entry)
            return@use
          }
          val body = resp.body
          if (body == null) {
            entry.setHeaders(false, C.LENGTH_UNSET.toLong(), Uri.parse(url), emptyMap())
            entry.markFailed()
            segmentCache.remove(url, entry)
            return@use
          }
          val finalUri = Uri.parse(resp.request.url.toString())
          val len = body.contentLength().let { if (it > 0L) it else C.LENGTH_UNSET.toLong() }
          entry.setHeaders(true, len, finalUri, resp.headers.toMultimap())

          val stream = body.byteStream()
          val tmp = ByteArray(32_768)
          while (true) {
            if (generation != sessionGeneration.get() || playlistEpochs[playlistUrl] != epoch) {
              entry.markFailed()
              segmentCache.remove(url, entry)
              return@use
            }
            val n = stream.read(tmp)
            if (n <= 0) break
            if (!entry.append(tmp, n)) {
              segmentCache.remove(url, entry)
              return@use
            }
          }
          entry.markCompleted()
        }
      } catch (_: Throwable) {
        entry.markFailed()
        segmentCache.remove(url, entry)
      } finally {
        inFlightUrls.remove(url)
      }
    }
  }

  /**
   * Warms master + primary variant playlist and seg0 on the EXACT shared videoOkHttpClient
   * connection pool + RAM segmentCache used by ExoPlayer, yielding 0ms start on switch/autoplay.
   */
  fun prewarmStream(
    videoUrl: String,
    referer: String?,
    origin: String?,
    userAgent: String?,
  ) {
    if (!videoUrl.startsWith("http://") && !videoUrl.startsWith("https://")) return
    standbyExecutor.execute {
      try {
        val headers = HashMap<String, String>()
        if (!referer.isNullOrEmpty()) headers["Referer"] = referer
        if (!origin.isNullOrEmpty()) headers["Origin"] = origin
        headers["User-Agent"] = if (!userAgent.isNullOrEmpty()) userAgent else DEFAULT_UA

        fun fetchText(target: String): Pair<String, String>? {
          val rb = Request.Builder().url(target).get()
          headers.forEach { (k, v) -> rb.header(k, v) }
          videoOkHttpClient.newCall(rb.build()).execute().use { r ->
            if (!r.isSuccessful) return null
            val b = r.body ?: return null
            val txt = b.string()
            if (txt.length > 512 * 1024 || !txt.contains("#EXTM3U")) return null
            return r.request.url.toString() to txt
          }
        }

        val (finalMasterUrl, masterText) = fetchText(videoUrl) ?: return@execute
        var levelUrl = finalMasterUrl
        var levelText = masterText
        if (masterText.contains("#EXT-X-STREAM-INF:")) {
          masterVariants[finalMasterUrl] = masterText.split("#EXT-X-STREAM-INF:").size > 2
          val masterLines = masterText.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.toList()
          // Warm lowest-bandwidth variant if multi-variant so AdaptiveTrackSelection fast-start hits RAM cleanly
          var picked: String? = null
          var lowestBw = Long.MAX_VALUE
          for (i in masterLines.indices) {
            if (masterLines[i].startsWith("#EXT-X-STREAM-INF:") && i + 1 < masterLines.size) {
              val bw = Regex("BANDWIDTH=([0-9]+)").find(masterLines[i])?.groupValues?.get(1)?.toLongOrNull() ?: 9_999_999L
              val cand = masterLines[i + 1]
              if (!cand.startsWith("#") && bw < lowestBw) {
                lowestBw = bw
                picked = try { URI(finalMasterUrl).resolve(cand).toString() } catch (_: Throwable) { null }
              }
            }
          }
          val firstVariant = picked ?: masterLines.firstOrNull { !it.startsWith("#") }?.let {
            try { URI(finalMasterUrl).resolve(it).toString() } catch (_: Throwable) { null }
          }
          if (firstVariant != null) {
            val pair = fetchText(firstVariant)
            if (pair != null) {
              levelUrl = pair.first
              levelText = pair.second
            }
          }
        }

        if (levelText.contains("#EXTINF:")) {
          onPlaylistLoaded(levelUrl, levelText, headers)
          val firstSeg = playlistSegments[levelUrl]?.firstOrNull()
          val levelEpoch = playlistEpochs[levelUrl]
          if (firstSeg != null && levelEpoch != null) {
            scheduleSegmentFetch(firstSeg, levelUrl, headers, levelEpoch, sessionGeneration.get())
          }
        }
      } catch (_: Throwable) {}
    }
  }
}

@OptIn(UnstableApi::class)
class PrefetchingHlsDataSource(
  private val upstream: HttpDataSource,
  private val baseHeaders: Map<String, String>,
) : DataSource {
  private val transferListeners = ArrayList<TransferListener>(4)
  private var activeEntry: ExpoVideoHlsPrefetcher.StreamingEntry? = null
  private var activeEntryPos: Int = 0
  private var activeEntrySpec: DataSpec? = null
  private var entryTransferStarted: Boolean = false
  private var entryIsNetworkTransfer: Boolean = false
  private var normalizedBytes: ByteArray? = null
  private var normalizedPos: Int = 0
  private var prefixBytes: ByteArray? = null
  private var prefixPos: Int = 0
  private var upstreamOpened = false
  private var cachedUri: Uri? = null
  private var cachedResponseHeaders: Map<String, List<String>> = emptyMap()
  private var lastOpenedDataSpec: DataSpec? = null

  override fun addTransferListener(transferListener: TransferListener) {
    transferListeners.add(transferListener)
    upstream.addTransferListener(transferListener)
  }

  private fun isObviousBinaryUrl(url: String): Boolean {
    val clean = url.substringBefore('?').lowercase()
    return clean.endsWith(".ts") || clean.endsWith(".m4s") || clean.endsWith(".mp4") || clean.endsWith(".aac") || clean.endsWith(".mp3")
  }

  private fun openUpstreamCheckingToken(dataSpec: DataSpec): Long {
    return try {
      val len = upstream.open(dataSpec)
      upstreamOpened = true
      len
    } catch (e: HttpDataSource.InvalidResponseCodeException) {
      if (e.responseCode == 401 || e.responseCode == 403 || e.responseCode == 410) {
        throw IOException("HTTP_\${e.responseCode}_TOKEN_EXPIRED", e)
      }
      throw e
    }
  }

  override fun open(dataSpec: DataSpec): Long {
    activeEntry = null
    activeEntryPos = 0
    activeEntrySpec = null
    entryTransferStarted = false
    entryIsNetworkTransfer = false
    normalizedBytes = null
    normalizedPos = 0
    prefixBytes = null
    prefixPos = 0
    upstreamOpened = false
    cachedUri = null
    cachedResponseHeaders = emptyMap()
    lastOpenedDataSpec = dataSpec

    val uri = dataSpec.uri
    val url = uri.toString()
    val scheme = uri.scheme
    if (
      (scheme != "http" && scheme != "https") ||
      dataSpec.httpMethod != DataSpec.HTTP_METHOD_GET ||
      dataSpec.position != 0L ||
      dataSpec.length != C.LENGTH_UNSET.toLong()
    ) {
      return openUpstreamCheckingToken(dataSpec)
    }

    val mergedHeaders = HashMap<String, String>(baseHeaders)
    dataSpec.httpRequestHeaders.forEach { (k, v) -> mergedHeaders[k] = v }

    val locator = ExpoVideoHlsPrefetcher.lookupSegment(url)
    if (locator != null) {
      // Trigger cursor-locked i+1 prefetch when in Green Zone (skips on Red Zone or every 4th upstream sample chunk)
      ExpoVideoHlsPrefetcher.prefetchNext(locator, mergedHeaders)

      val entry = ExpoVideoHlsPrefetcher.getCachedEntry(url, locator.epoch, locator.generation)
      if (entry != null && entry.awaitHeaders(220L)) {
        activeEntry = entry
        activeEntryPos = 0
        activeEntrySpec = dataSpec
        entryIsNetworkTransfer = !entry.wasCompletedBeforeAttach
        cachedUri = entry.resolvedUri
        cachedResponseHeaders = entry.responseHeaders
        for (tl in transferListeners) tl.onTransferInitializing(this, dataSpec, entryIsNetworkTransfer)
        for (tl in transferListeners) tl.onTransferStart(this, dataSpec, entryIsNetworkTransfer)
        entryTransferStarted = true
        return entry.contentLength
      }
      return try {
        val len = openUpstreamCheckingToken(dataSpec)
        val ctHeader = upstream.responseHeaders.entries
          .firstOrNull { it.key.equals("content-type", ignoreCase = true) }
          ?.value?.firstOrNull()?.lowercase() ?: ""
        if (ctHeader.contains("text/html") || ctHeader.contains("application/json") || ctHeader.contains("mpegurl")) {
          try { upstream.close() } catch (_: Throwable) {}
          upstreamOpened = false
          throw IOException("Rejected invalid segment response ($ctHeader)")
        }
        // Guard SimpleCache even if server sent HTML/M3U8 disguised with blank or binary Content-Type
        val probe = ByteArray(16)
        var probeCount = 0
        while (probeCount < 10) {
          val r = upstream.read(probe, probeCount, probe.size - probeCount)
          if (r == C.RESULT_END_OF_INPUT) break
          if (r > 0) probeCount += r
        }
        if (probeCount > 0) {
          val head = String(probe, 0, probeCount, Charsets.US_ASCII).trimStart().lowercase()
          if (head.startsWith("#extm3u") || head.startsWith("<html") || head.startsWith("<!doc")) {
            try { upstream.close() } catch (_: Throwable) {}
            upstreamOpened = false
            throw IOException("Rejected HTML/playlist disguised as media segment")
          }
          prefixBytes = probe.copyOf(probeCount)
          prefixPos = 0
        }
        len
      } catch (e: IOException) {
        if (e.message?.contains("_TOKEN_EXPIRED") == true) throw e
        val standbyEntry = ExpoVideoHlsPrefetcher.fetchAlignedStandbySegment(locator)
        if (standbyEntry != null) {
          activeEntry = standbyEntry
          activeEntryPos = 0
          activeEntrySpec = dataSpec
          entryIsNetworkTransfer = true
          cachedUri = standbyEntry.resolvedUri
          cachedResponseHeaders = standbyEntry.responseHeaders
          for (tl in transferListeners) tl.onTransferInitializing(this, dataSpec, true)
          for (tl in transferListeners) tl.onTransferStart(this, dataSpec, true)
          entryTransferStarted = true
          standbyEntry.contentLength
        } else {
          throw e
        }
      }
    }

    val openedLen = openUpstreamCheckingToken(dataSpec)
    val ctHeader = upstream.responseHeaders.entries
      .firstOrNull { it.key.equals("content-type", ignoreCase = true) }
      ?.value?.firstOrNull()?.lowercase() ?: ""
    val looksBinaryContentType = ctHeader.startsWith("video/") || ctHeader.startsWith("audio/") || ctHeader.contains("octet-stream")
    val checkPlaylist =
      !looksBinaryContentType &&
      !isObviousBinaryUrl(url) &&
      (openedLen == C.LENGTH_UNSET.toLong() || (openedLen > 0L && openedLen <= 512L * 1024L))

    if (!checkPlaylist) return openedLen

    // Peek first up-to-16 bytes to detect #EXTM3U playlists while leaving binary segments zero-copy
    val peek = ByteArray(16)
    var peekCount = 0
    while (peekCount < 10) {
      val r = upstream.read(peek, peekCount, peek.size - peekCount)
      if (r == C.RESULT_END_OF_INPUT) break
      if (r > 0) peekCount += r
    }
    if (peekCount == 0) {
      prefixBytes = ByteArray(0)
      prefixPos = 0
      return openedLen
    }

    val startIdx = if (
      peekCount >= 10 &&
      peek[0] == 0xEF.toByte() &&
      peek[1] == 0xBB.toByte() &&
      peek[2] == 0xBF.toByte()
    ) 3 else 0
    val magic = if (peekCount - startIdx >= 7) {
      String(peek, startIdx, 7, Charsets.US_ASCII)
    } else ""

    if (magic != "#EXTM3U") {
      prefixBytes = peek.copyOf(peekCount)
      prefixPos = 0
      return openedLen
    }

    val sb = ByteArrayOutputStream(8192)
    sb.write(peek, 0, peekCount)
    val tmp = ByteArray(16_384)
    while (sb.size() < 512 * 1024) {
      val r = upstream.read(tmp, 0, minOf(tmp.size, 512 * 1024 - sb.size()))
      if (r == C.RESULT_END_OF_INPUT) break
      if (r > 0) sb.write(tmp, 0, r)
    }

    val resolvedUrl = upstream.uri?.toString() ?: url
    cachedUri = upstream.uri ?: uri
    cachedResponseHeaders = upstream.responseHeaders
    try { upstream.close() } catch (_: Throwable) {}
    upstreamOpened = false

    val prefAudio = baseHeaders["X-AniPlay-Preferred-Audio"]
      ?: baseHeaders["x-aniplay-preferred-audio"]
      ?: "ja"
    val rawText = sb.toString(Charsets.UTF_8.name())
    val normalizedText = ExpoVideoHlsPrefetcher.normalizePlaylistManifest(rawText, prefAudio)
    ExpoVideoHlsPrefetcher.onPlaylistLoaded(resolvedUrl, normalizedText, mergedHeaders)

    val outBytes = normalizedText.toByteArray(Charsets.UTF_8)
    normalizedBytes = outBytes
    normalizedPos = 0
    return outBytes.size.toLong()
  }

  override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
    if (length == 0) return 0
    val nb = normalizedBytes
    if (nb != null) {
      if (normalizedPos >= nb.size) return C.RESULT_END_OF_INPUT
      val n = minOf(length, nb.size - normalizedPos)
      System.arraycopy(nb, normalizedPos, buffer, offset, n)
      normalizedPos += n
      return n
    }

    val entry = activeEntry
    if (entry != null) {
      return try {
        val n = entry.readAt(activeEntryPos, buffer, offset, length)
        if (n > 0) {
          activeEntryPos += n
          val spec = activeEntrySpec ?: lastOpenedDataSpec
          if (spec != null && entryTransferStarted) {
            for (tl in transferListeners) tl.onBytesTransferred(this, spec, entryIsNetworkTransfer, n)
          }
        }
        n
      } catch (ioe: IOException) {
        if (entryTransferStarted) {
          val spec = activeEntrySpec ?: lastOpenedDataSpec
          if (spec != null) {
            for (tl in transferListeners) tl.onTransferEnd(this, spec, entryIsNetworkTransfer)
          }
          entryTransferStarted = false
        }
        if (activeEntryPos == 0 && lastOpenedDataSpec != null) {
          activeEntry = null
          activeEntrySpec = null
          cachedUri = null
          openUpstreamCheckingToken(lastOpenedDataSpec!!)
          upstream.read(buffer, offset, length)
        } else {
          throw ioe
        }
      }
    }

    val pb = prefixBytes
    if (pb != null && prefixPos < pb.size) {
      val n = minOf(length, pb.size - prefixPos)
      System.arraycopy(pb, prefixPos, buffer, offset, n)
      prefixPos += n
      return n
    }

    return upstream.read(buffer, offset, length)
  }

  override fun getUri(): Uri? = cachedUri ?: upstream.uri

  override fun getResponseHeaders(): Map<String, List<String>> =
    if (activeEntry != null || normalizedBytes != null) cachedResponseHeaders else upstream.responseHeaders

  override fun close() {
    normalizedBytes = null
    normalizedPos = 0
    prefixBytes = null
    prefixPos = 0
    if (activeEntry != null) {
      if (entryTransferStarted) {
        val spec = activeEntrySpec ?: lastOpenedDataSpec
        if (spec != null) {
          for (tl in transferListeners) tl.onTransferEnd(this, spec, entryIsNetworkTransfer)
        }
        entryTransferStarted = false
      }
      activeEntry = null
      activeEntryPos = 0
      activeEntrySpec = null
      cachedUri = null
      cachedResponseHeaders = emptyMap()
      return
    }
    if (upstreamOpened) {
      upstreamOpened = false
      upstream.close()
    }
    cachedUri = null
    cachedResponseHeaders = emptyMap()
  }

  class Factory(
    private val upstreamFactory: HttpDataSource.Factory,
    private val baseHeaders: Map<String, String>,
  ) : DataSource.Factory {
    override fun createDataSource(): DataSource {
      return PrefetchingHlsDataSource(upstreamFactory.createDataSource(), baseHeaders)
    }
  }
}
`
);

patchRootFile(path.join(androidBase, 'build.gradle'), 'cronet-embedded:143.7445.0', (src) => {
  if (src.includes('cronet-embedded:119.6045.31')) {
    return src.replace('cronet-embedded:119.6045.31', 'cronet-embedded:143.7445.0');
  }
  return src.replace(
    '  implementation "androidx.media3:media3-datasource-okhttp:${androidxMedia3Version}"',
    `  implementation "androidx.media3:media3-datasource-okhttp:\${androidxMedia3Version}"
  implementation "androidx.media3:media3-datasource-cronet:\${androidxMedia3Version}"
  implementation "org.chromium.net:cronet-embedded:143.7445.0"`
  );
});

patchFile('records/BufferOptions.kt', 'minBufferAfterRebuffer', (src) =>
  src.replace(
    /@Field var minBufferForPlayback: Double = DEFAULT_BUFFER_FOR_PLAYBACK_MS\.toDouble\(\) \/ 1000/,
    `@Field var minBufferForPlayback: Double = DEFAULT_BUFFER_FOR_PLAYBACK_MS.toDouble() / 1000,
  @Field var minBufferAfterRebuffer: Double? = null,
  @Field var backBufferDuration: Double? = null`
  )
);

patchFile('player/VideoPlayerLoadControl.kt', 'ANIPLAY_LOAD_CONTROL_V3', (src) => {
  let out = src;
  if (!out.includes('import androidx.media3.exoplayer.upstream.DefaultAllocator')) {
    out = out.replace(
      'import expo.modules.video.records.BufferOptions',
      'import androidx.media3.exoplayer.upstream.DefaultAllocator\nimport expo.modules.video.records.BufferOptions'
    );
  }
  out = out.replace(/\/\/ ANIPLAY_LOAD_CONTROL_V[12].*\r?\n/g, '');
  out = out.replace(
    'class VideoPlayerLoadControl : DefaultLoadControl() {',
    `// ANIPLAY_LOAD_CONTROL_V3
class VideoPlayerLoadControl : DefaultLoadControl(
  DefaultAllocator(true, C.DEFAULT_BUFFER_SEGMENT_SIZE),
  20_000,
  50_000,
  1_500,
  4_500,
  DEFAULT_TARGET_BUFFER_BYTES,
  true,
  20_000,
  true
) {`
  );
  out = out.replace(
    /class VideoPlayerLoadControl : DefaultLoadControl\(\s*\n\s*DefaultAllocator\(true, C\.DEFAULT_BUFFER_SEGMENT_SIZE\)/,
    '// ANIPLAY_LOAD_CONTROL_V3\nclass VideoPlayerLoadControl : DefaultLoadControl(\n  DefaultAllocator(true, C.DEFAULT_BUFFER_SEGMENT_SIZE)'
  );
  out = out.replace(
    /20_000,\s*50_000,\s*(?:800|1_200|1_500),\s*(?:2_500|3_000|4_500),\s*DEFAULT_TARGET_BUFFER_BYTES,\s*(?:DEFAULT_PRIORITIZE_TIME_OVER_SIZE_THRESHOLDS|true),/g,
    `20_000,
  50_000,
  1_500,
  4_500,
  DEFAULT_TARGET_BUFFER_BYTES,
  true,`
  );
  out = out.replace(
    `      minBufferUs = Util.msToUs(value)
      maxBufferUs = Util.msToUs(value)`,
    `      val safeMax = maxOf(5_000L, value)
      val safeMin = if (safeMax > 25_000L) maxOf(15_000L, safeMax / 2L) else safeMax
      minBufferUs = Util.msToUs(safeMin)
      maxBufferUs = Util.msToUs(safeMax)`
  );
  out = out.replace('DEFAULT_MAX_BUFFER_MS.toLong()', '50_000L');
  out = out.replace(
    `    val safeBufferForPlayback = if (bufferOptions.minBufferForPlayback * 1000 > targetBufferMs) {
      targetBufferMs
    } else {
      (bufferOptions.minBufferForPlayback * 1000).toLong()
    }
    bufferForPlaybackMs = safeBufferForPlayback
    bufferForPlaybackAfterRebufferMs = safeBufferForPlayback`,
    `    val minFloorMs = minBufferUs / 1000L
    val safeBufferForPlayback = ((bufferOptions.minBufferForPlayback * 1000).toLong())
      .coerceIn(250L, minFloorMs)
    val requestedRebufferMs = bufferOptions.minBufferAfterRebuffer?.let { (it * 1000).toLong() }
      ?: maxOf(safeBufferForPlayback, 4_500L)
    val safeRebufferMs = requestedRebufferMs.coerceIn(safeBufferForPlayback, minFloorMs)

    bufferForPlaybackMs = safeBufferForPlayback
    bufferForPlaybackAfterRebufferMs = safeRebufferMs

    bufferOptions.backBufferDuration?.let { backSec ->
      backBufferDurationUs = Util.msToUs((backSec * 1000.0).toLong().coerceAtLeast(0L))
    }`
  );
  out = out.replace('?: maxOf(safeBufferForPlayback, 2_500L)', '?: maxOf(safeBufferForPlayback, 4_500L)');
  out = out.replace('?: maxOf(safeBufferForPlayback, 3_000L)', '?: maxOf(safeBufferForPlayback, 4_500L)');
  return out;
});

patchFile('cache/ExpoVideoCacheKeyFactory.kt', 'ANIPLAY_CACHE_KEY_V2', (src) => {
  if (!src.includes('val url = dataSpec.uri.toString()') && !src.includes('canonicalizeMediaUrlForCache')) return src;
  return `// ANIPLAY_CACHE_KEY_V2
package expo.modules.video.cache

import android.content.Context
import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.cache.CacheKeyFactory

private val VOLATILE_CACHE_QUERY_PARAMS = setOf(
  "token", "exp", "expires", "sig", "signature", "hdnea", "hdnts",
  "t", "_", "hash", "h", "policy", "key-pair-id",
  "x-amz-signature", "x-amz-credential", "x-amz-date", "x-amz-expires", "x-amz-security-token"
)

internal fun canonicalizeMediaUrlForCache(rawUrl: String): String {
  return try {
    val uri = Uri.parse(rawUrl)
    val names = uri.queryParameterNames
    if (names.isNullOrEmpty()) {
      return uri.buildUpon().fragment(null).build().toString()
    }
    val builder = uri.buildUpon().clearQuery().fragment(null)
    val kept = names.filter { !VOLATILE_CACHE_QUERY_PARAMS.contains(it.lowercase()) }.sorted()
    for (name in kept) {
      for (v in uri.getQueryParameters(name)) {
        builder.appendQueryParameter(name, v)
      }
    }
    builder.build().toString()
  } catch (_: Throwable) {
    rawUrl.substringBefore('#')
  }
}

@OptIn(UnstableApi::class)
internal class ExpoVideoCacheKeyFactory(
  private val context: Context,
  requestHeaders: Map<String, String>,
  private val sourceUrl: String?,
  private val sourceStorageKey: String?
) : CacheKeyFactory {
  private val sanitizedHeaders: Map<String, String> =
    requestHeaders.filterKeys { !it.startsWith("X-AniPlay-", ignoreCase = true) }

  override fun buildCacheKey(dataSpec: DataSpec): String {
    val rawUrl = dataSpec.uri.toString()
    val canonicalUrl = canonicalizeMediaUrlForCache(rawUrl)
    val canonicalSource = sourceUrl?.let { canonicalizeMediaUrlForCache(it) }
    val variantKey = if ((rawUrl == sourceUrl || canonicalUrl == canonicalSource) && sourceStorageKey != null) {
      sourceStorageKey
    } else {
      CacheVariantIndex.storageKey(context, canonicalUrl, sanitizedHeaders)
    }
    return if (variantKey.isEmpty()) {
      canonicalUrl
    } else {
      "$canonicalUrl#$variantKey"
    }
  }
}
`;
});

patchFile('utils/DataSourceUtils.kt', 'ANIPLAY_TIMEOUT_V7', (src) => {
  let out = src;
  if (!out.includes('OkHttpClient')) {
    out = out.replace(
      'import androidx.media3.datasource.okhttp.OkHttpDataSource',
      `import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.TransferListener
import androidx.media3.datasource.okhttp.OkHttpDataSource
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit`
    );
  } else if (!out.includes('androidx.media3.datasource.DataSpec')) {
    out = out.replace(
      'import androidx.media3.datasource.DataSource',
      `import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.TransferListener`
    );
  }
  out = out.replace(
    /\/\/ ANIPLAY_TIMEOUT_V[234567][\s\S]*?(?=@OptIn\(UnstableApi::class\)\s*\r?\nfun buildBaseDataSourceFactory)/,
    '// ANIPLAY_TIMEOUT_V7: Unified HTTP/2 OkHttp + Sliding-Window HLS Prefetch + Selective Segment Cache\n'
  );
  if (!out.includes('ANIPLAY_TIMEOUT_V7')) {
    out = out.replace(
      '@OptIn(UnstableApi::class)\nfun buildBaseDataSourceFactory(',
      '// ANIPLAY_TIMEOUT_V7: Unified HTTP/2 OkHttp + Sliding-Window HLS Prefetch + Selective Segment Cache\n@OptIn(UnstableApi::class)\nfun buildBaseDataSourceFactory('
    );
  }

  out = out.replace(
    /@OptIn\(UnstableApi::class\)\s*\r?\nfun buildBaseDataSourceFactory\([\s\S]*?\r?\n\}\s*\r?\n(?=@OptIn\(UnstableApi::class\)\s*\r?\nfun buildOkHttpDataSourceFactory)/,
    `@OptIn(UnstableApi::class)
fun buildBaseDataSourceFactory(
  context: Context,
  videoSource: VideoSource,
  cacheStorageKey: String? = null
): DataSource.Factory {
  return if (videoSource.uri?.scheme?.startsWith("http") == true) {
    val okHttpFactory = buildOkHttpDataSourceFactory(context, videoSource, cacheStorageKey)
    PrefetchingHlsDataSource.Factory(okHttpFactory, videoSource.headers ?: emptyMap())
  } else {
    DefaultDataSource.Factory(context)
  }
}

`
  );

  out = out.replace(
    /val clientBuilder = [\s\S]*?(?=\r?\n\s*if \(videoSource\.useCaching\))/,
    `  val isHlsUrl = videoSource.uri?.toString()?.let {
    it.contains(".m3u8", ignoreCase = true) || it.contains("/hls/", ignoreCase = true) || it.contains("/master.txt", ignoreCase = true)
  } == true
  val clientBuilder = ExpoVideoHlsPrefetcher.videoOkHttpClient.newBuilder()`
  );
  out = out.replace(
    '  if (videoSource.useCaching) {\n    clientBuilder.addNetworkInterceptor(buildCacheVariantRecorder(context, videoSource, cacheStorageKey))\n  }',
    '  if (videoSource.useCaching && !isHlsUrl) {\n    clientBuilder.addNetworkInterceptor(buildCacheVariantRecorder(context, videoSource, cacheStorageKey))\n  }'
  );
  out = out.replace(
    /val headers = videoSource\.headers(?:\?\.filterKeys[\s\S]*?\})?/,
    'val headers = videoSource.headers?.filterKeys { !it.startsWith("X-AniPlay-", ignoreCase = true) }'
  );

  out = out.replace(
    /@OptIn\(UnstableApi::class\)\s*\r?\nfun buildCacheDataSourceFactory\([\s\S]*?\r?\n\}\s*\r?\n(?=@OptIn\(UnstableApi::class\)\s*\r?\nprivate fun buildCacheVariantRecorder)/,
    `@OptIn(UnstableApi::class)
private class SelectiveHlsSegmentCacheDataSource(
  private val cacheDataSource: DataSource,
  private val directDataSource: DataSource
) : DataSource {
  private var active: DataSource? = null

  override fun addTransferListener(transferListener: TransferListener) {
    cacheDataSource.addTransferListener(transferListener)
    directDataSource.addTransferListener(transferListener)
  }

  override fun open(dataSpec: DataSpec): Long {
    val url = dataSpec.uri.toString()
    val chosen = if (ExpoVideoHlsPrefetcher.isCacheableMediaSegment(url)) cacheDataSource else directDataSource
    active = chosen
    return chosen.open(dataSpec)
  }

  override fun read(buffer: ByteArray, offset: Int, length: Int): Int =
    (active ?: directDataSource).read(buffer, offset, length)

  override fun getUri(): android.net.Uri? = active?.uri

  override fun getResponseHeaders(): Map<String, List<String>> =
    active?.responseHeaders ?: emptyMap()

  override fun close() {
    val cur = active
    active = null
    cur?.close()
  }

  class Factory(
    private val cacheFactory: DataSource.Factory,
    private val directFactory: DataSource.Factory
  ) : DataSource.Factory {
    override fun createDataSource(): DataSource =
      SelectiveHlsSegmentCacheDataSource(cacheFactory.createDataSource(), directFactory.createDataSource())
  }
}

@OptIn(UnstableApi::class)
fun buildCacheDataSourceFactory(
  context: Context,
  videoSource: VideoSource
): DataSource.Factory {
  val rawHeaders = videoSource.headers ?: emptyMap()
  val requestHeaders = rawHeaders.filterKeys { !it.startsWith("X-AniPlay-", ignoreCase = true) }
  val sourceUrl = videoSource.uri?.toString()
  val isHlsUrl = sourceUrl?.let {
    it.contains(".m3u8", ignoreCase = true) || it.contains("/hls/", ignoreCase = true) || it.contains("/master.txt", ignoreCase = true)
  } == true

  if (isHlsUrl) {
    val directFactory = buildBaseDataSourceFactory(context, videoSource, null)
    val cacheFactory = CacheDataSource.Factory().apply {
      setCache(VideoManager.cache.instance)
      setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)
      setCacheKeyFactory(ExpoVideoCacheKeyFactory(context, requestHeaders, sourceUrl, ""))
      setUpstreamDataSourceFactory(directFactory)
    }
    return SelectiveHlsSegmentCacheDataSource.Factory(cacheFactory, directFactory)
  }

  val storageKeyResult = sourceUrl?.let { CacheVariantIndex.storageKeyResult(context, it, requestHeaders) }
  val storageKey = storageKeyResult?.storageKey
  if (storageKeyResult?.cacheable == false) {
    if (sourceUrl != null && storageKey != null) {
      evictCacheEntry(sourceUrl, storageKey)
    }
    return buildBaseDataSourceFactory(context, videoSource, storageKey)
  }
  if (storageKeyResult?.canReadFromCache != true) {
    if (sourceUrl != null && storageKey != null) {
      evictCacheEntry(sourceUrl, storageKey)
    }
  }
  return CacheDataSource.Factory().apply {
    setCache(VideoManager.cache.instance)
    setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)
    setCacheKeyFactory(ExpoVideoCacheKeyFactory(context, requestHeaders, sourceUrl, storageKey))
    setUpstreamDataSourceFactory(buildBaseDataSourceFactory(context, videoSource, storageKey))
  }
}

`
  );
  out = out.replace(
    '    fallbackOnTransportError = videoSource.useCaching',
    '    fallbackOnTransportError = true'
  );
  return out;
});

patchFile('utils/TransportFallbackLoadErrorHandlingPolicy.kt', 'ANIPLAY_RETRY_V5', (src) => {
  let out = src;
  out = out.replace(/\/\/ ANIPLAY_RETRY_V[234]\s*\r?\n/g, '// ANIPLAY_RETRY_V5\n');
  if (!out.includes('override fun getMinimumLoadableRetryCount')) {
    out = out.replace(
      'internal class TransportFallbackLoadErrorHandlingPolicy : DefaultLoadErrorHandlingPolicy() {',
      `// ANIPLAY_RETRY_V5
internal class TransportFallbackLoadErrorHandlingPolicy : DefaultLoadErrorHandlingPolicy() {
  override fun getMinimumLoadableRetryCount(dataType: Int): Int = 3

  private fun isAuthOrTokenExpired(error: Throwable?): Boolean {
    var cause = error
    var depth = 0
    while (cause != null && depth < MAX_CAUSE_DEPTH) {
      if (cause is androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException) {
        if (cause.responseCode == 401 || cause.responseCode == 403 || cause.responseCode == 410) return true
      }
      if (cause.message?.contains("_TOKEN_EXPIRED") == true) return true
      cause = cause.cause
      depth++
    }
    return false
  }

  override fun getRetryDelayMsFor(loadErrorInfo: LoadErrorHandlingPolicy.LoadErrorInfo): Long {
    if (isAuthOrTokenExpired(loadErrorInfo.exception)) {
      return androidx.media3.common.C.TIME_UNSET
    }
    val superDelay = super.getRetryDelayMsFor(loadErrorInfo)
    if (superDelay == androidx.media3.common.C.TIME_UNSET) {
      return androidx.media3.common.C.TIME_UNSET
    }
    val step = (loadErrorInfo.errorCount - 1).coerceIn(0, 3)
    return minOf(superDelay, minOf(900L, 150L * (1 shl step)))
  }`
    );
  } else {
    out = out.replace(
      /override fun getRetryDelayMsFor\(loadErrorInfo: LoadErrorHandlingPolicy\.LoadErrorInfo\): Long \{[\s\S]*?return minOf\(superDelay, minOf\(900L, 150L \* \(1 shl step\)\)\)\s*\}/,
      `private fun isAuthOrTokenExpired(error: Throwable?): Boolean {
    var cause = error
    var depth = 0
    while (cause != null && depth < MAX_CAUSE_DEPTH) {
      if (cause is androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException) {
        if (cause.responseCode == 401 || cause.responseCode == 403 || cause.responseCode == 410) return true
      }
      if (cause.message?.contains("_TOKEN_EXPIRED") == true) return true
      cause = cause.cause
      depth++
    }
    return false
  }

  override fun getRetryDelayMsFor(loadErrorInfo: LoadErrorHandlingPolicy.LoadErrorInfo): Long {
    if (isAuthOrTokenExpired(loadErrorInfo.exception)) {
      return androidx.media3.common.C.TIME_UNSET
    }
    val superDelay = super.getRetryDelayMsFor(loadErrorInfo)
    if (superDelay == androidx.media3.common.C.TIME_UNSET) {
      return androidx.media3.common.C.TIME_UNSET
    }
    val step = (loadErrorInfo.errorCount - 1).coerceIn(0, 3)
    return minOf(superDelay, minOf(900L, 150L * (1 shl step)))
  }`
    );
  }
  if (!out.includes('ANIPLAY_RETRY_V5')) {
    out = out.replace(
      'internal class TransportFallbackLoadErrorHandlingPolicy',
      '// ANIPLAY_RETRY_V5\ninternal class TransportFallbackLoadErrorHandlingPolicy'
    );
  }
  if (!out.includes('java.net.SocketException')) {
    out = out.replace(
      /cause is UnknownHostException \|\|\s*cause is ConnectException(?:\s*\|\|\s*cause is java\.net\.SocketTimeoutException)?/,
      `cause is UnknownHostException ||
        cause is ConnectException ||
        cause is java.net.SocketTimeoutException ||
        cause is java.net.SocketException ||
        cause is java.io.EOFException ||
        cause is javax.net.ssl.SSLException ||
        cause is java.io.InterruptedIOException`
    );
  }
  return out;
});

patchFile('player/VideoPlayer.kt', 'ANIPLAY_ABR_V5', (src) => {
  let out = src;
  if (!out.includes('AdaptiveTrackSelection')) {
    out = out.replace(
      'import androidx.media3.exoplayer.trackselection.DefaultTrackSelector',
      `import androidx.media3.exoplayer.trackselection.AdaptiveTrackSelection
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector
import androidx.media3.exoplayer.upstream.DefaultBandwidthMeter`
    );
  }
  out = out.replace(
    `  val trackSelector = DefaultTrackSelector(context)

  val player = ExoPlayer
    .Builder(context, renderersFactory)
    .apply {
      setLooper(context.mainLooper)
      setLoadControl(loadControl)`,
    `  // ANIPLAY_ABR_V5: Balanced YouTube-style ABR (10s up, 20s down, 20s retain, 25% headroom)
  val trackSelector = DefaultTrackSelector(
    context,
    AdaptiveTrackSelection.Factory(10_000, 20_000, 20_000, 0.75f)
  )
  private val bandwidthMeter = DefaultBandwidthMeter.Builder(context)
    .setInitialBitrateEstimate(1_200_000L)
    .setResetOnNetworkTypeChange(true)
    .build()

  val player = ExoPlayer
    .Builder(context, renderersFactory)
    .apply {
      setLooper(context.mainLooper)
      setLoadControl(loadControl)
      setTrackSelector(trackSelector)
      setBandwidthMeter(bandwidthMeter)`
  );
  out = out.replace(/\/\/ ANIPLAY_ABR_V[234].*/g, '// ANIPLAY_ABR_V5: Balanced YouTube-style ABR (10s up, 20s down, 20s retain, 25% headroom)');
  out = out.replace(
    /AdaptiveTrackSelection\.Factory\([\s\S]*?0\.7[025]f[\s\S]*?\)/,
    'AdaptiveTrackSelection.Factory(10_000, 20_000, 20_000, 0.75f)'
  );
  out = out.replace(
    /\.setInitialBitrateEstimate\((?:250|450|600)_000L\)/,
    '.setInitialBitrateEstimate(1_200_000L)'
  );
  if (!out.includes('ANIPLAY_ABR_V5')) {
    out = out.replace(
      'val trackSelector = DefaultTrackSelector(',
      '// ANIPLAY_ABR_V5\n  val trackSelector = DefaultTrackSelector('
    );
  }
  out = out.replace(
    `      if (player.playbackState == STATE_BUFFERING) {
        return 0.0
      }
      return player.bufferedPosition / 1000.0`,
    `      val posMs = player.bufferedPosition
      return if (posMs >= 0L) posMs / 1000.0 else 0.0`
  );
  return out;
});

patchFile('player/VideoPlayer.kt', 'ANIPLAY_LOCKED_RES_HEIGHT_V4', (src) => {
  let out = src;
  if (!out.includes('TrackSelectionOverride')) {
    out = out.replace(
      'import androidx.media3.common.TrackSelectionParameters',
      'import androidx.media3.common.TrackSelectionOverride\nimport androidx.media3.common.TrackSelectionParameters'
    );
  }

  const helperCode = `  // ANIPLAY_LOCKED_RES_HEIGHT_V4: Deterministic Media3 TrackSelectionOverride + Immediate Buffer Flush
  private fun normalizeConsumerResHeight(width: Int, height: Int): Int {
    return when {
      width >= 3600 || height >= 2000 -> 2160
      width >= 2400 || height >= 1300 -> 1440
      width >= 1600 || height >= 800 -> 1080
      width >= 1100 || height >= 650 -> 720
      width >= 700 || height >= 430 -> 480
      width >= 450 || height >= 240 -> 360
      else -> height
    }
  }

  private fun applyVideoTrackSelectionParameters(flushIfChanged: Boolean) {
    val targetH = lockedResolutionHeight
    val maxRes = maxResolution
    appContext?.mainQueue?.launch {
      val builder = (player.trackSelectionParameters as? DefaultTrackSelector.Parameters)?.buildUpon()
        ?: trackSelector.buildUponParameters()
      builder.clearOverridesOfType(C.TRACK_TYPE_VIDEO)
      builder.clearVideoSizeConstraints()

      var shouldFlush = false
      if (targetH != null && targetH > 0) {
        var appliedOverride = false
        var minMatchedH = Int.MAX_VALUE
        var maxMatchedH = 0

        for (group in player.currentTracks.groups) {
          if (group.type != C.TRACK_TYPE_VIDEO) continue
          val exactIndices = ArrayList<Int>(group.length)
          val candidateHeights = ArrayList<Pair<Int, Int>>(group.length)
          for (i in 0 until group.length) {
            if (!group.isTrackSupported(i)) continue
            val fmt = group.getTrackFormat(i)
            val normH = normalizeConsumerResHeight(fmt.width, fmt.height)
            if (normH == targetH || fmt.height == targetH) {
              exactIndices.add(i)
              if (fmt.height > 0) {
                minMatchedH = minOf(minMatchedH, fmt.height)
                maxMatchedH = maxOf(maxMatchedH, fmt.height)
              }
            } else if (normH > 0) {
              candidateHeights.add(i to normH)
            }
          }
          val chosenIndices = if (exactIndices.isNotEmpty()) {
            exactIndices
          } else if (candidateHeights.isNotEmpty()) {
            val bestBelow = candidateHeights.filter { it.second <= targetH }.maxByOrNull { it.second }?.second
            val fallbackH = bestBelow ?: candidateHeights.minByOrNull { it.second }!!.second
            candidateHeights.filter { it.second == fallbackH }.map { it.first }
          } else {
            emptyList()
          }
          if (chosenIndices.isNotEmpty()) {
            builder.addOverride(TrackSelectionOverride(group.mediaTrackGroup, chosenIndices))
            appliedOverride = true
          }
        }

        if (appliedOverride && maxMatchedH > 0 && minMatchedH != Int.MAX_VALUE) {
          builder.setMaxVideoSize(8192, maxMatchedH)
          builder.setMinVideoSize(0, (minMatchedH * 0.85).toInt().coerceAtLeast(1))
        } else {
          builder.setMaxVideoSize(8192, targetH)
          builder.setMinVideoSize(0, (targetH * 0.70).toInt().coerceAtLeast(1))
        }
        builder.setExceedVideoConstraintsIfNecessary(false)

        if (flushIfChanged && !isLoadingNewSource && player.playbackState == Player.STATE_READY) {
          val curFmt = currentVideoTrack?.format
          val curNorm = if (curFmt != null) normalizeConsumerResHeight(curFmt.width, curFmt.height) else 0
          if (curNorm != targetH) {
            shouldFlush = true
          }
        }
      } else {
        builder.setExceedVideoConstraintsIfNecessary(true)
        if (maxRes != null) {
          builder.setMaxVideoSize(maxRes.width, maxRes.height)
        }
      }

      player.trackSelectionParameters = builder.build()
      if (shouldFlush) {
        try {
          val pos = player.currentPosition.coerceAtLeast(0L)
          player.seekTo(pos)
        } catch (_: Throwable) {}
      }
    }
  }

  var lockedResolutionHeight: Int? = null
    set(value) {
      val normalized = value?.takeIf { it > 0 }
      val changed = field != normalized
      field = normalized
      applyVideoTrackSelectionParameters(flushIfChanged = changed && normalized != null)
    }

  var maxResolution: VideoSize? = null`;

  if (/\/\/ ANIPLAY_LOCKED_RES_HEIGHT_V[123]/.test(out)) {
    out = out.replace(
      /\s*\/\/ ANIPLAY_LOCKED_RES_HEIGHT_V[123][\s\S]*?(?=\r?\n\s*var keepScreenOnWhilePlaying)/,
      '\n' + helperCode + `\n    set(value) {
      val normalized = value?.takeIf { it.width > 0 && it.height > 0 }
      if (value != null && normalized == null) {
        appContext?.jsLogger?.warn("[expo-video] Ignoring invalid \`maxResolution\` (\${value.width}x\${value.height}): \`width\` and \`height\` must both be greater than zero. Clearing the resolution limit.")
      }
      field = normalized
      applyVideoTrackSelectionParameters(flushIfChanged = false)
    }`
    );
  } else {
    out = out.replace(
      /\s*var maxResolution: VideoSize\? = null[\s\S]*?(?=\r?\n\s*var keepScreenOnWhilePlaying)/,
      '\n' + helperCode + `\n    set(value) {
      val normalized = value?.takeIf { it.width > 0 && it.height > 0 }
      if (value != null && normalized == null) {
        appContext?.jsLogger?.warn("[expo-video] Ignoring invalid \`maxResolution\` (\${value.width}x\${value.height}): \`width\` and \`height\` must both be greater than zero. Clearing the resolution limit.")
      }
      field = normalized
      applyVideoTrackSelectionParameters(flushIfChanged = false)
    }`
    );
  }

  if (!out.includes('if (lockedResolutionHeight != null)')) {
    out = out.replace(
      '      availableVideoTracks = tracks.toVideoTracks(hlsManifest)\n      refreshPlaybackInfo()',
      `      availableVideoTracks = tracks.toVideoTracks(hlsManifest)
      if (lockedResolutionHeight != null) {
        applyVideoTrackSelectionParameters(flushIfChanged = false)
      }
      refreshPlaybackInfo()`
    );
  }
  return out;
});

patchFile('VideoModule.kt', 'ANIPLAY_LOCKED_RES_HEIGHT_V1', (src) => {
  if (!src.includes('Property("maxResolution")')) return src;
  return src.replace(
    `      Property("maxResolution")`,
    `      // ANIPLAY_LOCKED_RES_HEIGHT_V1
      Property("lockedResolutionHeight")
        .get { ref: VideoPlayer ->
          ref.lockedResolutionHeight
        }
        .set { ref: VideoPlayer, lockedHeight: Int? ->
          ref.lockedResolutionHeight = lockedHeight
        }

      Property("maxResolution")`
  );
});

patchFile('player/FirstFrameEventGenerator.kt', 'ANIPLAY_FIRST_FRAME_SAFETY_V1', (src) => {
  let out = src;
  if (!out.includes('android.os.Handler')) {
    out = out.replace(
      'import androidx.annotation.MainThread',
      'import android.os.Handler\nimport android.os.Looper\nimport androidx.annotation.MainThread'
    );
  }
  out = out.replace(
    '  private var hasPendingOnFirstFrame = false',
    `  // ANIPLAY_FIRST_FRAME_SAFETY_V1
  private var hasPendingOnFirstFrame = false
  private val pendingFirstFrameHandler = Handler(Looper.getMainLooper())
  private val pendingFirstFrameFallback = Runnable {
    val vp = videoPlayerReference.get() ?: return@Runnable
    if (hasPendingOnFirstFrame && vp.player.playbackState == Player.STATE_READY) {
      maybeCallOnFirstFrameRendered()
    }
  }`
  );
  out = out.replace(
    `  fun release() {
    videoPlayerReference.get()?.removeListener(this)`,
    `  fun release() {
    pendingFirstFrameHandler.removeCallbacks(pendingFirstFrameFallback)
    videoPlayerReference.get()?.removeListener(this)`
  );
  out = out.replace(
    `    } else {
      hasPendingOnFirstFrame = true
    }`,
    `    } else {
      hasPendingOnFirstFrame = true
      pendingFirstFrameHandler.removeCallbacks(pendingFirstFrameFallback)
      val vp = videoPlayerReference.get()
      if (vp != null && vp.player.surfaceSize.width > 0 && vp.player.surfaceSize.height > 0) {
        pendingFirstFrameHandler.postDelayed(pendingFirstFrameFallback, 140L)
      }
    }`
  );
  out = out.replace(
    `  override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
    hasSentFirstFrameForCurrentMediaItem = false`,
    `  override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
    pendingFirstFrameHandler.removeCallbacks(pendingFirstFrameFallback)
    hasSentFirstFrameForCurrentMediaItem = false`
  );
  out = out.replace(
    `  private fun maybeCallOnFirstFrameRendered() {`,
    `  private fun maybeCallOnFirstFrameRendered() {
    pendingFirstFrameHandler.removeCallbacks(pendingFirstFrameFallback)`
  );
  return out;
});

patchFile('managers/VideoManager.kt', 'ANIPLAY_PIP_TASK_STOP_V1', (src) => {
  let out = src;
  out = out.replace(
    `  private fun handleVideoPause(videoView: VideoView) {
    videoView.videoPlayer?.player?.let { player ->
      if (player.isPlaying) {
        player.pause()
        videoView.wasAutoPaused = true
      }
    }
  }
}`,
    `  private fun handleVideoPause(videoView: VideoView) {
    videoView.videoPlayer?.player?.let { player ->
      if (player.isPlaying) {
        player.pause()
        videoView.wasAutoPaused = true
      }
    }
  }

  // ANIPLAY_PIP_TASK_STOP_V1
  fun pauseAndStopAllPlayers(stopPlayback: Boolean = false) {
    for (playerWrapper in videoPlayersToVideoViews.keys.toList()) {
      try {
        val exo = playerWrapper.player
        exo.playWhenReady = false
        exo.pause()
        if (stopPlayback) {
          exo.stop()
          exo.clearMediaItems()
        }
      } catch (_: Throwable) {}
    }
    for (view in videoViews.values.toList()) {
      try {
        view.videoPlayer?.player?.let { exo ->
          exo.playWhenReady = false
          exo.pause()
          view.wasAutoPaused = true
          if (stopPlayback) {
            exo.stop()
            exo.clearMediaItems()
          }
        }
      } catch (_: Throwable) {}
    }
  }
}`
  );
  return out;
});

patchFile('playbackService/ExpoVideoPlaybackService.kt', 'ANIPLAY_SERVICE_TASK_STOP_V1', (src) => {
  let out = src;
  out = out.replace(
    `  override fun onTaskRemoved(rootIntent: Intent?) {
    cleanup()
    stopSelf()
  }`,
    `  // ANIPLAY_SERVICE_TASK_STOP_V1
  override fun onTaskRemoved(rootIntent: Intent?) {
    try {
      expo.modules.video.managers.VideoManager.pauseAndStopAllPlayers(stopPlayback = true)
    } catch (_: Throwable) {}
    cleanup()
    stopSelf()
  }`
  );
  out = out.replace(
    `      val sessionsToRelease = mediaSessions.values.toList()
      mediaSessions.clear()`,
    `      for (player in mediaSessions.keys.toList()) {
        try {
          player.playWhenReady = false
          player.pause()
          player.stop()
        } catch (_: Throwable) {}
      }
      val sessionsToRelease = mediaSessions.values.toList()
      mediaSessions.clear()`
  );
  return out;
});

patchFile('player/VideoPlayer.kt', 'ANIPLAY_SPEED_SAFE_V1', (src) => {
  let out = src;
  if (!out.includes('import android.os.Looper')) {
    out = out.replace(
      'import android.media.MediaMetadataRetriever',
      'import android.media.MediaMetadataRetriever\nimport android.os.Looper'
    );
  }
  out = out.replace(
    `  private var renderersFactory = DefaultRenderersFactory(context)
    .forceEnableMediaCodecAsynchronousQueueing()
    .setEnableDecoderFallback(true)`,
    `  // ANIPLAY_SPEED_SAFE_V1: Avoid forced experimental MediaCodec async queueing stalls on operating-rate changes and use SonicAudioProcessor cleanly
  private var renderersFactory = DefaultRenderersFactory(context)
    .setEnableDecoderFallback(true)
    .setEnableAudioOutputPlaybackParameters(false)`
  );
  out = out.replace(
    `  var preservesPitch = false
    set(preservesPitch) {
      field = preservesPitch
      appContext?.mainQueue?.launch {
        playbackParameters = applyPitchCorrection(playbackParameters)
      }
    }`,
    `  @Volatile var preservesPitch = false
    set(value) {
      if (field == value) return
      field = value
      appContext?.mainQueue?.launch {
        playbackParameters = applyPitchCorrection(playbackParameters)
      }
    }`
  );
  out = out.replace(
    `  var playbackParameters by IgnoreSameSet(
    PlaybackParameters.DEFAULT,
    propertyMapper = { applyPitchCorrection(it) }
  ) { new: PlaybackParameters, old: PlaybackParameters ->
    appContext.mainQueue.launch {
      player.playbackParameters = new
    }

    if (old.speed != new.speed) {
      sendEvent(PlayerEvent.PlaybackRateChanged(new.speed, old.speed))
    }
  }`,
    `  var playbackParameters by IgnoreSameSet(
    PlaybackParameters.DEFAULT,
    propertyMapper = { applyPitchCorrection(it) }
  ) { new: PlaybackParameters, old: PlaybackParameters ->
    if (Looper.myLooper() == Looper.getMainLooper()) {
      if (player.playbackParameters != new) {
        player.playbackParameters = new
      }
    } else {
      appContext.mainQueue.launch {
        if (player.playbackParameters != new) {
          player.playbackParameters = new
        }
      }
    }

    if (old.speed != new.speed) {
      sendEvent(PlayerEvent.PlaybackRateChanged(new.speed, old.speed))
    }
  }`
  );
  return out;
});

patchFile('VideoModule.kt', 'ANIPLAY_SPEED_MODULE_V1', (src) => {
  return src.replace(
    `      Property("playbackRate")
        .get { ref: VideoPlayer ->
          ref.playbackParameters.speed
        }
        .set { ref: VideoPlayer, playbackRate: Float ->
          val pitch = if (ref.preservesPitch) {
            1f
          } else {
            playbackRate
          }
          ref.playbackParameters = PlaybackParameters(playbackRate, pitch)
        }`,
    `      // ANIPLAY_SPEED_MODULE_V1: Marshal playbackParameters updates strictly onto mainQueue with finite clamping
      Property("playbackRate")
        .get { ref: VideoPlayer ->
          ref.playbackParameters.speed
        }
        .set { ref: VideoPlayer, playbackRate: Float ->
          val safeRate = if (playbackRate.isNaN() || playbackRate.isInfinite()) 1f else playbackRate.coerceIn(0.25f, 4.0f)
          appContext.mainQueue.launch {
            val pitch = if (ref.preservesPitch) 1f else safeRate
            ref.playbackParameters = PlaybackParameters(safeRate, pitch)
          }
        }`
  );
});
