package com.aniplay.aniplay

import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import org.json.JSONObject
import java.net.Inet4Address
import java.net.InetAddress
import java.net.URLEncoder
import java.net.UnknownHostException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/**
 * Shared OkHttp DNS resolver with sinkhole filtering and DNS-over-HTTPS (DoH) fallback.
 *
 * When carrier/Private DNS/AdGuard blocks a CDN domain by throwing UnknownHostException
 * or returning sinkhole addresses (0.0.0.0, ::, 127.x), this resolver transparently
 * resolves valid A/AAAA records via Cloudflare (1.1.1.1 / 1.0.0.1) and Google (8.8.8.8)
 * literal-IP DoH endpoints, caching answers in memory so playback and scraping do not stall.
 */
object AniPlayResilientDns : Dns {
  private const val MIN_TTL_MS = 60_000L
  private const val MAX_TTL_MS = 300_000L
  private const val NEGATIVE_TTL_MS = 20_000L
  private const val MAX_CACHE_ENTRIES = 512

  private data class CacheEntry(
    val addresses: List<InetAddress>,
    val expiresAtMs: Long,
  )

  private val dohCache = ConcurrentHashMap<String, CacheEntry>()
  private val negativeCache = ConcurrentHashMap<String, Long>()
  private val hostLocks = ConcurrentHashMap<String, Any>()

  private val dohClient: OkHttpClient by lazy {
    OkHttpClient.Builder()
      .dns(Dns.SYSTEM) // Literal IPs only — never recurse into AniPlayResilientDns
      .protocols(listOf(Protocol.HTTP_2, Protocol.HTTP_1_1))
      .connectTimeout(2500, TimeUnit.MILLISECONDS)
      .readTimeout(3000, TimeUnit.MILLISECONDS)
      .retryOnConnectionFailure(true)
      .build()
  }

  private val DOH_ENDPOINTS = listOf(
    "https://1.1.1.1/dns-query",
    "https://1.0.0.1/dns-query",
    "https://8.8.8.8/resolve",
    "https://8.8.4.4/resolve",
  )

  private fun isIpLiteral(hostname: String): Boolean {
    if (hostname.contains(':')) return true
    val parts = hostname.split('.')
    if (parts.size != 4) return false
    return parts.all { p ->
      p.isNotEmpty() && p.length <= 3 && p.all { it.isDigit() } && (p.toIntOrNull() in 0..255)
    }
  }

  private fun isSinkholeOrInvalid(addr: InetAddress, forHostname: String): Boolean {
    if (addr.isMulticastAddress) return true
    if (forHostname.equals("localhost", ignoreCase = true)) return false
    val lowerHost = forHostname.lowercase()
    val isLocalDomain = lowerHost.endsWith(".local") || lowerHost.endsWith(".lan")
    if (addr.isAnyLocalAddress || addr.isLoopbackAddress || addr.isLinkLocalAddress) return true
    // Reject RFC1918 site-local DNS hijacks (e.g., router/captive-portal returning 192.168.4.1 for public CDNs)
    if (!isLocalDomain && addr.isSiteLocalAddress) return true
    val hostAddr = addr.hostAddress?.lowercase()?.trim() ?: return false
    return hostAddr == "0.0.0.0" ||
      hostAddr == "::" ||
      hostAddr == "0:0:0:0:0:0:0:0" ||
      hostAddr == "::1" ||
      hostAddr == "0:0:0:0:0:0:0:1" ||
      hostAddr.startsWith("127.")
  }

  private fun sortPreferIPv4(addrs: List<InetAddress>): List<InetAddress> {
    if (addrs.size <= 1) return addrs
    return addrs.sortedBy { if (it is Inet4Address) 0 else 1 }
  }

  private fun parseIpv4Bytes(ip: String): ByteArray? {
    val parts = ip.trim().split('.')
    if (parts.size != 4) return null
    val out = ByteArray(4)
    for (i in 0 until 4) {
      val v = parts[i].toIntOrNull() ?: return null
      if (v !in 0..255) return null
      out[i] = v.toByte()
    }
    return out
  }

  private fun parseIpv6Bytes(ip: String): ByteArray? {
    val clean = ip.trim().substringBefore('%')
    if (!clean.contains(':')) return null
    val doubleColonIdx = clean.indexOf("::")
    if (doubleColonIdx != clean.lastIndexOf("::")) return null

    val leftParts: List<String>
    val rightParts: List<String>
    if (doubleColonIdx >= 0) {
      val leftStr = clean.substring(0, doubleColonIdx)
      val rightStr = clean.substring(doubleColonIdx + 2)
      leftParts = if (leftStr.isEmpty()) emptyList() else leftStr.split(':')
      rightParts = if (rightStr.isEmpty()) emptyList() else rightStr.split(':')
      if (leftParts.size + rightParts.size > 7) return null
    } else {
      leftParts = clean.split(':')
      rightParts = emptyList()
      if (leftParts.size != 8) return null
    }

    val zeroGroups = 8 - (leftParts.size + rightParts.size)
    if (zeroGroups < 0) return null
    val groups = ArrayList<Int>(8)
    for (p in leftParts) {
      val v = p.toIntOrNull(16) ?: return null
      if (v !in 0..0xFFFF) return null
      groups.add(v)
    }
    repeat(zeroGroups) { groups.add(0) }
    for (p in rightParts) {
      val v = p.toIntOrNull(16) ?: return null
      if (v !in 0..0xFFFF) return null
      groups.add(v)
    }
    if (groups.size != 8) return null
    val out = ByteArray(16)
    for (i in 0 until 8) {
      out[i * 2] = ((groups[i] shr 8) and 0xFF).toByte()
      out[i * 2 + 1] = (groups[i] and 0xFF).toByte()
    }
    return out
  }

