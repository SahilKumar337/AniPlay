import { createClient } from '@supabase/supabase-js';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { NativeModules } from 'react-native';
import { ensureLegacyCapacitorMigration } from '../utils/rnPolyfills.js';
import { resolveStableDeviceId } from '../utils/deviceHeartbeat.js';
import { reportAppEvent } from './adminService.js';

const AniPlayNative = NativeModules?.AniPlayNative || null;
const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL || 'https://mvegjpstqfakfyvqmjaa.supabase.co';
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || 'sb_publishable_x012bKrRN9TDkreJb6sAZg_amEfWIIf';

let _outboxFlushInFlight = null;
let _lastOutboxFlushAt = 0;

function isRetryableCloudError(err) {
  if (!err) return false;
  const status = Number(err.status || err.statusCode || 0);
  if (status >= 500 || status === 429) return true;
  const msg = String(err.message || err.details || err || '').toLowerCase();
  return (
    msg.includes('network request failed') ||
    msg.includes('failed to fetch') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('econnreset') ||
    msg.includes('offline') ||
    msg.includes('socket') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504')
  );
}

async function enqueueNativeSyncOutbox(userId, animeId, op, payloadObj = null) {
  if (!AniPlayNative?.enqueueSyncOutbox || !userId || !animeId) return;
  try {
    const { data: { session } } = await supabase.auth.getSession();
    const token = session?.access_token || '';
    if (!token) return;
    AniPlayNative.enqueueSyncOutbox(
      supabaseUrl,
      supabaseAnonKey,
      token,
      String(userId),
      String(animeId),
      op,
      payloadObj ? JSON.stringify(payloadObj) : null
    );
  } catch (_) {}
}

export async function flushNativeSyncOutbox(force = false) {
  if (!AniPlayNative?.getPendingSyncOutbox || !AniPlayNative?.clearSyncOutboxKeys) return { flushed: 0 };
  if (_outboxFlushInFlight) return _outboxFlushInFlight;
  if (!force && Date.now() - _lastOutboxFlushAt < 30_000) return { flushed: 0 };

  _outboxFlushInFlight = (async () => {
    try {
      const raw = await AniPlayNative.getPendingSyncOutbox();
      const items = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(items) || items.length === 0) return { flushed: 0 };
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.user) return { flushed: 0 };
      _lastOutboxFlushAt = Date.now();
      const doneKeys = [];
      for (const item of items) {
        if (!item?.key || item.userId !== session.user.id) continue;
        try {
          if (item.op === 'upsert_watchlist' && item.payload) {
            const { error } = await supabase
              .from('watchlist')
              .upsert(item.payload, { onConflict: 'user_id,anime_id' })
              .select('id');
            if (!error || !isRetryableCloudError(error)) doneKeys.push(item.key);
          } else if (item.op === 'delete_watchlist' && item.animeId) {
            const { error } = await supabase
              .from('watchlist')
              .delete()
              .eq('user_id', session.user.id)
              .eq('anime_id', String(item.animeId));
            if (!error || !isRetryableCloudError(error)) doneKeys.push(item.key);
          } else {
            doneKeys.push(item.key);
          }
        } catch (err) {
          if (!isRetryableCloudError(err)) doneKeys.push(item.key);
        }
      }
      if (doneKeys.length > 0) {
        await AniPlayNative.clearSyncOutboxKeys(doneKeys);
      }
      return { flushed: doneKeys.length };
    } catch (_) {
      return { flushed: 0 };
    } finally {
      _outboxFlushInFlight = null;
    }
  })();
  return _outboxFlushInFlight;
}

const authStorage = {
  getItem: (key) => ensureLegacyCapacitorMigration().catch(() => {}).then(() => AsyncStorage.getItem(key)),
  setItem: (key, value) => AsyncStorage.setItem(key, value),
  removeItem: (key) => AsyncStorage.removeItem(key),
};

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    storage: authStorage,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
    flowType: 'pkce',
  },
  realtime: { params: { eventsPerSecond: 0 } },
  global: {
    headers: { 'x-client-info': 'aniplay-react-native' },
  },
});

