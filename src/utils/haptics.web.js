export function warmHaptics() {}
export function setHapticsEnabled() {}

const noop = () => {};

export const hapticWorklet = {
  selection: noop,
  tick: noop,
  soft: noop,
  light: noop,
  medium: noop,
  rigid: noop,
  heavy: noop,
  boundary: noop,
  success: noop,
  warning: noop,
  error: noop,
};

export const haptic = {
  light: noop,
  tick: noop,
  soft: noop,
  medium: noop,
  heavy: noop,
  rigid: noop,
  selection: noop,
  boundary: noop,
  success: noop,
  warning: noop,
  error: noop,
};
