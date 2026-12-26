/**
 * Server Session & Selection Lifecycle Manager
 * 
 * Rules:
 * 1. While the user is actively watching an anime (switching episodes within player),
 *    server and audio track choices are preserved in-memory.
 * 2. As soon as the user exits the player (back button, back gesture, navigate away)
 *    OR the app is backgrounded / closed / exited:
 *    Completely clear all server and audio track selection history.
 * 3. Any new anime or anime opened from "Continue Watching" or "Browse" starts fresh
 *    with the default server and default audio track ('sub').
 */

let activeWatchingAnimeId = null;
let sessionServer = '';
let sessionTrack = 'sub';
let sessionTrackExplicit = false;

export function startWatchingSession(animeId) {
  activeWatchingAnimeId = String(animeId || '');
}

export function getActiveWatchingSessionAnimeId() {
  return activeWatchingAnimeId;
}

export function getSessionPreferredServer() {
  return sessionServer || '';
}

export function setSessionPreferredServer(serverName) {
  sessionServer = serverName || '';
}

export function getSessionPreferredTrack() {
  return sessionTrack || 'sub';
}

export function hasExplicitSessionTrack() {
  return sessionTrackExplicit;
}

export function setSessionPreferredTrack(track, isExplicit = false) {
  sessionTrack = (track === 'dub') ? 'dub' : 'sub';
  if (isExplicit) {
    sessionTrackExplicit = true;
  }
}

/**
 * Completely clears all server and audio track selection history.
 * Resets memory state and purges any persisted server/track keys from storage
 * so the next playback session defaults to 'sub' (or Auto-Select DUB setting).
 */
export function clearServerSelectionHistory() {
  activeWatchingAnimeId = null;
  sessionServer = '';
  sessionTrack = 'sub';
  sessionTrackExplicit = false;

  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem('anilab_preferred_server');
      localStorage.removeItem('anilab_preferred_track');
    } catch (_) {}
  }
  if (typeof sessionStorage !== 'undefined') {
    try {
      sessionStorage.removeItem('anilab_preferred_server');
      sessionStorage.removeItem('anilab_preferred_track');
    } catch (_) {}
  }

  console.log('[ServerSessionManager] All server selection history cleared. Default set to SUB.');
}

// Clean slate on initial app load/boot
clearServerSelectionHistory();
