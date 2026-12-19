import { NativeModules, Platform } from 'react-native';

/**
 * Ensures the native C++ JSI acceleration & synchronous KV storage engine (`__AniPlayCppEngine`)
 * is mounted on the Hermes JSI runtime cleanly, with instant JS fallback if unavailable.
 */
export function ensureCppEngine() {
  if (globalThis.__AniPlayCppEngine) {
    return globalThis.__AniPlayCppEngine;
  }
  if (Platform.OS !== 'android') {
    return null;
  }
  try {
    const installed = NativeModules?.AniPlayNative?.installCppEngine?.();
    if (installed && globalThis.__AniPlayCppEngine) {
      return globalThis.__AniPlayCppEngine;
    }
  } catch (_) {}
  return null;
}

export function getJsiKvStore() {
  const engine = ensureCppEngine();
  if (
    engine &&
    typeof engine.kvGet === 'function' &&
    typeof engine.kvSet === 'function' &&
    typeof engine.kvRemove === 'function'
  ) {
    return engine;
  }
  return null;
}

export function cppComputeKnnDistances(profileVec, flatMatrix, count, dim) {
  const engine = ensureCppEngine();
  if (!engine || typeof engine.computeKnnDistances !== 'function') return null;
  try {
    const res = engine.computeKnnDistances(profileVec, flatMatrix, count, dim);
    return Array.isArray(res) && res.length === count ? res : null;
  } catch (_) {
    return null;
  }
}

export function cppComputeTextBatchScores(query, titles) {
  const engine = ensureCppEngine();
  if (!engine || typeof engine.computeTextBatchScores !== 'function') return null;
  try {
    const res = engine.computeTextBatchScores(query, titles);
    return Array.isArray(res) && res.length === titles.length * 2 ? res : null;
  } catch (_) {
    return null;
  }
}
