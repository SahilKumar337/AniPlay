import { PermissionsAndroid, Platform } from 'react-native';

export async function requestInitialPermissions() {
  if (Platform.OS !== 'android') return true;
  try {
    const already = localStorage.getItem('aniplay_initial_perms_asked');
    if (already) return true;
    localStorage.setItem('aniplay_initial_perms_asked', 'true');

    if (Platform.Version >= 33 && PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS) {
      await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS).catch(() => {});
    }
    if (Platform.Version < 30 && PermissionsAndroid.PERMISSIONS.WRITE_EXTERNAL_STORAGE) {
      await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.WRITE_EXTERNAL_STORAGE).catch(() => {});
    }
  } catch (_) {}
  return true;
}

export async function ensureStoragePermission() {
  if (Platform.OS !== 'android') return true;
  try {
    if (Platform.Version < 30 && PermissionsAndroid.PERMISSIONS.WRITE_EXTERNAL_STORAGE) {
      const granted = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.WRITE_EXTERNAL_STORAGE
      );
      return granted === PermissionsAndroid.RESULTS.GRANTED;
    }
    return true;
  } catch (_) {
    return true;
  }
}

export async function ensureNotificationPermission() {
  if (Platform.OS !== 'android') return true;
  try {
    if (Platform.Version >= 33 && PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS) {
      const has = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
      if (has) return true;
      const res = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
      return res === PermissionsAndroid.RESULTS.GRANTED;
    }
    return true;
  } catch (_) {
    return true;
  }
}