let _sessionInFlight = null;
async function getLocalUser() {
  if (_sessionInFlight) return _sessionInFlight;
  _sessionInFlight = (async () => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.user) {
        const expMs = Number(session.expires_at || 0) * 1000;
        if (expMs > 0 && expMs - Date.now() < 60_000) {
          try {
            const refreshed = await supabase.auth.refreshSession();
            if (refreshed?.data?.session?.user) {
              flushNativeSyncOutbox(false).catch(() => {});
              return refreshed.data.session.user;
            }
          } catch (_) {}
        }
        flushNativeSyncOutbox(false).catch(() => {});
        return session.user;
      }
      return null;
    } catch (_) {
      return null;
    } finally {
      _sessionInFlight = null;
    }
  })();
  return _sessionInFlight;
}

export async function getCloudUser() {
  return getLocalUser();
}

export async function cloudSignUp(email, password, nickname) {
  const cleanEmail = (email || '').trim().toLowerCase();
  const cleanPassword = (password || '').trim();
  const cleanNick = (nickname || cleanEmail.split('@')[0] || 'User').trim().slice(0, 25);

  if (!cleanEmail || !cleanPassword) throw new Error('Email and password are required.');
  if (cleanPassword.length < 6) throw new Error('Password should be at least 6 characters.');

  const { data, error } = await supabase.auth.signUp({
    email: cleanEmail,
    password: cleanPassword,
    options: {
      emailRedirectTo: 'aniplay://auth/callback',
      data: { nickname: cleanNick },
    },
  });
  if (error) throw error;
  reportAppEvent({
    eventType: 'signup',
    title: `New Account: ${cleanNick}`,
    body: `Registered via app (${cleanEmail.split('@')[0]})`,
    actorName: cleanNick,
    userId: data?.user?.id || null,
    dedupKey: `signup:${cleanEmail}`,
    dedupWindowMs: 60_000,
  }).catch(() => {});
  return data;
}

export async function cloudSignIn(email, password) {
  const cleanEmail = (email || '').trim().toLowerCase();
  const cleanPassword = (password || '').trim();
  if (!cleanEmail || !cleanPassword) throw new Error('Email and password are required.');

  const { data, error } = await supabase.auth.signInWithPassword({ email: cleanEmail, password: cleanPassword });
  if (error && error.message?.includes('Invalid login credentials')) {
    const rawPw = password || '';
    if (rawPw !== cleanPassword) {
      const retry = await supabase.auth.signInWithPassword({ email: cleanEmail, password: rawPw });
      if (!retry.error) return retry.data;
    }
  }
  if (error) throw error;
  return data;
}

export async function cloudResetPassword(email) {
  const cleanEmail = (email || '').trim().toLowerCase();
  if (!cleanEmail) throw new Error('Email address is required.');

  const { data, error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
    redirectTo: 'aniplay://auth/callback',
  });
  if (error) throw error;
  return data;
}

export async function cloudUpdatePassword(newPassword) {
  const cleanPassword = (newPassword || '').trim();
  if (!cleanPassword || cleanPassword.length < 6) {
    throw new Error('Password must be at least 6 characters.');
  }
  const { data, error } = await supabase.auth.updateUser({ password: cleanPassword });
  if (error) throw error;
  return data;
}

export async function cloudVerifyRecoveryOtp(email, token) {
  const cleanEmail = (email || '').trim().toLowerCase();
  const cleanToken = (token || '').trim();
  if (!cleanEmail || !cleanToken) {
    throw new Error('Email and verification code are required.');
  }
  const { data, error } = await supabase.auth.verifyOtp({
    email: cleanEmail,
    token: cleanToken,
    type: 'recovery',
  });
  if (error) throw error;
  return data;
}

export async function handleAuthCallbackUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string' || !rawUrl.includes('auth/callback')) {
    return { handled: false };
  }
  try {
    const [, queryAndHash = ''] = rawUrl.split('?');
    const [queryStr = '', hashFromQ = ''] = queryAndHash.split('#');
    const hashStr = hashFromQ || (rawUrl.includes('#') ? rawUrl.split('#')[1] || '' : '');
    const qParams = new URLSearchParams(queryStr);
    const hParams = new URLSearchParams(hashStr);

    const errDesc = qParams.get('error_description') || hParams.get('error_description') || qParams.get('error') || hParams.get('error');
    if (errDesc) {
      return { handled: true, type: 'error', error: decodeURIComponent(errDesc.replace(/\+/g, ' ')) };
    }

    const type = qParams.get('type') || hParams.get('type') || '';
    const code = qParams.get('code');
    if (code) {
      const { data, error } = await supabase.auth.exchangeCodeForSession(code);
      if (error) return { handled: true, type: 'error', error: error.message };
      return { handled: true, type: type || 'pkce', session: data?.session || null };
    }

    const accessToken = hParams.get('access_token') || qParams.get('access_token');
    const refreshToken = hParams.get('refresh_token') || qParams.get('refresh_token');
    if (accessToken && refreshToken) {
      const { data, error } = await supabase.auth.setSession({
        access_token: accessToken,
        refresh_token: refreshToken,
      });
      if (error) return { handled: true, type: 'error', error: error.message };
      return { handled: true, type: type || 'session', session: data?.session || null };
    }

    return { handled: false };
  } catch (err) {
    return { handled: true, type: 'error', error: err?.message || 'Auth link error' };
  }
}

