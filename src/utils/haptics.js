import { Platform } from 'react-native';
import * as ExpoHaptics from 'expo-haptics';
import {
  Presets as PulsarPresets,
  Settings as PulsarSettings,
  HapticSupport,
  RealtimeComposerStrategy,
} from 'react-native-pulsar';
import { registerPlugin, getAniPlayNative } from './nativeHttp.js';

const NativeHaptics = registerPlugin('EmbedScraper');

let _pulsarInitialized = false;
let _pulsarSupported = true;
let _hapticsEnabled = true;

const IS_ANDROID = Platform.OS === 'android';
const HAPTIC_DEDUPE_MS = 100;
let _lastTriggerAt = 0;

function initPulsarOnce() {
  if (_pulsarInitialized) return;
  _pulsarInitialized = true;
  try {
    PulsarSettings.enableSound(false);
    PulsarSettings.enableCache(true);
    PulsarSettings.enableHaptics(_hapticsEnabled);
    PulsarSettings.setRealtimeComposerStrategy(RealtimeComposerStrategy.PRIMITIVE_TICK);
    const level = PulsarSettings.getHapticsSupportLevel();
    _pulsarSupported = typeof level === 'number' ? level > HapticSupport.NO_SUPPORT : true;
    if (_pulsarSupported) {
      PulsarSettings.preloadPresets(
        IS_ANDROID
          ? [
              'SystemClockTick',
              'SystemKeyboardTap',
              'SystemContextClick',
              'SystemEffectTick',
              'SystemEffectClick',
            ]
          : [
              'SystemSelection',
              'SystemImpactLight',
              'SystemImpactSoft',
              'SystemImpactMedium',
              'SystemImpactRigid',
            ]
      );
    }
  } catch (_) {
    _pulsarSupported = false;
  }
}

export function warmHaptics() {
  initPulsarOnce();
}

export function setHapticsEnabled(enabled) {
  _hapticsEnabled = Boolean(enabled);
  try {
    PulsarSettings.enableHaptics(_hapticsEnabled);
  } catch (_) {}
}

function triggerExpoFallback(type) {
  try {
    if (IS_ANDROID && typeof ExpoHaptics.performAndroidHapticsAsync === 'function' && ExpoHaptics.AndroidHaptics) {
      const AH = ExpoHaptics.AndroidHaptics;
      const androidType =
        type === 'selection' || type === 'tick' || type === 'soft'
          ? AH.Clock_Tick
          : type === 'light'
            ? (AH.Keyboard_Tap || AH.Clock_Tick)
            : (AH.Context_Click || AH.Keyboard_Tap);
      ExpoHaptics.performAndroidHapticsAsync(androidType).catch(() => {});
      return true;
    }
    switch (type) {
      case 'selection':
      case 'tick':
      case 'soft':
        ExpoHaptics.selectionAsync().catch(() => {});
        return true;
      case 'light':
        ExpoHaptics.impactAsync(ExpoHaptics.ImpactFeedbackStyle.Light).catch(() => {});
        return true;
      case 'medium':
      case 'boundary':
      case 'rigid':
        ExpoHaptics.impactAsync(ExpoHaptics.ImpactFeedbackStyle.Light).catch(() => {});
        return true;
      case 'heavy':
      case 'success':
      case 'warning':
      case 'error':
        ExpoHaptics.impactAsync(ExpoHaptics.ImpactFeedbackStyle.Medium).catch(() => {});
        return true;
      default:
        return false;
    }
  } catch (_) {
    return false;
  }
}

function triggerPulsarPreset(type) {
  initPulsarOnce();
  if (!_pulsarSupported) return false;
  try {
    if (IS_ANDROID && PulsarPresets.System?.Android) {
      const AndroidPresets = PulsarPresets.System.Android;
      switch (type) {
        case 'selection':
        case 'tick':
        case 'soft':
          (AndroidPresets.clockTick || PulsarPresets.System.selection)();
          return true;
        case 'light':
          (AndroidPresets.effectTick || AndroidPresets.keyboardTap || PulsarPresets.System.selection)();
          return true;
        case 'medium':
        case 'rigid':
        case 'boundary':
          (AndroidPresets.keyboardTap || AndroidPresets.contextClick || AndroidPresets.effectClick)();
          return true;
        case 'heavy':
        case 'success':
        case 'warning':
        case 'error':
          (AndroidPresets.effectClick || AndroidPresets.contextClick || AndroidPresets.keyboardTap)();
          return true;
        default:
          (AndroidPresets.effectTick || AndroidPresets.clockTick)();
          return true;
      }
    }
    switch (type) {
      case 'selection':
      case 'tick':
        PulsarPresets.System.selection();
        return true;
      case 'soft':
        PulsarPresets.System.impactSoft();
        return true;
      case 'light':
        PulsarPresets.System.impactLight();
        return true;
      case 'medium':
      case 'boundary':
      case 'rigid':
        PulsarPresets.System.impactLight();
        return true;
      case 'heavy':
      case 'success':
      case 'warning':
      case 'error':
        PulsarPresets.System.impactMedium();
        return true;
      default:
        PulsarPresets.System.selection();
        return true;
    }
  } catch (_) {
    return false;
  }
}

