import { getAniPlayNative } from './nativeHttp.js';
import { schedulePostLaunchTask } from './transitionGate.js';
import { getWarmupScreenLoaders } from '../navigation/RootNavigator.jsx';

let warmupStarted = false;

function scheduleAfterIdle(fn) {
  if (typeof globalThis.requestIdleCallback === 'function') {
    globalThis.requestIdleCallback(fn, { timeout: 220 });
  } else if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => setTimeout(fn, 16));
  } else {
    setTimeout(fn, 32);
  }
}

/**
 * Post-launch warm-up: primes native HWUI/media tables and staggers lazy JS screen module
 * evaluation (`1` module per post-interaction idle slice) so first screen opens never stutter on require().
 */
export function startColdStartWarmup() {
  if (warmupStarted) return;
  warmupStarted = true;

  schedulePostLaunchTask(() => {
    const Native = getAniPlayNative();
    if (typeof Native?.configureThreadAffinity === 'function') {
      Native.configureThreadAffinity().catch(() => {});
    }
    if (typeof Native?.warmUpPipeline === 'function') {
      Native.warmUpPipeline().catch(() => {});
    }
    const loaders = getWarmupScreenLoaders();
    let idx = 0;
    const loadNext = () => {
      if (!Array.isArray(loaders) || idx >= loaders.length) return;
      scheduleAfterIdle(() => {
        if (!Array.isArray(loaders) || idx >= loaders.length) return;
        const fn = loaders[idx++];
        try {
          fn?.();
        } catch (_) {}
        if (idx < loaders.length) {
          setTimeout(loadNext, 95);
        }
      });
    };
    setTimeout(loadNext, 260);
  }, 320);
}