export async function cloudSignOut() {
  try {
    const { error } = await supabase.auth.signOut();
    if (error) console.warn('[Supabase] Remote signOut returned error:', error.message);
  } catch (err) {
    console.warn('[Supabase] Remote signOut failed:', err.message);
  } finally {
    try {
      const keys = await AsyncStorage.getAllKeys();
      const authKeys = (keys || []).filter(k =>
        k.startsWith('sb-') || k.includes('auth-token') || k === 'aniplay_cloud_credentials'
      );
      if (authKeys.length > 0) await AsyncStorage.multiRemove(authKeys);
      localStorage?.removeItem?.('aniplay_last_sync_at');
      AniPlayNative?.clearSyncOutbox?.();
    } catch (_) {}
  }
}

export async function fetchCloudWatchlist(since = null) {
  const user = await getLocalUser();
  if (!user) return [];

  let query = supabase
    .from('watchlist')
    .select('anime_id, status, favorite, progress, updated_at')
    .eq('user_id', user.id);

  if (since) query = query.gt('updated_at', since);

  const { data, error } = await query;
  if (error) throw error;
  return data || [];
}

export async function syncCloudProgress(animeId, status, favorite, progressObj) {
  const user = await getLocalUser();
  if (!user || !animeId) return null;

  const updatedAtMs = Number(progressObj?.updatedAt || Date.now());
  const payload = {
    user_id: user.id,
    anime_id: String(animeId),
    status: status || 'Watching',
    favorite: !!favorite,
    progress: {
      episode: progressObj?.episode ?? null,
      timestamp: progressObj?.timestamp ?? null,
      duration: progressObj?.duration ?? null,
      ...(progressObj?.anime ? {
        anime: {
          id: progressObj.anime.id,
          idMal: progressObj.anime.idMal || null,
          title: {
            romaji: progressObj.anime.title?.romaji || progressObj.anime.title?.english || progressObj.anime.title?.native || '',
            english: progressObj.anime.title?.english || progressObj.anime.title?.romaji || '',
          },
          coverImage: {
            medium: progressObj.anime.coverImage?.medium || progressObj.anime.coverImage?.large || '',
            large: progressObj.anime.coverImage?.large || progressObj.anime.coverImage?.extraLarge || progressObj.anime.coverImage?.medium || '',
          },
          episodes: progressObj.anime.episodes || null,
          format: progressObj.anime.format || null,
        },
      } : {}),
    },
    updated_at: new Date(updatedAtMs > 0 ? updatedAtMs : Date.now()).toISOString(),
  };

  try {
    const { data, error } = await supabase
      .from('watchlist')
      .upsert(payload, { onConflict: 'user_id,anime_id' })
      .select('id');
    if (error) throw error;
    return data;
  } catch (err) {
    if (isRetryableCloudError(err)) {
      await enqueueNativeSyncOutbox(user.id, animeId, 'upsert_watchlist', payload);
    }
    throw err;
  }
}

export async function removeCloudWatchlistItem(animeId) {
  const user = await getLocalUser();
  if (!user || !animeId) return null;
  try {
    const { error } = await supabase
      .from('watchlist')
      .delete()
      .eq('user_id', user.id)
      .eq('anime_id', String(animeId));
    if (error) throw error;
    return true;
  } catch (err) {
    if (isRetryableCloudError(err)) {
      await enqueueNativeSyncOutbox(user.id, animeId, 'delete_watchlist', null);
    }
    throw err;
  }
}

export async function removeCloudWatchlistItems(animeIds = []) {
  const user = await getLocalUser();
  if (!user || !Array.isArray(animeIds) || animeIds.length === 0) return { removed: 0 };
  const ids = animeIds.map((id) => String(id)).filter(Boolean);
  for (let i = 0; i < ids.length; i += 50) {
    const { error } = await supabase
      .from('watchlist')
      .delete()
      .eq('user_id', user.id)
      .in('anime_id', ids.slice(i, i + 50));
    if (error) throw error;
  }
  return { removed: ids.length };
}