  private fun parseNumericAddress(hostname: String, ipStr: String): InetAddress? {
    val ipv4 = parseIpv4Bytes(ipStr)
    if (ipv4 != null) {
      return try {
        InetAddress.getByAddress(hostname, ipv4)
      } catch (_: Throwable) {
        null
      }
    }
    val ipv6 = parseIpv6Bytes(ipStr)
    if (ipv6 != null) {
      return try {
        InetAddress.getByAddress(hostname, ipv6)
      } catch (_: Throwable) {
        null
      }
    }
    return null
  }

  private fun queryDoh(hostname: String, rrType: String): Pair<List<InetAddress>, Long> {
    val enc = try {
      URLEncoder.encode(hostname, "UTF-8")
    } catch (_: Throwable) {
      hostname
    }
    val wantType = if (rrType == "AAAA") 28 else 1

    for (endpoint in DOH_ENDPOINTS) {
      try {
        val url = "$endpoint?name=$enc&type=$rrType"
        val req = Request.Builder()
          .url(url)
          .header("Accept", "application/dns-json")
          .build()
        dohClient.newCall(req).execute().use { resp ->
          if (!resp.isSuccessful) continue
          val bodyStr = resp.body?.string() ?: continue
          val root = JSONObject(bodyStr)
          val answers = root.optJSONArray("Answer") ?: continue
          val resolved = ArrayList<InetAddress>(answers.length())
          var minTtlSec = 120L

          for (i in 0 until answers.length()) {
            val item = answers.optJSONObject(i) ?: continue
            val t = item.optInt("type", -1)
            if (t != wantType) continue
            val data = item.optString("data", "").trim()
            if (data.isEmpty()) continue
            val addr = parseNumericAddress(hostname, data) ?: continue
            if (!isSinkholeOrInvalid(addr, hostname)) {
              resolved.add(addr)
              val ttl = item.optLong("TTL", 120L)
              if (ttl > 0 && ttl < minTtlSec) minTtlSec = ttl
            }
          }

          if (resolved.isNotEmpty()) {
            val ttlMs = (minTtlSec * 1000L).coerceIn(MIN_TTL_MS, MAX_TTL_MS)
            return Pair(resolved, ttlMs)
          }
        }
      } catch (_: Throwable) {
        // Try next DoH endpoint
      }
    }
    return Pair(emptyList(), NEGATIVE_TTL_MS)
  }

  private fun resolveViaDohWithLock(key: String, hostname: String): List<InetAddress> {
    val lock = hostLocks.computeIfAbsent(key) { Any() }
    return synchronized(lock) {
      val now = System.currentTimeMillis()
      val cached = dohCache[key]
      if (cached != null && now < cached.expiresAtMs && cached.addresses.isNotEmpty()) {
        return@synchronized cached.addresses
      }
      val negUntil = negativeCache[key]
      if (negUntil != null && now < negUntil) {
        return@synchronized emptyList()
      }

      var (addrs, ttlMs) = queryDoh(hostname, "A")
      if (addrs.isEmpty()) {
        val v6 = queryDoh(hostname, "AAAA")
        addrs = v6.first
        ttlMs = v6.second
      }

      if (addrs.isNotEmpty()) {
        val sorted = sortPreferIPv4(addrs)
        if (dohCache.size >= MAX_CACHE_ENTRIES) {
          dohCache.clear()
        }
        dohCache[key] = CacheEntry(sorted, System.currentTimeMillis() + ttlMs)
        negativeCache.remove(key)
        sorted
      } else {
        negativeCache[key] = System.currentTimeMillis() + NEGATIVE_TTL_MS
        emptyList()
      }
    }
  }

  @Throws(UnknownHostException::class)
  override fun lookup(hostname: String): List<InetAddress> {
    val trimmed = hostname.trim()
    if (trimmed.isEmpty()) throw UnknownHostException("Empty hostname")

    if (isIpLiteral(trimmed) || trimmed.equals("localhost", ignoreCase = true)) {
      return Dns.SYSTEM.lookup(trimmed)
    }

    val key = trimmed.lowercase()
    val now = System.currentTimeMillis()
    val cachedDoh = dohCache[key]
    if (cachedDoh != null && now < cachedDoh.expiresAtMs && cachedDoh.addresses.isNotEmpty()) {
      return cachedDoh.addresses
    }

    val systemValid = try {
      Dns.SYSTEM.lookup(trimmed).filter { !isSinkholeOrInvalid(it, trimmed) }
    } catch (_: Throwable) {
      emptyList()
    }
    if (systemValid.isNotEmpty()) {
      return sortPreferIPv4(systemValid)
    }

    // System DNS either failed or returned sinkholed addresses (0.0.0.0 / :: / 127.x) -> bypass via DoH
    val dohAddrs = resolveViaDohWithLock(key, trimmed)
    if (dohAddrs.isNotEmpty()) {
      return dohAddrs
    }

    throw UnknownHostException("Unable to resolve host via System DNS or DoH: $trimmed")
  }
}
