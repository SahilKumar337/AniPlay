import { useEffect, useState } from 'react';

/**
 * Lightweight Post-Launch & Navigation Transition Coordinator.
 *
 * Keeps initial pushed screen frames free of heavy list/compute stalls while the OS
 * transition completes (~150ms), never stalling behind long artificial delays.
 */

let launchSettled = false;
const launchWaiters = new Set();

let homeLayoutCommitted = false;
const homeLayoutWaiters = new Set();

export function markHomeFirstLayout() {
  if (homeLayoutCommitted) return;
  homeLayoutCommitted = true;
  const snapshot = Array.from(homeLayoutWaiters);
  homeLayoutWaiters.clear();
  for (let i = 0; i < snapshot.length; i++) {
    try {
      snapshot[i]();
    } catch (_) {}
  }
}

export function isHomeFirstLayoutCommitted() {
  return homeLayoutCommitted;
}

export function subscribeHomeFirstLayout(callback) {
  if (typeof callback !== 'function') return () => {};
  if (homeLayoutCommitted) {
    callback();
    return () => {};
  }
  homeLayoutWaiters.add(callback);
  return () => {
    homeLayoutWaiters.delete(callback);
  };
}

export function beginTransition() {
  return 0;
}

export function endTransition() {
  return true;
}

export function isTransitioning() {
  return false;
}

export function markAppLaunchSettled() {
  if (launchSettled) return;
  launchSettled = true;
  const snapshot = Array.from(launchWaiters);
  launchWaiters.clear();
  for (let i = 0; i < snapshot.length; i++) {
    try {
      snapshot[i]();
    } catch (_) {}
  }
}

export function schedulePostLaunchTask(callback, delayAfterSettledMs = 800) {
  if (typeof callback !== 'function') return () => {};

  let cancelled = false;
  let delayTimer = null;
  let safetyLaunchTimer = null;

  const armDelay = () => {
    if (cancelled) return;
    if (safetyLaunchTimer) {
      clearTimeout(safetyLaunchTimer);
      safetyLaunchTimer = null;
    }
    const waitMs = Math.max(0, Number(delayAfterSettledMs) || 0);
    delayTimer = setTimeout(() => {
      if (!cancelled) callback();
    }, waitMs);
  };

  if (launchSettled) {
    armDelay();
  } else {
    launchWaiters.add(armDelay);
    safetyLaunchTimer = setTimeout(() => {
      markAppLaunchSettled();
    }, 1800);
  }

  return () => {
    cancelled = true;
    launchWaiters.delete(armDelay);
    if (delayTimer) clearTimeout(delayTimer);
    if (safetyLaunchTimer) clearTimeout(safetyLaunchTimer);
  };
}

export function scheduleAfterTransitions(callback) {
  if (typeof callback !== 'function') return () => {};
  let cancelled = false;
  const raf = requestAnimationFrame(() => {
    if (!cancelled) callback();
  });
  return () => {
    cancelled = true;
    cancelAnimationFrame(raf);
  };
}

export function useTransitionSettled(navigation, fallbackMs = 260) {
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    if (settled) return undefined;
    let alive = true;
    let finished = false;
    let rafId = null;
    let timer = null;
    const finish = () => {
      if (!alive || finished) return;
      finished = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      rafId = requestAnimationFrame(() => {
        if (alive) setSettled(true);
      });
    };

    const unsub =
      typeof navigation?.addListener === 'function'
        ? navigation.addListener('transitionEnd', (e) => {
            if (!e?.data?.closing) finish();
          })
        : null;
    timer = setTimeout(finish, fallbackMs);

    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      if (rafId != null) cancelAnimationFrame(rafId);
      if (typeof unsub === 'function') unsub();
    };
  }, [navigation, fallbackMs, settled]);

  return settled;
}