export async function backupLocalDataOnUpdate(
  watchlist = {},
  progress = {},
  favorites = {},
  { overwriteExisting = true, onlyIds = null } = {}
) {
  const user = await getLocalUser();
  if (!user) return { backed_up: 0, skipped: 0, error: 'Not authenticated' };
  try {
    let filterSet = null;
    if (onlyIds != null) {
      const iterable = onlyIds instanceof Set ? Array.from(onlyIds) : (Array.isArray(onlyIds) ? onlyIds : []);
      filterSet = new Set(iterable.map((id) => String(id)).filter(Boolean));
      if (filterSet.size === 0) return { backed_up: 0, skipped: 0 };
    }

    let existingIds = new Set();
    if (!overwriteExisting) {
      const { data: existing, error: fetchError } = await supabase
        .from('watchlist')
        .select('anime_id')
        .eq('user_id', user.id);
      if (fetchError) throw fetchError;
      existingIds = new Set((existing || []).map(r => String(r.anime_id)));
    }

    const rows = [];
    const allLocalIds = new Set([
      ...Object.keys(watchlist),
      ...Object.keys(favorites),
      ...Object.keys(progress),
    ]);

    for (const id of allLocalIds) {
      if (filterSet && !filterSet.has(String(id))) continue;
      if (!overwriteExisting && existingIds.has(String(id))) continue;
      const wEntry = watchlist[id];
      const fEntry = favorites[id] && typeof favorites[id] === 'object' ? favorites[id] : null;
      const pEntry = progress[id];
      const meta = (wEntry && wEntry.id ? wEntry : null) || fEntry || pEntry?.anime || null;
      const itemUpdatedMs = Math.max(
        Number(wEntry?.updatedAt || wEntry?.addedAt || 0),
        Number(fEntry?.updatedAt || fEntry?.addedAt || 0),
        Number(pEntry?.updatedAt || 0),
      );
      rows.push({
        user_id: user.id,
        anime_id: String(id),
        status: wEntry?.status || (pEntry?.episode ? 'Watching' : 'Plan to Watch'),
        favorite: Boolean(favorites[id]),
        progress: {
          episode: pEntry?.episode ?? null,
          timestamp: pEntry?.timestamp ?? null,
          duration: pEntry?.duration ?? null,
          ...(meta ? {
            anime: {
              id: meta.id,
              idMal: meta.idMal || null,
              title: {
                romaji: meta.title?.romaji || meta.title?.english || meta.title?.native || '',
                english: meta.title?.english || meta.title?.romaji || '',
              },
              coverImage: {
                medium: meta.coverImage?.medium || meta.coverImage?.large || '',
                large: meta.coverImage?.large || meta.coverImage?.extraLarge || meta.coverImage?.medium || '',
              },
              episodes: meta.episodes || null,
              format: meta.format || null,
            },
          } : {}),
        },
        updated_at: new Date(itemUpdatedMs > 0 ? itemUpdatedMs : Date.now()).toISOString(),
      });
    }

    if (rows.length === 0) return { backed_up: 0, skipped: existingIds.size };
    let uploaded = 0;
    for (let i = 0; i < rows.length; i += 50) {
      const chunk = rows.slice(i, i + 50);
      let attemptErr = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        const { error: upsertError } = await supabase
          .from('watchlist')
          .upsert(chunk, {
            onConflict: 'user_id,anime_id',
            ignoreDuplicates: !overwriteExisting,
          });
        if (!upsertError) {
          attemptErr = null;
          break;
        }
        attemptErr = upsertError;
        if (attempt === 0) {
          await new Promise(r => setTimeout(r, 450));
        }
      }
      if (attemptErr) throw attemptErr;
      uploaded += chunk.length;
    }
    return { backed_up: uploaded, skipped: existingIds.size };
  } catch (err) {
    console.warn('[Supabase] Watchlist backup error:', err?.message || err);
    return { backed_up: 0, skipped: 0, error: err?.message || 'Sync error' };
  }
}