function trigger(type) {
  if (!_hapticsEnabled) return;
  const now = Date.now();
  if (now - _lastTriggerAt < HAPTIC_DEDUPE_MS) return;
  _lastTriggerAt = now;
  try {
    // Prefer single-tap hardware Android presets first (0ms JSI, never emulated long buzzes);
    // fall back to native Android crisp primitive/O-Haptics dispatcher or Expo AndroidHaptics.
    if (triggerPulsarPreset(type)) return;
    const aniNative = getAniPlayNative();
    if (typeof aniNative?.triggerHapticFast === 'function') {
      aniNative.triggerHapticFast(type);
      return;
    }
    if (triggerExpoFallback(type)) return;
    NativeHaptics?.hapticFeedback?.({ type })?.catch?.(() => {});
  } catch (_) {}
}

/**
 * UI-thread worklet haptics powered by Software Mansion Pulsar JSI TurboModule.
 * Uses crisp single-tap Android system presets inside Gesture/Reanimated worklets.
 */
export const hapticWorklet = {
  selection: () => {
    'worklet';
    try {
      if (IS_ANDROID) PulsarPresets.System.Android.clockTick();
      else PulsarPresets.System.selection();
    } catch (_) {}
  },
  tick: () => {
    'worklet';
    try {
      if (IS_ANDROID) PulsarPresets.System.Android.clockTick();
      else PulsarPresets.System.selection();
    } catch (_) {}
  },
  soft: () => {
    'worklet';
    try {
      if (IS_ANDROID) PulsarPresets.System.Android.clockTick();
      else PulsarPresets.System.impactSoft();
    } catch (_) {}
  },
  light: () => {
    'worklet';
    try {
      if (IS_ANDROID) PulsarPresets.System.Android.effectTick();
      else PulsarPresets.System.impactLight();
    } catch (_) {}
  },
  medium: () => {
    'worklet';
    try {
      if (IS_ANDROID) PulsarPresets.System.Android.keyboardTap();
      else PulsarPresets.System.impactLight();
    } catch (_) {}
  },
  rigid: () => {
    'worklet';
    try {
      if (IS_ANDROID) PulsarPresets.System.Android.contextClick();
      else PulsarPresets.System.impactRigid();
    } catch (_) {}
  },
  heavy: () => {
    'worklet';
    try {
      if (IS_ANDROID) PulsarPresets.System.Android.effectClick();
      else PulsarPresets.System.impactMedium();
    } catch (_) {}
  },
  boundary: () => {
    'worklet';
    try {
      if (IS_ANDROID) PulsarPresets.System.Android.contextClick();
      else PulsarPresets.System.impactLight();
    } catch (_) {}
  },
  success: () => {
    'worklet';
    try {
      if (IS_ANDROID) PulsarPresets.System.Android.effectClick();
      else PulsarPresets.System.impactLight();
    } catch (_) {}
  },
  warning: () => {
    'worklet';
    try {
      if (IS_ANDROID) PulsarPresets.System.Android.contextClick();
      else PulsarPresets.System.impactLight();
    } catch (_) {}
  },
  error: () => {
    'worklet';
    try {
      if (IS_ANDROID) PulsarPresets.System.Android.effectClick();
      else PulsarPresets.System.impactMedium();
    } catch (_) {}
  },
};

export const haptic = {
  light: () => trigger('light'),
  tick: () => trigger('tick'),
  soft: () => trigger('soft'),
  medium: () => trigger('medium'),
  heavy: () => trigger('heavy'),
  rigid: () => trigger('rigid'),
  selection: () => trigger('selection'),
  boundary: () => trigger('boundary'),
  success: () => trigger('success'),
  warning: () => trigger('warning'),
  error: () => trigger('error'),
};
