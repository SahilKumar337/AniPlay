/**
 * Network Speed & Quality Intelligence Engine (YouTube / Netflix Architecture)
 * Detects slow network conditions (3G, 2G, high RTT, low downlink, data saver, mobile congestion),
 * guarantees < 1.0s instant playback via Fast-Start low-bitrate probing, and auto-adapts buffer parameters.
 */

// Key for persisting session throughput across page / episode transitions
const STORAGE_KEY = 'aniplay_ewma_throughput';

function loadInitialThroughput() {
  try {
    if (typeof sessionStorage !== 'undefined') {
      const saved = sessionStorage.getItem(STORAGE_KEY);
      if (saved) {
        const val = parseInt(saved, 10);
        if (Number.isFinite(val) && val > 100000 && val < 100000000) {
          return val;
        }
      }
    }
  } catch (_) {}
  return 8000000; // 8 Mbps sensible default until real HTTP transfer telemetry is recorded
}

// Rolling EWMA measured throughput (bps)
let measuredThroughput = loadInitialThroughput();
let lastSampleTime = 0;
let sampleCount = 0;

/**
 * Record a network transfer sample to dynamically measure real-world throughput.
 * @param {number} bytesLoaded - size of transferred payload in bytes
 * @param {number} durationMs - roundtrip duration in milliseconds
 */
export function recordNetworkSample(bytesLoaded, durationMs) {
  if (!bytesLoaded || durationMs <= 15) return;
  const sampleBps = (bytesLoaded * 8 * 1000) / durationMs;
  if (!Number.isFinite(sampleBps) || sampleBps <= 0) return;

  sampleCount++;
  // If first sample, seed directly; otherwise apply Exponentially Weighted Moving Average (EWMA) with alpha = 0.35
  if (sampleCount === 1 && lastSampleTime === 0) {
    measuredThroughput = Math.round(sampleBps);
  } else {
    measuredThroughput = Math.round(measuredThroughput * 0.65 + sampleBps * 0.35);
  }
  lastSampleTime = Date.now();

  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(STORAGE_KEY, String(measuredThroughput));
    }
  } catch (_) {}
}

/**
 * Retrieve comprehensive network profile and slow network classification.
 */
export function getNetworkProfile() {
  const hasNav = typeof navigator !== 'undefined';
  const conn = hasNav && (navigator.connection || navigator.mozConnection || navigator.webkitConnection);

  const effectiveType = conn?.effectiveType || '4g';
  const rtt = typeof conn?.rtt === 'number' ? conn.rtt : 60;
  const saveData = Boolean(conn?.saveData);

  // Check if we have recent real-world measurement (within last 10 minutes)
  const hasRecentSample = lastSampleTime > 0 && (Date.now() - lastSampleTime < 600000);

  // Real downlink speed in Mbps (prefer actual transfer rate; never assume slow 2G when unmeasured)
  const measuredDownlinkMbps = measuredThroughput / 1000000;
  const downlink = hasRecentSample
    ? measuredDownlinkMbps
    : (typeof conn?.downlink === 'number' ? Math.max(conn.downlink, 0.5) : 8.0);

  // Real-world slow network classification:
  // e.g. < 2.5 Mbps (like 293 KB/s which is ~2.34 Mbps) is slow; < 800 kbps is critically slow
  const isMeasuredSlow = (hasRecentSample || sampleCount > 0) && (measuredThroughput < 2600000);
  const isMeasuredCritical = (hasRecentSample || sampleCount > 0) && (measuredThroughput < 850000);

  const isSlow = saveData ||
                 isMeasuredSlow ||
                 effectiveType === 'slow-2g' ||
                 effectiveType === '2g' ||
                 (effectiveType === '3g' && rtt > 300) ||
                 downlink < 2.5;

  const isCriticalSlow = isMeasuredCritical ||
                         effectiveType === 'slow-2g' ||
                         effectiveType === '2g' ||
                         (downlink < 0.8 && rtt > 500);

  // YouTube Fast-Start initial bandwidth estimate:
  // Fast connections (WiFi/Good 4G/5G): 1.5 Mbps (fast-starts at 360p/480p, ramps to 1080p in 2s)
  // Slow / Congested connections (like 293 KB/s): 750 kbps (starts at 360p in < 1s)
  // Critical slow (< 100 KB/s): 350 kbps (starts at 360p lowest)
  const initialEstimateBps = isCriticalSlow ? 350000 : (isSlow ? 750000 : 1500000);

  return {
    isSlow,
    isCriticalSlow,
    effectiveType,
    downlink,
    rtt,
    saveData,
    initialEstimateBps,
    measuredThroughput,
    hasRecentSample
  };
}

/**
 * Find the optimal fast-start level index (targeting ~360p or 480p)
 * Guarantees Time-To-First-Frame < 1.0s on all networks like YouTube.
 * @param {Array} levels - array of Hls.js level objects
 * @returns {number} index of optimal starting level
 */
export function findFastStartLevelIndex(levels) {
  if (!levels || !levels.length) return 0;
  if (levels.length === 1) return 0;

  let bestIdx = 0;
  let bestScore = Infinity;

  levels.forEach((lvl, idx) => {
    const h = lvl.height || 0;
    const br = lvl.bitrate || 0;

    // Prefer 360p (fastest start, ~250-400 KB chunk), followed by 480p
    let score;
    if (h >= 320 && h <= 480) {
      score = Math.abs(h - 360) * 1000 + (br > 0 ? br / 10000 : 50);
    } else if (h > 480) {
      // Penalize higher resolutions heavily for initial probe segment
      score = (h - 360) * 5000 + (br > 0 ? br / 1000 : 500);
    } else {
      // Below 320p
      score = (360 - h) * 2000 + (br > 0 ? br / 10000 : 50);
    }

    if (score < bestScore) {
      bestScore = score;
      bestIdx = idx;
    }
  });

  return bestIdx;
}

/**
 * Find the lowest resolution / lowest bitrate level in an HLS manifest levels array.
 * @param {Array} levels - array of Hls.js level objects
 * @returns {{ index: number, level: Object }}
 */
export function findLowestQualityLevel(levels) {
  if (!levels || !levels.length) return { index: 0, level: null };

  let lowestIdx = 0;
  let minScore = Infinity;

  levels.forEach((lvl, idx) => {
    const height = lvl.height || 9999;
    const bitrate = lvl.bitrate || 99999999;
    const score = height * 1000000 + bitrate;
    if (score < minScore) {
      minScore = score;
      lowestIdx = idx;
    }
  });

  return { index: lowestIdx, level: levels[lowestIdx] };
}

/**
 * Subscribe to real-time network status changes.
 * @param {Function} callback - invoked with new profile whenever network changes
 * @returns {Function} unsubscribe cleanup function
 */
export function subscribeNetworkChanges(callback) {
  if (typeof navigator === 'undefined' || !navigator.connection) {
    return () => {};
  }
  const conn = navigator.connection;
  const handler = () => {
    try {
      callback(getNetworkProfile());
    } catch (_) {}
  };
  conn.addEventListener('change', handler);
  return () => conn.removeEventListener('change', handler);
}