export async function fetchUserProfile(userId, { includeRecentlyViewed = false } = {}) {
  const cols = includeRecentlyViewed
    ? 'id, nickname, avatar_url, settings, recently_viewed'
    : 'id, nickname, avatar_url, settings';
  const { data, error } = await supabase
    .from('user_profiles')
    .select(cols)
    .eq('id', userId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function updateUserNickname(nickname) {
  const user = await getLocalUser();
  if (!user) return;
  const { error } = await supabase
    .from('user_profiles')
    .upsert({ id: user.id, nickname, created_at: new Date().toISOString() }, { onConflict: 'id' });
  if (error) throw error;
}

const _commentCache = new Map();
const COMMENT_TTL_MS = 15 * 60 * 1000;

export async function fetchCloudComments(animeId, offset = 0) {
  const cacheKey = `${animeId}:${offset}`;
  const cached = _commentCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < COMMENT_TTL_MS) {
    return { data: cached.data, count: cached.count };
  }
  const PAGE_SIZE = 20;
  const { data, count, error } = await supabase
    .from('comments')
    .select('id, username, content, parent_id, created_at, likes_count, user_id', { count: 'estimated' })
    .eq('anime_id', String(animeId))
    .order('created_at', { ascending: false })
    .range(offset, offset + PAGE_SIZE - 1);
  if (error) throw error;
  const result = { data: data || [], count: count || 0 };
  _commentCache.set(cacheKey, { ...result, ts: Date.now() });
  return result;
}

export function invalidateCommentCache(animeId) {
  for (const key of _commentCache.keys()) {
    if (key.startsWith(`${animeId}:`)) _commentCache.delete(key);
  }
}

export async function postCloudComment(animeId, username, content, parentId = null, episode = 0) {
  const user = await getLocalUser();
  const payload = {
    anime_id: String(animeId),
    episode: Number(episode) || 0,
    username: username || 'Anonymous',
    content,
    parent_id: parentId || null,
    user_id: user?.id || null,
    likes: 0,
    likes_count: 0,
  };

  const { data, error } = await supabase
    .from('comments')
    .insert([payload])
    .select('id, username, content, parent_id, created_at, likes_count, user_id');
  if (error) throw error;
  invalidateCommentCache(animeId);

  reportAppEvent({
    eventType: parentId ? 'reply' : 'comment',
    title: `${parentId ? 'Reply' : 'Comment'} by ${username || 'User'}`,
    body: `Anime #${animeId}${episode ? ` Ep ${episode}` : ''}: ${String(content || '').slice(0, 140)}`,
    actorName: username || 'User',
    userId: user?.id || null,
    animeId: String(animeId),
    episode: Number(episode) || null,
    dedupKey: `comment:${animeId}:${user?.id || 'anon'}:${String(content || '').slice(0, 24)}`,
    dedupWindowMs: 15_000,
  }).catch(() => {});

  if (parentId) {
    try {
      const { data: parentComment } = await supabase
        .from('comments')
        .select('user_id, username, content, anime_id')
        .eq('id', parentId)
        .maybeSingle();

      if (parentComment?.user_id && parentComment.user_id !== user?.id) {
        const actorName = username || user?.user_metadata?.username || user?.user_metadata?.name || 'Someone';
        await supabase.from('notifications').insert([{
          target_user_id: parentComment.user_id,
          actor_name: actorName,
          type: 'reply',
          comment_preview: content.slice(0, 100),
          anime_id: String(animeId),
          is_read: false,
        }]);
      }
    } catch (_) {}
  }

  return data;
}

export async function toggleCommentLike(commentId, isLiking) {
  const user = await getLocalUser();
  const deviceId = await resolveStableDeviceId();

  if (isLiking) {
    let checkQuery = supabase.from('comment_likes').select('id').eq('comment_id', commentId);
    checkQuery = user?.id
      ? checkQuery.or(`device_id.eq.${deviceId},user_id.eq.${user.id}`)
      : checkQuery.eq('device_id', deviceId);
    const { data: existing } = await checkQuery.limit(1);
    if (existing && existing.length > 0) return;

    await supabase.from('comment_likes').insert([{
      comment_id: commentId,
      user_id: user?.id || null,
      device_id: deviceId,
    }]);

    try {
      const { data: targetComment } = await supabase
        .from('comments')
        .select('user_id, content, anime_id')
        .eq('id', commentId)
        .maybeSingle();
      if (targetComment?.user_id && targetComment.user_id !== user?.id) {
        const actorName = user?.user_metadata?.username || user?.user_metadata?.name || user?.email?.split('@')[0] || 'Someone';
        await supabase.from('notifications').insert([{
          target_user_id: targetComment.user_id,
          actor_name: actorName,
          type: 'like',
          comment_preview: (targetComment.content || 'your comment').slice(0, 100),
          anime_id: String(targetComment.anime_id),
          is_read: false,
        }]);
      }
    } catch (_) {}

    const { error } = await supabase.rpc('increment_comment_likes', { comment_id_param: commentId });
    if (error) throw error;
  } else {
    let deleteQuery = supabase.from('comment_likes').delete().eq('comment_id', commentId);
    deleteQuery = user?.id
      ? deleteQuery.or(`device_id.eq.${deviceId},user_id.eq.${user.id}`)
      : deleteQuery.eq('device_id', deviceId);
    const { data: deletedRows, error: deleteError } = await deleteQuery.select('id');
    if (deleteError) return;
    if (deletedRows && deletedRows.length > 0) {
      const { error } = await supabase.rpc('decrement_comment_likes', { comment_id_param: commentId });
      if (error) throw error;
    }
  }
}

export async function fetchUserLikedCommentIds(commentIds = []) {
  if (!commentIds || commentIds.length === 0) return new Set();
  try {
    const user = await getLocalUser();
    const deviceId = await resolveStableDeviceId();
    let query = supabase.from('comment_likes').select('comment_id').in('comment_id', commentIds);
    if (user?.id && deviceId) query = query.or(`device_id.eq.${deviceId},user_id.eq.${user.id}`);
    else if (user?.id) query = query.eq('user_id', user.id);
    else if (deviceId) query = query.eq('device_id', deviceId);
    else return new Set();

    const { data, error } = await query;
    if (error || !data) return new Set();
    return new Set(data.map(d => d.comment_id));
  } catch (_) {
    return new Set();
  }
}

let _lastRecentlyViewedWrite = 0;
export async function updateCloudRecentlyViewed(recentlyViewedArray, force = false) {
  const user = await getLocalUser();
  if (!user) return;
  const now = Date.now();
  if (!force && now - _lastRecentlyViewedWrite < 10 * 1000) return;

  const slim = (recentlyViewedArray || []).slice(0, 15).map((item) => {
    const src = item?.anime?.id ? item.anime : (item?.id ? item : null);
    if (!src?.id) return null;
    const ep = Number(item?.lastEp || item?.episode || 1);
    const ts = Number(item?.viewedAt || item?.timestamp || Date.now());
    return {
      id: src.id,
      lastEp: ep,
      viewedAt: ts,
      anime: {
        id: src.id,
        idMal: src.idMal || null,
        title: {
          romaji: src.title?.romaji || src.title?.english || src.title?.native || '',
          english: src.title?.english || src.title?.romaji || '',
        },
        coverImage: {
          medium: src.coverImage?.medium || src.coverImage?.large || '',
          large: src.coverImage?.large || src.coverImage?.extraLarge || src.coverImage?.medium || '',
        },
      },
      episode: ep,
      timestamp: ts,
    };
  }).filter(Boolean);

  const { error } = await supabase
    .from('user_profiles')
    .upsert({ id: user.id, recently_viewed: slim, created_at: new Date().toISOString() }, { onConflict: 'id' });
  if (error) {
    _lastRecentlyViewedWrite = 0;
    throw error;
  }
  _lastRecentlyViewedWrite = now;
}

const CLOUD_SETTINGS_KEYS = [
  'darkMode',
  'accentColor',
  'autoPlay',
  'autoNext',
  'autoSkipIntro',
  'autoSkipExplicit',
  'defaultQuality',
  'preferredServer',
  'dataSaver',
  'downloadQuality',
  'subtitleFontSize',
  'subtitleColor',
  'subtitleBgOpacity',
  'subtitlePosition',
  'skipTimeSec',
];

export async function updateCloudSettings(settingsObj) {
  const user = await getLocalUser();
  if (!user) return;
  const slim = {};
  CLOUD_SETTINGS_KEYS.forEach(k => { if (settingsObj[k] !== undefined) slim[k] = settingsObj[k]; });
  slim.updatedAt = settingsObj.updatedAt || Date.now();
  const { error } = await supabase
    .from('user_profiles')
    .upsert({ id: user.id, settings: slim, created_at: new Date().toISOString() }, { onConflict: 'id' });
  if (error) throw error;
}

export async function saveAvatarToProfile(avatarValue) {
  const user = await getLocalUser();
  if (!user) return;
  const { error } = await supabase
    .from('user_profiles')
    .upsert({ id: user.id, avatar_url: avatarValue, created_at: new Date().toISOString() }, { onConflict: 'id' });
  if (error) throw error;
}
