// Shared playback bandwidth contention gate.
// Defers speculative background scrapes, mirror pre-warms, and next-episode
// prefetches whenever active playback buffer is low (< 12s) or rebuffering.

const listeners = new Set();
const gateSubscribers = new Set();
let lastHealthyEmitted = null;

const gateState = {
  hasActiveUrl: false,
  bufferedAheadSec: 0,
  playbackRate: 1.0,
  isBuffering: false,
  updatedAt: 0,
};

function notifyGateChange() {
  listeners.forEach((fn) => {
    try { fn(); } catch (_) { }
  });
  const healthy = isBufferHealthy();
  if (lastHealthyEmitted !== healthy) {
    lastHealthyEmitted = healthy;
    gateSubscribers.forEach((fn) => {
      try { fn(healthy); } catch (_) { }
    });
  }
}

export function subscribePlaybackBufferGate(listener) {
  if (typeof listener !== 'function') return () => {};
  gateSubscribers.add(listener);
  try {
    const healthy = isBufferHealthy();
    lastHealthyEmitted = healthy;
    listener(healthy);
  } catch (_) { }
  return () => {
    gateSubscribers.delete(listener);
  };
}

export function resetPlaybackBufferState() {
  gateState.hasActiveUrl = false;
  gateState.bufferedAheadSec = 0;
  gateState.playbackRate = 1.0;
  gateState.isBuffering = false;
  gateState.updatedAt = Date.now();
  notifyGateChange();
}

export function updatePlaybackBufferState({ bufferedAheadSec, isBuffering, hasActiveUrl, playbackRate } = {}) {
  let changed = false;
  if (typeof hasActiveUrl === 'boolean' && gateState.hasActiveUrl !== hasActiveUrl) {
    gateState.hasActiveUrl = hasActiveUrl;
    changed = true;
  }
  if (typeof playbackRate === 'number' && Number.isFinite(playbackRate) && playbackRate > 0) {
    const clampedRate = Math.max(0.25, Math.min(4.0, playbackRate));
    if (Math.abs(clampedRate - gateState.playbackRate) >= 0.05) {
      gateState.playbackRate = clampedRate;
      changed = true;
    }
  }
  if (typeof isBuffering === 'boolean' && gateState.isBuffering !== isBuffering) {
    gateState.isBuffering = isBuffering;
    changed = true;
  }
  if (typeof bufferedAheadSec === 'number' && Number.isFinite(bufferedAheadSec)) {
    const threshold = Math.min(24, 12 * Math.max(1, gateState.playbackRate || 1));
    const clamped = Math.max(0, bufferedAheadSec);
    if (
      Math.abs(clamped - gateState.bufferedAheadSec) >= 0.5 ||
      (clamped >= threshold && gateState.bufferedAheadSec < threshold) ||
      (clamped < threshold && gateState.bufferedAheadSec >= threshold)
    ) {
      gateState.bufferedAheadSec = clamped;
      changed = true;
    }
  }
  gateState.updatedAt = Date.now();
  if (changed) {
    notifyGateChange();
  }
}

export function isInPlaybackRedZone() {
  if (!gateState.hasActiveUrl) return false;
  if (gateState.isBuffering) return true;
  const threshold = Math.min(24, 12 * Math.max(1, gateState.playbackRate || 1));
  return gateState.bufferedAheadSec < threshold;
}

export function isBufferHealthy() {
  return !isInPlaybackRedZone();
}

/**
 * Waits until playback forward buffer >= 12s (not buffering) or maxWaitMs elapses.
 * Resolves immediately if no active playback stream is running.
 */
export function waitForHealthyBuffer(maxWaitMs = 8000, settleDelayMs = 250) {
  return new Promise((resolve) => {
    if (isBufferHealthy()) {
      if (settleDelayMs > 0) {
        setTimeout(() => resolve(isBufferHealthy()), settleDelayMs);
      } else {
        resolve(true);
      }
      return;
    }

    let settled = false;
    let maxTimer = null;
    let settleTimer = null;

    const finish = (healthy) => {
      if (settled) return;
      settled = true;
      listeners.delete(onState);
      if (maxTimer) clearTimeout(maxTimer);
      if (settleTimer) clearTimeout(settleTimer);
      resolve(healthy);
    };

    const onState = () => {
      if (isBufferHealthy()) {
        if (settleDelayMs > 0) {
          if (!settleTimer) {
            settleTimer = setTimeout(() => finish(true), settleDelayMs);
          }
        } else {
          finish(true);
        }
      }
    };

    listeners.add(onState);
    maxTimer = setTimeout(() => finish(isBufferHealthy()), Math.max(200, maxWaitMs));
  });
}
