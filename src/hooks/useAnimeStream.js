import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { Capacitor } from '../utils/nativeHttp.js';
import { getAniNekoServers, getCachedServers, saveCachedServers, updateCachedEpisodeServer, resolvePlaceholderServer, getServerSortPriority, resolveSingleServer, isDirectStreamUrl, getEpisodeSubtitles, saveEpisodeSubtitles, fetchSubtitlesForEpisode, checkIsAdultAnime, invalidateStreamCache, invalidateServerStreamCache, getPersistedSlug, isCrossEpisodeDuplicate, markStreamUrlDead, isStreamUrlDead, markUrlCooldown, isUrlOnCooldown, markServerCooldown, isServerOnCooldown, clearServerCooldown, rankWorkingServers, filterWorkingServers, prefetchNextEpisode, prefetchM3U8AndFirstSegment } from '../api/stream';
import { extractWavesDirectStream } from '../api/scrapers';
import { scrapeEmbedNative, scrapeEmbedDirectly } from '../api/embedScraper';
import { enrichDubSubtitles, buildAllSubtitleTracks, sortServers, getAiredEpisodeCount, getEpisodeDubAvailability, getEpisodeSubDubHints, setEpisodeDubAvailability, saveStoredAnimeDubStatus, checkAnimeDubFromCache, getServerFamily, getCdnHost, isFamilyStreamContaminated, isExplicitHentaiAnime } from '../utils/animeStreamUtils';
import { updatePlaybackBufferState, waitForHealthyBuffer, resetPlaybackBufferState } from '../utils/playbackBandwidthGate';
import { reportSuccessfulPlay, reportCloudStream, reportStreamQoE, clampVerifiedEpisodeCount, getVerifiedEpisodeCount } from '../utils/slugMapClient';
import { reportAppEvent } from '../api/adminService.js';
import { getSessionPreferredServer, setSessionPreferredServer, getSessionPreferredTrack, setSessionPreferredTrack, hasExplicitSessionTrack, startWatchingSession } from '../utils/serverSessionManager';

function resolvePreferredAudioTrack({ anime, epParam, normalizedInitialTrack, settings }) {
  if (normalizedInitialTrack === 'dub' || normalizedInitialTrack === 'sub') {
    if (normalizedInitialTrack === 'dub' && getEpisodeDubAvailability(anime?.id, epParam) === false) {
      return 'sub';
    }
    return normalizedInitialTrack;
  }
  if (hasExplicitSessionTrack()) {
    const locked = getSessionPreferredTrack() || 'sub';
    if (locked === 'dub' && getEpisodeDubAvailability(anime?.id, epParam) === false) {
      return 'sub';
    }
    return locked;
  }
  // Pre-known catalog hints (0ms): immediately play DUB when SUB is unavailable,
  // and skip futile DUB probing on confirmed sub-only shows when Auto-Select DUB is on.
  const hints = getEpisodeSubDubHints(anime?.id, epParam);
  if (hints.dubOnly) {
    return 'dub';
  }
  if (settings?.autoSelectDub) {
    if (hints.subOnly) {
      return 'sub';
    }
    if (getEpisodeDubAvailability(anime?.id, epParam) === false) {
      return 'sub';
    }
    return 'dub';
  }
  return 'sub';
}

export function useAnimeStream({
  anime,
  epParam,
  playParam,
  settings,
  showToast,
  totalEps,
  initialAudioTrack = null,
}) {
  const normalizedInitialTrack =
    initialAudioTrack === 'dub' || initialAudioTrack === 'sub' ? initialAudioTrack : null;
  const resolvedInitTrack = resolvePreferredAudioTrack({
    anime,
    epParam,
    normalizedInitialTrack,
    settings,
  });

  const [servers, setServers] = useState([]);
  const [allSubtitleTracks, setAllSubtitleTracks] = useState([]);
  const [activeUrl, setActiveUrl] = useState('');
  const [activeName, setActiveName] = useState('');
  const [activeType, setActiveType] = useState(resolvedInitTrack);
  const [audioTrack, setAudioTrack] = useState(() => {
    setSessionPreferredTrack(resolvedInitTrack, Boolean(normalizedInitialTrack));
    return resolvedInitTrack;
  });
  const [loadStream, setLoadStream] = useState(false);
  const [isScraping, setIsScraping] = useState(false);
  const [streamErr, setStreamErr] = useState(null);
  const [streamErrCode, setStreamErrCode] = useState(null);
  const [isActiveHLS, setIsActiveHLS] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [activeServer, setActiveServer] = useState(null);
  const [serverSwitchToken, setServerSwitchToken] = useState(0);
  const [standbyStream, setStandbyStream] = useState(null);

  const resolvedEmbedCacheRef = useRef(new Map());
  const activeUrlRef = useRef('');
  const lastFetchedRef = useRef(null);
  const lastMetaRef = useRef({ id: anime?.id, hasIdMal: !!anime?.idMal, synLen: anime?.synonyms?.length || 0, hasStatus: !!anime?.status });
  const prefetchTimerRef = useRef(null);
  const currentPriorityRef = useRef(999);
  // Ref mirror of servers state — lets selectServer/fetchStream access latest servers
  // without those functions being in a re-render loop (servers → callback → useEffect → servers)
  const serversRef = useRef([]);
  const audioTrackRef = useRef(audioTrack);
  const activeTypeRef = useRef(activeType);
  const lastInitialTrackRef = useRef({ animeId: anime?.id ?? null, track: normalizedInitialTrack });
  const userSelectedServerRef = useRef(false);
  const userSelectedTrackRef = useRef(false);
  const inFlightServerRef = useRef(null);
  const inFlightServerTimeRef = useRef(0);
  const inFlightSubSubsRef = useRef(null);
  const isScrapingRef = useRef(false);
  const fetchStartTimeRef = useRef(Date.now());
  const serverSwitchTokenRef = useRef(0);
  const scrapeTimeoutTimerRef = useRef(null);
  const errorGraceTimerRef = useRef(null);
  const silentRetryCountRef = useRef(0); // ⚡ Auto-retry: max 1 silent retry before showing error
  // Stores the backup server expander returned by getAniNekoServers.
  // Called automatically when ALL primary server candidates fail to resolve,
  // so backup servers appear in the UI without requiring a full page reload.
  const expandBackupsRef = useRef(null);

  // ⚡ AniFam Architecture: Remember preferred server across episodes in active watching session
  const preferredServerRef = useRef(getSessionPreferredServer());
  const nextEpisodePrefetchTimerRef = useRef(null);
  const nextEpPrewarmTimerRef = useRef(null);
  const prefetchedNextKeyRef = useRef('');
  const server1WaitTimerRef = useRef(null);
  const lastFailoverAtRef = useRef(0);
  const lastFailoverKeyRef = useRef('');
  const failoverAttemptsRef = useRef(0);
  const hasEverPlayedRef = useRef(false);
  const stalledHostsRef = useRef(new Map());
  const isHostStalled = useCallback((host) => {
    if (!host) return false;
    const exp = stalledHostsRef.current.get(host);
    if (!exp) return false;
    if (Date.now() > exp) {
      stalledHostsRef.current.delete(host);
      return false;
    }
    return true;
  }, []);
  const markHostStalled = useCallback((host, ttlMs = 90_000) => {
    if (!host) return;
    stalledHostsRef.current.set(host, Date.now() + ttlMs);
  }, []);
  const getBlockedHostsList = useCallback(() => {
    const now = Date.now();
    const active = [];
    for (const [h, exp] of stalledHostsRef.current.entries()) {
      if (now <= exp) active.push(h);
      else stalledHostsRef.current.delete(h);
    }
    return active;
  }, []);
  const tokenRefreshHistoryRef = useRef([]);
  const isRefreshingTokenRef = useRef(false);
  const totalEpisodes = totalEps || anime?.episodes || 0;
  const epParamRef = useRef(epParam);
  useEffect(() => { epParamRef.current = epParam; }, [epParam]);
  const animeRef = useRef(anime);
  useEffect(() => { animeRef.current = anime; }, [anime]);
  const settingsRef = useRef(settings);
  useEffect(() => { settingsRef.current = settings; }, [settings]);
  const mountedRef = useRef(true);

  const clearAllErrorTimers = useCallback(() => {
    if (scrapeTimeoutTimerRef.current) {
      clearTimeout(scrapeTimeoutTimerRef.current);
      scrapeTimeoutTimerRef.current = null;
    }
    if (errorGraceTimerRef.current) {
      clearTimeout(errorGraceTimerRef.current);
      errorGraceTimerRef.current = null;
    }
    if (server1WaitTimerRef.current) {
      clearTimeout(server1WaitTimerRef.current);
      server1WaitTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearAllErrorTimers();
      resetPlaybackBufferState();
      if (prefetchTimerRef.current) {
        clearTimeout(prefetchTimerRef.current);
        prefetchTimerRef.current = null;
      }
      if (nextEpisodePrefetchTimerRef.current) {
        clearTimeout(nextEpisodePrefetchTimerRef.current);
        nextEpisodePrefetchTimerRef.current = null;
      }
      if (nextEpPrewarmTimerRef.current) {
        clearTimeout(nextEpPrewarmTimerRef.current);
        nextEpPrewarmTimerRef.current = null;
      }
    };
  }, [clearAllErrorTimers]);

  useEffect(() => {
    setStreamErr(null);
    setStreamErrCode(null);
    clearAllErrorTimers();
    silentRetryCountRef.current = 0; // reset auto-retry counter on episode change
    failoverAttemptsRef.current = 0;
    lastFailoverAtRef.current = 0;
    lastFailoverKeyRef.current = '';
    stalledHostsRef.current.clear();
    resetPlaybackBufferState();
  }, [epParam, clearAllErrorTimers]);

  // ⚡ Extracting Timeout Watchdog: Guarantees extracting spinner NEVER gets stuck indefinitely
  const extractingWatchdogRef = useRef(null);
  useEffect(() => {
    if (extracting) {
      if (extractingWatchdogRef.current) clearTimeout(extractingWatchdogRef.current);
      extractingWatchdogRef.current = setTimeout(() => {
        console.warn('[useAnimeStream] Extracting watchdog timeout (7.5s) — forcing extraction reset');
        setExtracting(false);
        setLoadStream(false);
      }, 7500);
    } else {
      if (extractingWatchdogRef.current) {
        clearTimeout(extractingWatchdogRef.current);
        extractingWatchdogRef.current = null;
      }
    }
    return () => {
      if (extractingWatchdogRef.current) {
        clearTimeout(extractingWatchdogRef.current);
        extractingWatchdogRef.current = null;
      }
    };
  }, [extracting]);

  // ⚡ Global Auto-Tracking & Cloudflare Edge Sync
  // Automatically feeds working servers, slugs, and direct streams to Cloudflare
  // so ALL users worldwide benefit from instant edge caching and verified mappings.
  const reportPlaybackSuccess = useCallback((srv, streamUrl) => {
    if (!anime?.id || !srv) return;
    const anilistId = Number(anime.id);
    if (!anilistId || isNaN(anilistId)) return;

    const srvName = (srv.name || '').toLowerCase();
    const slugPayload = {};

    // 1. Determine provider slug from server metadata or stored cache
    if (srv.slug) {
      if (srvName.includes('anihd') || srvName.includes('koto') || srv.kotoId) {
        slugPayload.koto = srv.slug;
        if (srv.kotoId) slugPayload.kotoId = srv.kotoId;
      } else if (srvName.includes('waves')) {
        slugPayload.waves = srv.slug;
      } else {
        slugPayload.neko = srv.slug;
      }
    }

    // Fallback: check stored local slugs
    if (!slugPayload.neko && !slugPayload.koto && !slugPayload.waves) {
      const nekoSlug = getPersistedSlug(anilistId, 'neko');
      const kotoSlug = getPersistedSlug(anilistId, 'anikoto');
      const wavesSlug = getPersistedSlug(anilistId, 'waves');
      if (nekoSlug) slugPayload.neko = nekoSlug;
      if (kotoSlug) slugPayload.koto = kotoSlug;
      if (wavesSlug) slugPayload.waves = wavesSlug;
    }

    // Fire-and-forget report to Cloudflare D1 + KV
    if (Object.keys(slugPayload).length > 0) {
      reportSuccessfulPlay(anilistId, slugPayload);
    }

    // 2. Cache direct stream on Cloudflare Edge KV for 2 hours (10-25ms fast start for all users)
    if (streamUrl && isDirectStreamUrl(streamUrl) && epParam) {
      const epNum = Number(epParam);
      if (epNum > 0) {
        // Prevent reporting if user has already navigated to another episode
        if (epParamRef.current && Number(epParamRef.current) !== epNum) {
          console.warn(`[reportPlaybackSuccess] Stale report: live ep is ${epParamRef.current}, reported ep was ${epNum}`);
          return;
        }
        // ⚡ Cross-episode anti-poison guard: abort if streamUrl belongs to another episode!
        if (isCrossEpisodeDuplicate(anime, epNum, streamUrl)) {
          console.warn(`[reportPlaybackSuccess] Aborting report for ep ${epNum}: stream URL belongs to another episode!`);
          return;
        }

        // Strictly build verified servers for THIS episode
        const playingServer = {
          name: srv.name,
          originalName: srv.originalName || srv.name,
          type: srv.type || 'sub',
          family: srv.family || getServerFamily(srv),
          embedUrl: srv.embedUrl || '',
          videoUrl: streamUrl,
          referer: srv.referer,
          isHLS: Boolean(srv.isHLS || streamUrl.includes('.m3u8')),
          subtitles: srv.subtitles || []
        };

        const readyServers = [playingServer];

        // Only include other servers from serversRef.current if they:
        // - Have a direct stream URL
        // - Do NOT match streamUrl with a different type
        // - Are strictly verified NOT to collide with any other episode
        (serversRef.current || []).forEach(s => {
          if (!s.videoUrl || !isDirectStreamUrl(s.videoUrl)) return;
          const u = s.videoUrl.toLowerCase();
          if (u.includes('expires=')) return;
          if (isCrossEpisodeDuplicate(anime, epNum, s.videoUrl)) return;

          const already = readyServers.some(r => r.videoUrl === s.videoUrl || (r.name === s.name && r.type === s.type));
          if (!already) {
            readyServers.push({
              name: s.name,
              originalName: s.originalName || s.name,
              type: s.type || 'sub',
              family: s.family || getServerFamily(s),
              embedUrl: s.embedUrl || '',
              videoUrl: s.videoUrl,
              referer: s.referer,
              isHLS: Boolean(s.isHLS),
              subtitles: s.subtitles || srv.subtitles || []
            });
          }
        });

        reportCloudStream(anilistId, epNum, {
          sources: [{ url: streamUrl, isM3U8: Boolean(srv.isHLS || streamUrl.includes('.m3u8')) }],
          servers: readyServers,
          server: srv.name,
          subtitles: srv.subtitles || [],
          headers: srv.headers || (srv.referer ? { Referer: srv.referer } : {})
        });
      }
    }
  }, [anime, epParam]);

  // Keep refs in sync with state
  useEffect(() => { serversRef.current = servers; }, [servers]);
  // ⚡ CRITICAL: audioTrackRef is used in synchronous callbacks (selectServer) so it MUST be
  // kept in sync both via useEffect AND via the setAudioTrack wrapper to prevent DUB/SUB mismatch.
  useEffect(() => { audioTrackRef.current = audioTrack; }, [audioTrack]);
  useEffect(() => { activeTypeRef.current = activeType; }, [activeType]);

  // Synchronized audioTrack setter — updates ref immediately (synchronous) then schedules state update
  const setAudioTrackSync = useCallback((trk) => {
    const finalTrack = trk === 'dub' ? 'dub' : 'sub';
    audioTrackRef.current = finalTrack;
    setAudioTrack(finalTrack);
    userSelectedServerRef.current = false;
  }, []);

  // Sync track preference when anime, episode, or route initialAudioTrack changes
  useEffect(() => {
    if (anime?.id) {
      startWatchingSession(anime.id);
    }
    const nextAnimeId = anime?.id ?? null;
    const isNewRouteTrack = Boolean(
      normalizedInitialTrack &&
      (
        lastInitialTrackRef.current.animeId !== nextAnimeId ||
        lastInitialTrackRef.current.track !== normalizedInitialTrack
      )
    );
    if (isNewRouteTrack) {
      lastInitialTrackRef.current = { animeId: nextAnimeId, track: normalizedInitialTrack };
      userSelectedTrackRef.current = false;
      setSessionPreferredTrack(normalizedInitialTrack, true);
    }

    const finalTrack = resolvePreferredAudioTrack({
      anime,
      epParam,
      normalizedInitialTrack: isNewRouteTrack ? normalizedInitialTrack : null,
      settings: settingsRef.current,
    });
    if (audioTrackRef.current !== finalTrack) {
      setAudioTrackSync(finalTrack);
    }
    if (!hasExplicitSessionTrack() && getSessionPreferredTrack() !== finalTrack) {
      setSessionPreferredTrack(finalTrack, false);
    }
  }, [anime, epParam, normalizedInitialTrack, settings?.autoSelectDub, setAudioTrackSync]);

  const subServers = useMemo(() => servers.filter(s => (s.type || 'sub') === 'sub'), [servers]);
  const dubServers = useMemo(() => servers.filter(s => s.type === 'dub'), [servers]);
  const englishDubServers = dubServers;

  const getTrackServers = useCallback((serverList, trk) => {
    const list = serverList || [];
    if (trk === 'dub') {
      return list.filter(s => s.type === 'dub');
    }
    return list.filter(s => (s.type || 'sub') === 'sub');
  }, []);

  const activeServerRef = useRef(activeServer);
  useEffect(() => { activeServerRef.current = activeServer; }, [activeServer]);

  const scheduleReportSuccess = useCallback((srvObj) => {
    const scheduledEp = epParam;
    if (nextEpisodePrefetchTimerRef.current) {
      clearTimeout(nextEpisodePrefetchTimerRef.current);
    }
    nextEpisodePrefetchTimerRef.current = setTimeout(() => {
      if (epParamRef.current === scheduledEp && activeUrlRef.current && animeRef.current) {
        reportPlaybackSuccess(srvObj, activeUrlRef.current);
      }
    }, 3500);
  }, [epParam, reportPlaybackSuccess]);

  const prefetchUpcomingEpisode = useCallback((force = false) => {
    const curAnime = animeRef.current;
    const curEp = Number(epParamRef.current || 0);
    if (!curAnime || !curEp) return;
    if (totalEpisodes && curEp >= Number(totalEpisodes)) return;
    const trk = audioTrackRef.current || 'sub';
    const srvName = activeServerRef.current?.name || preferredServerRef.current || null;
    const pfKey = `${curAnime.id || curAnime.idMal || 'anime'}_${curEp + 1}_${trk}`;
    if (!force && prefetchedNextKeyRef.current === pfKey) return;
    prefetchedNextKeyRef.current = pfKey;
    prefetchNextEpisode(curAnime, curEp, totalEpisodes, srvName, trk).catch(() => { });
  }, [totalEpisodes]);


  // Resolves SUB server in background when watching DUB to share rich dialogue subtitles
  const resolveSubSubtitlesForDub = useCallback(async (currentAnime, currentEp) => {
    if (!currentAnime || !currentEp) return;
    const animeId = currentAnime?.id || currentAnime?.idMal || currentAnime?.title?.romaji || 'anime';
    const fetchKey = `${animeId}_${currentEp}`;

    // 1. Check if we already have episode subtitles in persistent cache
    const cachedSubs = getEpisodeSubtitles(animeId, currentEp);
    if (cachedSubs && cachedSubs.length > 0) {
      if (lastFetchedRef.current !== fetchKey) return;
      const enriched = enrichDubSubtitles(serversRef.current, cachedSubs);
      setServers(enriched);
      serversRef.current = enriched;
      const tracks = buildAllSubtitleTracks(enriched);
      setAllSubtitleTracks(tracks);
      setActiveServer(prev => {
        if (!prev) return prev;
        const currentSubs = prev.subtitles || [];
        const seenUrls = new Set(currentSubs.map(s => s.file || s.url));
        const combined = [...currentSubs];
        for (const cs of cachedSubs) {
          const f = cs.file || cs.url;
          if (f && !seenUrls.has(f)) {
            seenUrls.add(f);
            combined.push(cs);
          }
        }
        return { ...prev, subtitles: combined };
      });
      return;
    }

    if (inFlightSubSubsRef.current === fetchKey) return;
    inFlightSubSubsRef.current = fetchKey;

    try {
      // Find candidate SUB servers to extract dialogue subtitles from (strictly AniHD or MegaPlay)
      const subList = (serversRef.current || []).filter(s => {
        const type = s.type || 'sub';
        const name = (s.originalName || s.name || '').toLowerCase();
        return type === 'sub' && (name.includes('anihd') || name.includes('megaplay') || name.includes('server 1'));
      });

      let targetSub = null;
      if (subList.length > 0) {
        // Prioritize AniHD > MegaPlay
        const sortedSubs = [...subList].sort((a, b) => {
          const aName = (a.originalName || a.name || '').toLowerCase();
          const bName = (b.originalName || b.name || '').toLowerCase();
          const aP = aName.includes('anihd') ? 1 : 2;
          const bP = bName.includes('anihd') ? 1 : 2;
          return aP - bP;
        });
        targetSub = sortedSubs[0];
      }

      // Wait for healthy playback buffer (>= 12s) so DUB subtitle extraction never steals initial cellular bandwidth
      await waitForHealthyBuffer(8000, 350);
      if (inFlightSubSubsRef.current !== fetchKey || lastFetchedRef.current !== fetchKey) return;

      let resolvedSubs = null;
      let updatedList = serversRef.current;

      if (targetSub) {
        console.log(`[useAnimeStream] Resolving sub server "${targetSub.name}" in background to share subtitles with DUB...`);
        const resolved = await resolveSingleServer(targetSub, currentAnime, currentEp);
        resolvedSubs = resolved?.subtitles;
        if (resolvedSubs?.length > 0) {
          updatedList = serversRef.current.map(s => {
            if (s.name === targetSub.name && (s.type || 'sub') === 'sub') {
              return { ...s, ...resolved };
            }
            return s;
          });
        }
      }

      // If targetSub was missing or had 0 subtitles, check cached subtitles, then fetch if still missing
      if (!resolvedSubs || resolvedSubs.length === 0) {
        resolvedSubs = getEpisodeSubtitles(animeId, currentEp);
      }
      if (!resolvedSubs || resolvedSubs.length === 0) {
        resolvedSubs = await fetchSubtitlesForEpisode(currentAnime, currentEp, targetSub);
      }

      if (lastFetchedRef.current !== fetchKey) return;

      if (resolvedSubs && resolvedSubs.length > 0) {
        saveEpisodeSubtitles(animeId, currentEp, resolvedSubs);
        const enriched = enrichDubSubtitles(updatedList, resolvedSubs);
        setServers(enriched);
        serversRef.current = enriched;
        const tracks = buildAllSubtitleTracks(enriched);
        setAllSubtitleTracks(tracks);

        // Inject into currently active playing server so AniPlayer immediately gets the subtitles!
        setActiveServer(prev => {
          if (!prev) return prev;
          const currentSubs = prev.subtitles || [];
          const seenUrls = new Set(currentSubs.map(s => s.file || s.url));
          const combined = [...currentSubs];
          for (const rs of resolvedSubs) {
            const f = rs.file || rs.url;
            if (f && !seenUrls.has(f)) {
              seenUrls.add(f);
              combined.push(rs);
            }
          }
          return { ...prev, subtitles: combined };
        });
        console.log(`[useAnimeStream] Successfully shared ${resolvedSubs.length} sub subtitles with DUB!`);
      }
    } catch (e) {
      console.warn('[useAnimeStream] Failed background sub subtitle resolution:', e.message);
    } finally {
      inFlightSubSubsRef.current = null;
    }
  }, []);

  // ⚡ Guaranteed 100% Subtitle Availability:
  // If active playing server has 0 subtitles, immediately queries cache and triggers fast background extraction!
  const ensureEpisodeSubtitles = useCallback((targetSrv, existingSubs = []) => {
    if (existingSubs && existingSubs.length > 0) {
      setAllSubtitleTracks(buildAllSubtitleTracks([targetSrv, ...serversRef.current]));
      return;
    }
    const currentAnime = animeRef.current || anime;
    const currentEp = epParamRef.current || epParam;
    if (!currentAnime || !currentEp) return;
    const animeId = currentAnime?.id || currentAnime?.idMal || currentAnime?.title?.romaji || 'anime';

    // 1. Check synchronous cache first
    const cachedSubs = getEpisodeSubtitles(animeId, currentEp);
    if (cachedSubs && cachedSubs.length > 0) {
      setActiveServer(prev => {
        if (!prev) return prev;
        if (!prev.subtitles || prev.subtitles.length === 0) {
          return { ...prev, subtitles: cachedSubs };
        }
        return prev;
      });
      setAllSubtitleTracks(cachedSubs);
      const reEnriched = enrichDubSubtitles(serversRef.current, cachedSubs);
      setServers(reEnriched);
      serversRef.current = reEnriched;
      return;
    }

    // 2. Immediately trigger background subtitle fetch (strictly AniHD or MegaPlay)
    const subCandidate = [targetSrv, ...serversRef.current].find(s =>
      (s.type || 'sub') === 'sub' &&
      s.embedUrl &&
      typeof s.embedUrl === 'string' &&
      s.embedUrl.startsWith('http') &&
      ((s.originalName || s.name || '').toLowerCase().includes('anihd') || (s.originalName || s.name || '').toLowerCase().includes('megaplay') || s.rank === 1)
    ) || targetSrv;

    fetchSubtitlesForEpisode(currentAnime, currentEp, subCandidate).then(subs => {
      if (subs && subs.length > 0) {
        saveEpisodeSubtitles(animeId, currentEp, subs);
        setActiveServer(prev => {
          if (!prev) return prev;
          const curSubs = prev.subtitles || [];
          if (curSubs.length === 0) return { ...prev, subtitles: subs };
          return prev;
        });
        setAllSubtitleTracks(subs);
        serversRef.current = serversRef.current.map(s => {
          if (targetSrv && ((s.id && targetSrv.id && s.id === targetSrv.id) || (s.name === targetSrv.name && s.type === targetSrv.type))) {
            return { ...s, subtitles: subs };
          }
          return s;
        });
        const reEnriched = enrichDubSubtitles(serversRef.current, subs);
        setServers(reEnriched);
        serversRef.current = reEnriched;
        saveCachedServers(currentAnime, currentEp, reEnriched, false);
        if (activeServerRef.current) {
          updateCachedEpisodeServer(currentAnime, currentEp, { ...activeServerRef.current, subtitles: subs });
        }
      }
    }).catch(() => { });
  }, [anime, epParam]);

  // selectServer: reads serversRef.current as fallback — stable callback, no array dep
  const selectServer = useCallback(async (srv, srvList, isManual = false) => {
    if (!srv) return;
    const srvFam = srv.family || getServerFamily(srv);
    if (srv.videoUrl && isFamilyStreamContaminated(srvFam, srv.videoUrl, srv.referer)) {
      console.warn(`[selectServer] Purged contaminated stream for ${srv.name} (${srvFam})`);
      srv.videoUrl = '';
      srv.isHLS = false;
    }
    const fetchKeyAtStart = `${anime?.id}_${epParam}`;
    const srvTrack = (srv.type === 'dub') ? 'dub' : 'sub';
    const srvKey = `${srv.id || srv.name}_${srvTrack}`;

    // Prevent duplicate in-flight resolution if user taps the same server within 2.5 seconds
    if (isManual && inFlightServerRef.current === srvKey && (Date.now() - (inFlightServerTimeRef.current || 0)) < 2500) {
      console.log(`[useAnimeStream] Server "${srvKey}" already resolving — ignoring duplicate tap`);
      return;
    }

    const epCtxNow = `${anime?.id || ''}_ep${epParam || ''}`;
    const wasOnCooldown = Boolean(
      (srv._cooldownUntil && srv._cooldownUntil > Date.now()) ||
      isServerOnCooldown(srv, epCtxNow)
    );
    const token = ++serverSwitchTokenRef.current;
    if (isManual) {
      userSelectedServerRef.current = true;
      userSelectedTrackRef.current = true;
      clearServerCooldown(srv, epCtxNow);
      stalledHostsRef.current.clear();
      failoverAttemptsRef.current = 0;
      lastFailoverKeyRef.current = '';
      lastFailoverAtRef.current = 0;
      srv = { ...srv, _failed: false, _cooldownUntil: 0 };
      if (wasOnCooldown) {
        srv.videoUrl = '';
        srv.isHLS = false;
      }
      if (Array.isArray(serversRef.current) && serversRef.current.length > 0) {
        const clearedList = serversRef.current.map(s =>
          ((s.id && srv.id && s.id === srv.id) || (s.name === srv.name && (s.type || 'sub') === srvTrack))
            ? { ...s, _failed: false, _cooldownUntil: 0 }
            : s
        );
        serversRef.current = clearedList;
        setServers(clearedList);
      }
    }
    setServerSwitchToken(token);
    inFlightServerRef.current = srvKey;
    inFlightServerTimeRef.current = Date.now();
    currentPriorityRef.current = getServerSortPriority(srv.name, srv.type, srv.isHLS, srv.family);
    if (isManual) {
      if (srv?.name) {
        preferredServerRef.current = srv.name;
        setSessionPreferredServer(srv.name);
      }
      if (srvTrack) {
        setSessionPreferredTrack(srvTrack, true);
      }
      if (srvTrack && srvTrack !== audioTrackRef.current) {
        setAudioTrackSync(srvTrack);
      }
    } else {
      // ⚡ Automated selection: NEVER overwrite user's selected track or mutate audioTrack!
      if (srv?.name && srvTrack === audioTrackRef.current) {
        preferredServerRef.current = srv.name;
        setSessionPreferredServer(srv.name);
      }
    }
    setActiveServer({ ...srv, type: srvTrack });
    setActiveName(srv.name || '');
    setActiveType(srvTrack);
    activeTypeRef.current = srvTrack;
    setStreamErr(null);
    setStreamErrCode(null);
    setExtracting(false);

    const isDub = srvTrack === 'dub' || (srv.name || '').toLowerCase().includes('dub');
    if (isDub) {
      resolveSubSubtitlesForDub(anime, epParam);
    }

    const listToUse = (srvList && srvList.length > 0) ? srvList : (serversRef.current || []);

    const handleScrapeError = () => {
      setExtracting(false);
      setLoadStream(false);
      setActiveUrl('');
      activeUrlRef.current = '';
      inFlightServerRef.current = null;
      setStreamErr(`Unable to load stream for "${srv.name}". Please tap retry or select another server.`);
    };

    const tryNextServerOrFail = () => {
      if (token !== serverSwitchTokenRef.current) return;
      const epCtx = `${anime?.id || ''}_ep${epParam || ''}`;
      const failedHost = getCdnHost(srv.videoUrl);
      if (!isManual && failedHost) markHostStalled(failedHost);

      let cdUntil = 0;
      if (srv._hard404) {
        if (srv.videoUrl) markStreamUrlDead(srv.videoUrl);
        if (srv.embedUrl) markStreamUrlDead(srv.embedUrl);
      } else {
        cdUntil = markServerCooldown(srv, epCtx, 60_000);
      }

      // ⚡ Auto-Mirror Failover: Try distinct-CDN backup mirrors BEFORE switching away from this Server pill!
      if (Array.isArray(srv.mirrors) && srv.mirrors.length > 0) {
        const mirrors = [...srv.mirrors];
        const distinctIdx = mirrors.findIndex(m => {
          const mHost = getCdnHost(m.videoUrl);
          if (mHost && isHostStalled(mHost)) return false;
          if (m.videoUrl && (isStreamUrlDead(m.videoUrl) || isUrlOnCooldown(m.videoUrl))) return false;
          return true;
        });
        const pickIdx = distinctIdx >= 0 ? distinctIdx : -1;
        if (pickIdx >= 0) {
          const nextMirror = mirrors.splice(pickIdx, 1)[0];
          console.log(`[useAnimeStream] Primary link for "${srv.name}" stalled/failed, trying mirror "${nextMirror.originalName || nextMirror.name}"...`);
          return selectServer({
            ...srv,
            ...nextMirror,
            videoUrl: nextMirror.videoUrl || '',
            isHLS: Boolean(nextMirror.isHLS && nextMirror.videoUrl),
            name: srv.name,
            displayName: srv.displayName,
            family: srv.family,
            mirrors,
            _cooldownUntil: cdUntil,
          }, listToUse, isManual);
        }
      }

      // Keep the server pill visible (demoted via cooldown instead of deleted!) so users never lose Server 1 mid-watch
      if (Array.isArray(serversRef.current) && serversRef.current.length > 0) {
        const markedList = serversRef.current.map(s =>
          ((s.id && srv.id && s.id === srv.id) || (s.name === srv.name && (s.type || 'sub') === srvTrack))
            ? { ...s, _cooldownUntil: cdUntil || (Date.now() + 60_000) }
            : s
        );
        serversRef.current = markedList;
        setServers(markedList);
      }

      const pool = rankWorkingServers(getTrackServers(serversRef.current.length > 0 ? serversRef.current : listToUse, srvTrack), epCtx);
      const remainingServers = pool.filter(s => {
        const same = (s.id && srv.id) ? s.id === srv.id : (s.name === srv.name && (s.type || 'sub') === srvTrack);
        if (same) return false;
        const sHost = getCdnHost(s.videoUrl);
        if (sHost && isHostStalled(sHost)) return false;
        return !isServerOnCooldown(s, epCtx);
      });

      if (!isManual && remainingServers.length > 0) {
        console.log(`[useAnimeStream] Server "${srv.name}" (${srvTrack}) switched after cooldown to "${remainingServers[0].name}"...`);
        return selectServer(remainingServers[0], serversRef.current, false);
      }

      if (expandBackupsRef.current) {
        console.log(`[useAnimeStream] Primary servers on cooldown/failed, triggering backup expander...`);
        expandBackupsRef.current();
      }
      if (isScrapingRef.current && remainingServers.length > 0) {
        console.log(`[useAnimeStream] Server "${srv.name}" failed, but live scrapers are still running. Waiting for remaining servers...`);
        inFlightServerRef.current = null;
        setExtracting(true);
        return;
      }
      const subTrackExists = getTrackServers(serversRef.current.length > 0 ? serversRef.current : listToUse, 'sub').length > 0;
      if (!isManual && !isScrapingRef.current && srvTrack === 'sub' && !hasEverPlayedRef.current && !userSelectedTrackRef.current && !subTrackExists) {
        const dubFallbackPool = rankWorkingServers(getTrackServers(serversRef.current.length > 0 ? serversRef.current : listToUse, 'dub'), epCtx);
        const readyDub = dubFallbackPool.find(s => !s.isPlaceholder && (s.embedUrl || s.videoUrl) && !isServerOnCooldown(s, epCtx));
        if (readyDub) {
          console.log(`[useAnimeStream] All SUB servers unavailable for ep ${epParam}; immediately switching to DUB ("${readyDub.name}").`);
          audioTrackRef.current = 'dub';
          setAudioTrack('dub');
          showToast?.(`Subtitled stream unavailable for Episode ${epParam} — playing Dub`);
          return selectServer(readyDub, serversRef.current.length > 0 ? serversRef.current : listToUse, false);
        }
      }
      handleScrapeError();
    };

    const prevType = audioTrackRef.current || 'sub';
    const isLangOrTrackSwitch = srvTrack !== prevType;

    // Placeholder server
    const isPlaceholder = Boolean(srv.isPlaceholder) || (Boolean(srv.videoUrl) && srv.videoUrl.includes('proxy/placeholder'));
    if (isPlaceholder) {
      setExtracting(true);
      setActiveName(srv.name);
      const pType = srv.type || 'sub';
      setActiveType(pType);
      activeTypeRef.current = pType;
      try {
        const resolved = await resolvePlaceholderServer(anime, epParam, srv.name, srv.type || 'sub');
        setExtracting(false);
        const updatedList = listToUse.map(s => {
          if (s.name === srv.name && s.type === srv.type) {
            return { ...s, ...resolved, isPlaceholder: false };
          }
          return s;
        });
        setServers(updatedList);
        serversRef.current = updatedList;
        selectServer({ ...srv, ...resolved, isPlaceholder: false }, updatedList);
        return;
      } catch (err) {
        setExtracting(false);
        tryNextServerOrFail();
        return;
      }
    }

    // Unresolved / embed server — lazy resolution on demand
    const isUnresolved = !isDirectStreamUrl(srv.videoUrl);
    if (isUnresolved) {
      setActiveName(srv.name);
      const uType = srv.type || 'sub';
      setActiveType(uType);
      activeTypeRef.current = uType;
      setExtracting(true);
      // Keep existing activeUrl during extraction so AniPlayer stays mounted with loading overlay,
      // preventing orientation flicker and preserving playback position across server switches.

      try {
        // ⚡ Hard timeout: prevent any single server from hanging the UI forever.
        const RESOLVE_TIMEOUT_MS = 8000;
        const withServerTimeout = (p) => Promise.race([
          p,
          new Promise((_, rej) => setTimeout(() => rej(new Error(`Server resolution timed out after ${RESOLVE_TIMEOUT_MS}ms`)), RESOLVE_TIMEOUT_MS))
        ]);

        // Directly resolve the selected server with in-flight deduplication
        const blockedList = !isManual ? getBlockedHostsList() : [];
        const resolved = await withServerTimeout(
          resolveSingleServer(srv, anime, epParam, {
            bypassCache: Boolean(isManual && wasOnCooldown),
            blockedHosts: blockedList,
          })
        );

        if (token !== serverSwitchTokenRef.current || lastFetchedRef.current !== fetchKeyAtStart) {
          console.log(`[useAnimeStream] Server selection "${srv.name}" superseded by newer selection or episode switch — ignoring`);
          inFlightServerRef.current = null;
          return;
        }

        setExtracting(false);

        const resolvedHost = getCdnHost(resolved?.videoUrl);
        const hasOtherNonStalled = Boolean(
          (Array.isArray(srv.mirrors) && srv.mirrors.some(m => {
            const mh = getCdnHost(m?.videoUrl);
            return (!mh || !isHostStalled(mh)) && (!m?.videoUrl || !isStreamUrlDead(m.videoUrl));
          })) ||
          getTrackServers(serversRef.current || [], srvTrack).some(s => {
            if (s.name === srv.name) return false;
            const sh = getCdnHost(s?.videoUrl);
            return (!sh || !isHostStalled(sh)) && !isServerOnCooldown(s, epCtxNow);
          })
        );
        if (!isManual && resolvedHost && isHostStalled(resolvedHost) && hasOtherNonStalled) {
          console.warn(`[useAnimeStream] Resolved mirror still points to stalled CDN (${resolvedHost}) — advancing to next distinct mirror`);
          inFlightServerRef.current = null;
          tryNextServerOrFail();
          return;
        }

        if (resolved?.videoUrl && isDirectStreamUrl(resolved.videoUrl)) {
          // ⚡ Fake DUB Detection: Only reject when audio inspection explicitly confirms non-English audio
          const isDubTrack = srvTrack === 'dub';
          const resolvedSubs = resolved.subtitles || [];
          const hasFullEnglishDialogueSubs = resolvedSubs.some(s => {
            const lbl = (s.label || '').toLowerCase();
            return lbl === 'english' || lbl === 'english (sdh)' || lbl === 'en';
          });
          const hasExplicitNonEnglishAudio = resolved.hasEnglishAudio === false;
          if (isDubTrack && hasFullEnglishDialogueSubs && hasExplicitNonEnglishAudio) {
            console.warn(`[useAnimeStream] Fake DUB detected for ${anime?.title?.english || anime?.id} ep ${epParam}: stream is subtitled Japanese. Auto-switching to Sub.`);
            if (anime?.id) {
              setEpisodeDubAvailability(anime.id, epParam, false);
              saveStoredAnimeDubStatus(anime.id, false);
            }
            showToast?.('English Dub is not available for this episode — playing Sub');
            setAudioTrack('sub');
            audioTrackRef.current = 'sub';
            const cleanList = (serversRef.current || []).filter(s => s.type !== 'dub');
            setServers(cleanList);
            serversRef.current = cleanList;
            const subPool = cleanList.filter(s => (s.type || 'sub') === 'sub');
            if (subPool.length > 0) {
              return selectServer(subPool[0], cleanList, false);
            }
          }

          const finalSubs = (resolved.subtitles && resolved.subtitles.length > 0) ? resolved.subtitles : (srv.subtitles || []);
          const isHlsStream = Boolean(resolved.isHLS !== undefined ? resolved.isHLS : (resolved.videoUrl?.includes('.m3u8')));
          const updatedSrv = { ...srv, ...resolved, name: srv.name, type: srvTrack, isHLS: isHlsStream, subtitles: finalSubs };

          setActiveServer(updatedSrv);
          setActiveName(srv.name);
          setActiveType(srvTrack);
          activeTypeRef.current = srvTrack;
          // ⚡ Never mutate audioTrack from background server resolution
          currentPriorityRef.current = getServerSortPriority(srv.name, srvTrack, srv.isHLS, srv.family);
          setActiveUrl(resolved.videoUrl);
          activeUrlRef.current = resolved.videoUrl;
          hasEverPlayedRef.current = true;
          updatePlaybackBufferState({ hasActiveUrl: true, isBuffering: true, bufferedAheadSec: 0 });
          setIsActiveHLS(isHlsStream);
          setLoadStream(false);
          setExtracting(false);
          inFlightServerRef.current = null;
          reportPlaybackSuccess(updatedSrv, resolved.videoUrl);

          // Lightweight Edge KV play confirmation once playback starts
          scheduleReportSuccess(updatedSrv);

          // Always merge into the latest live serversRef so servers discovered in parallel are NEVER wiped out
          const baseList = serversRef.current.length > 0 ? serversRef.current : listToUse;
          const updatedList = baseList.map(s => {
            if ((s.id && srv.id && s.id === srv.id) || (s.name === srv.name && s.type === srv.type)) {
              return updatedSrv;
            }
            return s;
          });
          const cachedSubs = getEpisodeSubtitles(anime?.id, epParam);
          const enriched = enrichDubSubtitles(updatedList, cachedSubs);
          setServers(enriched);
          serversRef.current = enriched;
          setAllSubtitleTracks(buildAllSubtitleTracks(enriched));
          updateCachedEpisodeServer(anime, epParam, updatedSrv);
          saveCachedServers(anime, epParam, enriched, enriched.length < 3);
          if (isDub) {
            resolveSubSubtitlesForDub(anime, epParam);
          }
          if (!finalSubs || finalSubs.length === 0) {
            ensureEpisodeSubtitles(updatedSrv, finalSubs);
          }
          return;
        } else {
          console.warn(`[useAnimeStream] Lazy resolution failed for server ${srv.name}. Trying next server...`);
          inFlightServerRef.current = null;
          tryNextServerOrFail();
          return;
        }
      } catch (err) {
        console.warn(`[useAnimeStream] Lazy resolution error for ${srv.name}:`, err.message);
        setExtracting(false);
        inFlightServerRef.current = null;
        tryNextServerOrFail();
        return;
      }
    }

    const srvNameLower = (srv.name || '').toLowerCase();
    const srvOrigLower = (srv.originalName || '').toLowerCase();
    const srvUrlLower = (srv.videoUrl || '').toLowerCase();
    const isMegaVid = srvNameLower.includes('megavid') || srvUrlLower.includes('megavid') || srvOrigLower.includes('megavid') || srvUrlLower.includes('dramahot') || srvUrlLower.includes('drama1.cfd') || srvUrlLower.includes('zokoanime') || (srv.family === 'waves' && !srvUrlLower.includes('echovideo') && !srvUrlLower.includes('vhscdn'));
    const isWaves = !isMegaVid && ((srv.family === 'waves') ||
      (srv.provider === 'AniWaves') ||
      srvNameLower.includes('waves') ||
      srvOrigLower.includes('waves') ||
      srvUrlLower.includes('winghoster') ||
      srvUrlLower.includes('echovideo') ||
      srvUrlLower.includes('roburnt') ||
      srvUrlLower.includes('dpopdrop') ||
      srvUrlLower.includes('burntburst') ||
      srvUrlLower.includes('savedly') ||
      srvUrlLower.includes('eclipseharbor') ||
      srvUrlLower.includes('emeralddrift'));

    // Only resolve Waves / EchoVideo if it does NOT have a direct stream URL yet
    if (isWaves && (!srv.videoUrl || !isDirectStreamUrl(srv.videoUrl))) {
      try {
        setExtracting(true);
        const resolved = await resolveSingleServer(srv, anime, epParam);
        setExtracting(false);
        if (resolved?.videoUrl && isDirectStreamUrl(resolved.videoUrl)) {
          srv = {
            ...srv,
            ...resolved,
            isHLS: resolved.isHLS !== undefined ? resolved.isHLS : true,
          };
        }
      } catch (_) {
        setExtracting(false);
      }
    }

    // Direct HLS / MP4 server
    if (srv.videoUrl && isDirectStreamUrl(srv.videoUrl)) {
      let effectiveReferer = srv.referer;
      const srvOrigLower = (srv.originalName || '').toLowerCase();
      if (srvUrlLower.includes('vidmoly') || srvNameLower.includes('vidmoly') || srvUrlLower.includes('vmpx') || srvUrlLower.includes('vmbox') || srvUrlLower.includes('vmnow') || srvOrigLower.includes('vidmoly')) {
        effectiveReferer = 'https://vidmoly.biz/';
      } else if (srvUrlLower.includes('vidtube') || srvUrlLower.includes('crystaldrift') || srvUrlLower.includes('mistyhorizon')) {
        effectiveReferer = 'https://vidtube.site/';
      } else if (srvUrlLower.includes('vid.megaplay.su')) {
        effectiveReferer = 'https://vid.megaplay.su/';
      } else if ((srvUrlLower.includes('dramahot') || srvUrlLower.includes('drama1.cfd') || srvUrlLower.includes('zokoanime')) && !effectiveReferer) {
        effectiveReferer = 'https://zokoanime.video/';
      } else if (!effectiveReferer && (srvNameLower.includes('megavid') || srvUrlLower.includes('megavid'))) {
        effectiveReferer = 'https://megavid.buzz/';
      } else if (!effectiveReferer) {
        if (
          srvNameLower.includes('anihd') || srvNameLower.includes('megaplay') || srvNameLower.includes('mega') || srvNameLower.includes('vidstream') ||
          srvUrlLower.includes('nexabloom') || srvUrlLower.includes('nekotube') || srvUrlLower.includes('imgnex') || srvUrlLower.includes('veloxcdn') ||
          srvUrlLower.includes('shiora') || srvUrlLower.includes('midnightvale') || srvUrlLower.includes('wanderingworlds') ||
          srvUrlLower.includes('midnightvoyage') || srvUrlLower.includes('goldenanchor') || srvUrlLower.includes('twilightharbor')
        ) {
          effectiveReferer = 'https://megaplay.buzz/';
        } else if (isWaves || srvNameLower.includes('waves') || srvUrlLower.includes('echovideo') || srvUrlLower.includes('roburnt') || srvUrlLower.includes('dpopdrop') || srvUrlLower.includes('burntburst') || srvUrlLower.includes('savedly')) {
          effectiveReferer = 'https://play.echovideo.ru/';
        } else if (isWaves || srvNameLower.includes('waves') || srvUrlLower.includes('winghoster') || srvUrlLower.includes('echovideo') || srvUrlLower.includes('roburnt') || srvUrlLower.includes('dpopdrop') || srvUrlLower.includes('burntburst') || srvUrlLower.includes('savedly')) {
          effectiveReferer = 'https://play.vhscdn.to/';
        }
      }
      // Attach cached episode subtitles if server doesn't have them
      const cachedSubs = getEpisodeSubtitles(anime?.id, epParam);
      let subsForSrv = (srv.subtitles && srv.subtitles.length > 0) ? srv.subtitles : (cachedSubs || []);
      if ((!subsForSrv || subsForSrv.length === 0) && allSubtitleTracks && allSubtitleTracks.length > 0) {
        subsForSrv = allSubtitleTracks;
      }
      const srvToSet = { ...srv, type: srvTrack, referer: effectiveReferer || srv.referer, subtitles: subsForSrv, isPlaceholder: false };
      const isHlsStream = Boolean(srv.isHLS !== undefined ? srv.isHLS : (srv.videoUrl?.includes('.m3u8')));
      // Always merge into the latest live serversRef so servers discovered in parallel are NEVER wiped out
      const baseList = serversRef.current.length > 0 ? serversRef.current : listToUse;
      const updatedList = baseList.map(s => {
        if ((s.id && srv.id && s.id === srv.id) || (s.name === srv.name && s.type === srv.type)) {
          return srvToSet;
        }
        return s;
      });
      setServers(updatedList);
      serversRef.current = updatedList;

      setActiveServer(srvToSet);          // ← CRITICAL: provides referer+embedUrl to AniPlayer's HLS loader
      setActiveName(srv.name);
      setActiveType(srvTrack);
      activeTypeRef.current = srvTrack;
      setActiveUrl(srv.videoUrl);
      activeUrlRef.current = srv.videoUrl;
      hasEverPlayedRef.current = true;
      updatePlaybackBufferState({ hasActiveUrl: true, isBuffering: true, bufferedAheadSec: 0 });
      setIsActiveHLS(isHlsStream);
      setLoadStream(false);
      setExtracting(false);
      inFlightServerRef.current = null;
      if (isHlsStream) {
        prefetchM3U8AndFirstSegment(srvToSet.videoUrl, srvToSet.referer);
      }
      updateCachedEpisodeServer(anime, epParam, srvToSet);
      reportPlaybackSuccess(srvToSet, srv.videoUrl);

      // Lightweight Edge KV play confirmation once playback starts
      scheduleReportSuccess(srvToSet);

      if (subsForSrv && subsForSrv.length > 0) {
        setAllSubtitleTracks(buildAllSubtitleTracks([srvToSet, ...serversRef.current]));
      } else {
        ensureEpisodeSubtitles(srvToSet, subsForSrv);
      }
      if (isDub) {
        resolveSubSubtitlesForDub(anime, epParam);
      }
    } else {
      console.warn(`[useAnimeStream] Server ${srv.name} has non-direct URL (${srv.videoUrl}). Trying next server...`);
      inFlightServerRef.current = null;
      tryNextServerOrFail();
    }
  }, [anime, epParam, resolveSubSubtitlesForDub]); // ← stable callback

  const fetchStream = useCallback(async () => {
    if (!anime || !epParam) return;
    const fetchKey = `${anime.id}_${epParam}`;
    const isAdult = checkIsAdultAnime(anime);

    // ⚡ Unreleased Guard: Only block when anime status is EXPLICITLY NOT_YET_RELEASED
    // and no episodes have been discovered on servers yet. Never block partial/compact
    // anime objects (e.g. Continue Watching / History) whose status is still hydrating!
    const currentYear = new Date().getFullYear();
    const startYear = anime.startDate?.year;
    const isFutureStartMonth = Boolean(
      startYear === currentYear &&
      anime.startDate?.month &&
      (anime.startDate.month > (new Date().getMonth() + 1) ||
        (anime.startDate.month === (new Date().getMonth() + 1) && anime.startDate?.day && anime.startDate.day > new Date().getDate()))
    );
    let hasDiscoveredEps = false;
    try {
      hasDiscoveredEps = Boolean(anime?.id && Number(localStorage.getItem(`discovered_ep_count_${anime.id}`)) > 0);
    } catch (_) { }
    const trulyNotReleased = Boolean(
      !hasDiscoveredEps &&
      anime.status === 'NOT_YET_RELEASED' &&
      (!startYear || startYear > currentYear || isFutureStartMonth)
    );
    if (trulyNotReleased) {
      setStreamErr('This anime has not been released yet.');
      setLoadStream(false);
      isScrapingRef.current = false;
      return;
    }

    // ⚡ Airing Guard: Prevent scraping un-aired future episodes!
    const isAiring = !isAdult && anime.status === 'RELEASING';
    const nextEp = anime.nextAiringEpisode?.episode;
    const nowSec = Math.floor(Date.now() / 1000);
    const airingAt = anime.nextAiringEpisode?.airingAt;
    const timeUntil = airingAt
      ? (airingAt - nowSec)
      : (anime.nextAiringEpisode?.timeUntilAiring ?? 0);

    const isStartInPast = anime.startDate?.year && anime.startDate.year < currentYear;
    const isBogusNextEp1 = nextEp === 1 && (isStartInPast || (anime.episodes && anime.episodes > 1));

    if (isAiring && nextEp && Number(epParam) >= nextEp && timeUntil > 3600 && !isBogusNextEp1) {
      const d = Math.floor(timeUntil / 86400);
      const h = Math.floor((timeUntil % 86400) / 3600);
      const m = Math.floor((timeUntil % 3600) / 60);
      const timeStr = d > 0 ? `${d} day${d > 1 ? 's' : ''} ${h} hr${h > 1 ? 's' : ''}` : (h > 0 ? `${h} hr${h > 1 ? 's' : ''}` : `${m} mins`);
      setStreamErr(`Episode ${epParam} has not aired yet. Airing in ${timeStr}!`);
      setLoadStream(false);
      isScrapingRef.current = false;
      return;
    }

    // If full metadata just arrived (idMal/synonyms/status) for this anime and we currently have 0 servers, allow re-fetch
    const hadNoIdMal = !lastMetaRef.current.hasIdMal && !!anime?.idMal;
    const hadNoSyns = lastMetaRef.current.synLen === 0 && (anime?.synonyms?.length || 0) > 0;
    const hadNoStatus = !lastMetaRef.current.hasStatus && !!anime?.status;
    if (serversRef.current.length === 0 && (hadNoIdMal || hadNoSyns || hadNoStatus)) {
      lastFetchedRef.current = null;
    }
    lastMetaRef.current = { id: anime?.id, hasIdMal: !!anime?.idMal, synLen: anime?.synonyms?.length || 0, hasStatus: !!anime?.status };

    // Dedup guard: only skip if we already fetched THIS episode AND have a URL.
    // If URL is empty (e.g. autoplay cleared it), fall through to re-select.
    if (lastFetchedRef.current === fetchKey && serversRef.current.length > 0 && activeUrlRef.current) return;

    // ⚡ Active In-Flight Scrape Guard: If scrapers are ALREADY actively running for this episode,
    // do NOT re-enter or start a duplicate scraper race!
    if (lastFetchedRef.current === fetchKey && isScrapingRef.current) {
      console.log(`[useAnimeStream] Scraper is already actively running for ${fetchKey} — skipping redundant fetch`);
      return;
    }

    // Fast-path: servers already in memory (e.g. prefetched) but URL is empty.
    // Skip the network call and jump straight to server selection.
    if (lastFetchedRef.current === fetchKey && serversRef.current.length > 0 && !activeUrlRef.current) {
      const track = audioTrackRef.current || 'sub';
      let trackServers = getTrackServers(serversRef.current, track);
      if (!trackServers.length && track === 'dub' && !isScrapingRef.current) {
        const subList = getTrackServers(serversRef.current, 'sub');
        if (subList.length > 0) {
          audioTrackRef.current = 'sub';
          setAudioTrack('sub');
          trackServers = subList;
        }
      }
      const matchPrefSetting = (pool, rawPref) => {
        const p = (rawPref || '').toLowerCase().replace(/\s+/g, '');
        if (p === 's1' || p === 'server1' || p === 'anihd') return pool.find(s => s.rank === 1 || s.family === 'anihd');
        if (p === 's2' || p === 'server2' || p === 'waves' || p === 'megavid') return pool.find(s => s.rank === 2 || s.family === 'waves');
        if (p === 's3' || p === 'server3' || p === 'anihoshi') return pool.find(s => s.rank === 3 || s.family === 'anihoshi');
        return null;
      };
      const prefSetting = (settings?.preferredServer || '').toLowerCase();
      const prefName = preferredServerRef.current;
      const prefMatch = prefName ? trackServers.find(s => s.name === prefName) : matchPrefSetting(trackServers, prefSetting);
      const chosen = prefMatch || (trackServers.length > 0 ? trackServers[0] : null);
      if (chosen) {
        setLoadStream(true);
        await selectServer(chosen, serversRef.current, false);
        setLoadStream(false);
        return;
      }
    }

    if (lastFetchedRef.current !== fetchKey) {
      if (nextEpisodePrefetchTimerRef.current) {
        clearTimeout(nextEpisodePrefetchTimerRef.current);
        nextEpisodePrefetchTimerRef.current = null;
      }
      if (server1WaitTimerRef.current) {
        clearTimeout(server1WaitTimerRef.current);
        server1WaitTimerRef.current = null;
      }
      clearAllErrorTimers();
      epParamRef.current = epParam;
      const token = ++serverSwitchTokenRef.current;
      setServerSwitchToken(token);
      userSelectedServerRef.current = false;
      // ⚡ CRITICAL: Completely reset active URL and server on episode switch!
      // If activeUrlRef is not cleared, candidate races and eager selection for this new episode
      // will be skipped, causing the previous episode's stream to keep playing indefinitely!
      activeUrlRef.current = '';
      hasEverPlayedRef.current = false;
      setActiveUrl('');
      setStandbyStream(null);
      activeServerRef.current = null;
      setActiveServer(null);
      setActiveName('');
      const targetTrack = resolvePreferredAudioTrack({
        anime,
        epParam,
        normalizedInitialTrack: null,
        settings: settingsRef.current,
      });
      setActiveType(targetTrack);
      activeTypeRef.current = targetTrack;
      audioTrackRef.current = targetTrack;
      setAudioTrack(targetTrack);
      if (!hasExplicitSessionTrack()) {
        setSessionPreferredTrack(targetTrack, false);
      }

      // Cleanly reset servers on episode switch — never leak previous episode's servers into this episode!
      serversRef.current = [];
      setServers([]);
      setAllSubtitleTracks([]);
      inFlightSubSubsRef.current = null;
      currentPriorityRef.current = 999;
    }
    lastFetchedRef.current = fetchKey;
    setStreamErr(null);
    setStreamErrCode(null);
    setLoadStream(true);
    fetchStartTimeRef.current = Date.now();
    isScrapingRef.current = true;
    setIsScraping(true);

    let awaitingBackgroundCompletion = false;
    let awaitingRetryTimer = false;

    const finalizeDubAfterComplete = (list) => {
      if (lastFetchedRef.current !== fetchKey || !Array.isArray(list) || list.length === 0) return;
      const finalHasSub = list.some(s => !s.isPlaceholder && (s.type || 'sub') === 'sub' && (s.embedUrl || s.videoUrl));
      const finalHasDub = list.some(s => !s.isPlaceholder && s.type === 'dub' && (s.embedUrl || s.videoUrl));
      setEpisodeDubAvailability(anime?.id, epParam, finalHasDub);
      const wantsDub = hasExplicitSessionTrack()
        ? getSessionPreferredTrack() === 'dub'
        : Boolean(settingsRef.current?.autoSelectDub);
      const pickPreferred = (pool) => {
        if (!Array.isArray(pool) || pool.length === 0) return null;
        const pKey = (settingsRef.current?.preferredServer || '').toLowerCase().replace(/\s+/g, '');
        const prefName = preferredServerRef.current;
        const matched = prefName ? pool.find(s => s.name === prefName) : (
          (pKey === 's1' || pKey === 'server1' || pKey === 'anihd') ? pool.find(s => s.rank === 1 || s.family === 'anihd') :
            (pKey === 's2' || pKey === 'server2' || pKey === 'waves' || pKey === 'megavid') ? pool.find(s => s.rank === 2 || s.family === 'waves') :
              (pKey === 's3' || pKey === 'server3' || pKey === 'anihoshi') ? pool.find(s => s.rank === 3 || s.family === 'anihoshi') : null
        );
        return matched || pool[0];
      };

      if (finalHasDub && wantsDub && !userSelectedServerRef.current) {
        if (audioTrackRef.current !== 'dub') {
          console.log(`[useAnimeStream] DUB servers arrived for ep ${epParam}! Switching to preferred DUB track.`);
          audioTrackRef.current = 'dub';
          setAudioTrack('dub');
        }
        const playingTrack = (activeServerRef.current?.type || activeTypeRef.current || 'sub').toLowerCase();
        if ((playingTrack !== 'dub' || !activeUrlRef.current) && !inFlightServerRef.current) {
          const dubPool = getTrackServers(list, 'dub');
          const chosenDub = pickPreferred(dubPool);
          if (chosenDub) {
            console.log(`[useAnimeStream] Auto-switching playback to DUB server "${chosenDub.name}" for ep ${epParam}.`);
            selectServer(chosenDub, list, false).catch(() => { });
          }
        }
      } else if (!finalHasDub && (audioTrackRef.current === 'dub' || wantsDub) && !userSelectedServerRef.current) {
        console.log(`[useAnimeStream] Scrapers finished for ep ${epParam}: No DUB servers found. Auto-switching to SUB.`);
        audioTrackRef.current = 'sub';
        setAudioTrack('sub');
        showToast?.(`English Dub is unavailable for Episode ${epParam} — auto-switched to Sub`);
        const playingTrack = (activeServerRef.current?.type || activeTypeRef.current || 'sub').toLowerCase();
        if ((playingTrack !== 'sub' || !activeUrlRef.current) && !inFlightServerRef.current) {
          const subPool = getTrackServers(list, 'sub');
          const chosenSub = pickPreferred(subPool);
          if (chosenSub) {
            selectServer(chosenSub, list, false).catch(() => { });
          }
        }
      } else if (!finalHasSub && finalHasDub && (audioTrackRef.current || 'sub') === 'sub' && !userSelectedServerRef.current && !activeUrlRef.current) {
        console.log(`[useAnimeStream] Scrapers finished for ep ${epParam}: No SUB servers found, DUB available. Auto-switching to DUB.`);
        audioTrackRef.current = 'dub';
        setAudioTrack('dub');
        showToast?.(`Subtitled stream unavailable for Episode ${epParam} — auto-switched to Dub`);
        if (!inFlightServerRef.current) {
          const dubPool = getTrackServers(list, 'dub');
          const chosenDub = pickPreferred(dubPool);
          if (chosenDub) {
            selectServer(chosenDub, list, false).catch(() => { });
          }
        }
      }
    };

    try {
      const cached = getCachedServers(anime, epParam);
      let srvList = cached?.servers || [];

      if (srvList.length) {
        // ── Cache hit: instant path ──
        const sorted = sortServers(srvList);
        const cachedSubs = getEpisodeSubtitles(anime?.id, epParam);
        const enriched = enrichDubSubtitles(sorted, cachedSubs);
        setServers(enriched);
        serversRef.current = enriched;
        const tracks = buildAllSubtitleTracks(enriched);
        setAllSubtitleTracks(tracks);

        const hasEpDub = enriched.some(s => !s.isPlaceholder && s.type === 'dub' && (s.embedUrl || s.videoUrl));
        if (hasEpDub) {
          setEpisodeDubAvailability(anime?.id, epParam, true);
        }
        // Never prematurely downgrade from DUB to SUB on cache check if anime generally has DUB or if live scrapers will run
        const animeKnownDub = Boolean(hasEpDub || checkAnimeDubFromCache(anime, epParam));
        const dubExplicitlyUnavailable =
          !hasEpDub && !cached?.isPartial && !animeKnownDub && getEpisodeDubAvailability(anime?.id, epParam) === false;
        if (!hasEpDub && audioTrackRef.current === 'dub' && dubExplicitlyUnavailable) {
          console.log(`[useAnimeStream] Cached servers for ep ${epParam} have no DUB. Auto-switching to SUB.`);
          audioTrackRef.current = 'sub';
          setAudioTrack('sub');
          showToast?.(`English Dub is unavailable for Episode ${epParam} — auto-switched to Sub`);
        }

        // If cached servers lack subtitles (e.g. Continue Watching), fetch in background immediately
        if (!tracks || tracks.length === 0) {
          const targetSrv = enriched.find(s => (s.type || 'sub') === 'sub' && (s.embedUrl || s.videoUrl)) || enriched.find(s => s.embedUrl || s.videoUrl);
          fetchSubtitlesForEpisode(anime, epParam, targetSrv).then(subs => {
            if (subs && subs.length > 0) {
              saveEpisodeSubtitles(anime?.id, epParam, subs);
              setActiveServer(prev => prev ? { ...prev, subtitles: subs } : prev);
              setAllSubtitleTracks(subs);
              const reEnriched = enrichDubSubtitles(serversRef.current, subs);
              setServers(reEnriched);
              serversRef.current = reEnriched;
              saveCachedServers(anime, epParam, reEnriched, reEnriched.length < 3 || !reEnriched.some(s => s.type === 'dub'));
              if (activeServerRef.current) {
                updateCachedEpisodeServer(anime, epParam, { ...activeServerRef.current, subtitles: subs });
              }
            }
          }).catch(() => { });
        }

        const track = audioTrackRef.current || 'sub';
        if (track === 'dub') {
          resolveSubSubtitlesForDub(anime, epParam);
        }

        let trackServers = getTrackServers(enriched, track);
        const needImmediateDubScrape = track === 'dub' && trackServers.length === 0 && !dubExplicitlyUnavailable;
        const needImmediateSubScrape = track === 'sub' && trackServers.length === 0 && Boolean(cached?.isPartial);
        if (!trackServers.length && track === 'dub' && !needImmediateDubScrape) {
          const subList = getTrackServers(enriched, 'sub');
          if (subList.length > 0) {
            audioTrackRef.current = 'sub';
            setAudioTrack('sub');
            trackServers = subList;
          }
        } else if (!trackServers.length && track === 'sub' && !cached?.isPartial) {
          const dubList = getTrackServers(enriched, 'dub');
          if (dubList.length > 0) {
            console.log(`[useAnimeStream] Cached servers for ep ${epParam} have no SUB, DUB available. Auto-switching to DUB.`);
            audioTrackRef.current = 'dub';
            setAudioTrack('dub');
            trackServers = dubList;
            showToast?.(`Subtitled stream unavailable for Episode ${epParam} — auto-switched to Dub`);
          }
        }
        const needImmediateTrackScrape = needImmediateDubScrape || needImmediateSubScrape;
        const pKey = (settings?.preferredServer || '').toLowerCase().replace(/\s+/g, '');
        const prefName = preferredServerRef.current;
        const prefMatch = prefName ? trackServers.find(s => s.name === prefName) : (
          (pKey === 's1' || pKey === 'server1' || pKey === 'anihd') ? trackServers.find(s => s.rank === 1 || s.family === 'anihd') :
            (pKey === 's2' || pKey === 'server2' || pKey === 'waves' || pKey === 'megavid') ? trackServers.find(s => s.rank === 2 || s.family === 'waves') :
              (pKey === 's3' || pKey === 'server3' || pKey === 'anihoshi') ? trackServers.find(s => s.rank === 3 || s.family === 'anihoshi') : null
        );
        const chosen = prefMatch || (trackServers.length > 0 ? trackServers[0] : null);
        if (chosen) {
          await selectServer(chosen, enriched, false);
        }
        // If chosen is null while needImmediateDubScrape is true, do NOT play SUB first —
        // immediately run live scrapers below so DUB starts directly as soon as DUB servers arrive.

        const hasS1 = enriched.some(s => (s.family === 'anihd' || s.name === 'S1') && (s.type || 'sub') === (audioTrackRef.current || 'sub'));
        const hasS2 = enriched.some(s => (s.family === 'waves' || s.name === 'S2') && (s.type || 'sub') === (audioTrackRef.current || 'sub'));
        if (needImmediateTrackScrape || cached?.isPartial || !hasS1 || !hasS2) {
          awaitingBackgroundCompletion = true;
          const runBackgroundRefresh = () => {
            if (lastFetchedRef.current !== fetchKey) {
              return;
            }
            getAniNekoServers(anime, epParam, (partialServers, isBgComplete = false) => {
              if (isBgComplete && lastFetchedRef.current === fetchKey) {
                isScrapingRef.current = false;
                setIsScraping(false);
              }
              if (!partialServers?.length || lastFetchedRef.current !== fetchKey) {
                if (isBgComplete && lastFetchedRef.current === fetchKey) {
                  finalizeDubAfterComplete(serversRef.current);
                }
                return;
              }
              const safeServers = partialServers.filter(ps => {
                if (ps.videoUrl && isCrossEpisodeDuplicate(anime, epParam, ps.videoUrl)) return false;
                if (ps.embedUrl && isCrossEpisodeDuplicate(anime, epParam, ps.embedUrl)) return false;
                return true;
              });
              if (!safeServers.length) return;
              const existing = serversRef.current || [];
              const merged = [...existing];
              safeServers.forEach(ps => {
                const psFamily = ps.family || getServerFamily(ps);
                const psName = (ps.name || '').trim().toLowerCase();
                const psType = (ps.type || 'sub').trim().toLowerCase();
                const idx = merged.findIndex(x => {
                  const xType = (x.type || 'sub').trim().toLowerCase();
                  if (xType !== psType) return false;
                  const xFamily = x.family || getServerFamily(x);
                  if (psFamily && xFamily && psFamily !== xFamily) return false;
                  return (x.name || '').trim().toLowerCase() === psName;
                });
                if (idx === -1) {
                  merged.push({ ...ps, name: ps.name, type: ps.type || 'sub', family: psFamily });
                } else if (ps.isHLS && isDirectStreamUrl(ps.videoUrl) && !merged[idx].isHLS) {
                  merged[idx] = { ...merged[idx], ...ps, isPlaceholder: false, family: psFamily };
                }
              });
              const sorted = sortServers(merged);
              const cachedSubs = getEpisodeSubtitles(anime?.id, epParam);
              const reEnriched = enrichDubSubtitles(sorted, cachedSubs);
              setServers(reEnriched);
              serversRef.current = reEnriched;
              setAllSubtitleTracks(buildAllSubtitleTracks(reEnriched));
              saveCachedServers(anime, epParam, reEnriched, !isBgComplete && reEnriched.length < 3);

              // Eagerly start DUB playback as soon as DUB servers arrive during cache refresh
              const liveTrack = audioTrackRef.current || 'sub';
              const playingTrackNow = (activeServerRef.current?.type || activeTypeRef.current || '').toLowerCase();
              if (
                liveTrack === 'dub' &&
                !userSelectedServerRef.current &&
                !inFlightServerRef.current &&
                (!activeUrlRef.current || (playingTrackNow && playingTrackNow !== 'dub'))
              ) {
                const dubPool = getTrackServers(reEnriched, 'dub');
                if (dubPool.length > 0) {
                  const dubPref = preferredServerRef.current
                    ? dubPool.find(s => s.name === preferredServerRef.current)
                    : ((pKey === 's1' || pKey === 'server1' || pKey === 'anihd')
                      ? dubPool.find(s => s.rank === 1 || s.family === 'anihd')
                      : (pKey === 's2' || pKey === 'server2' || pKey === 'waves' || pKey === 'megavid')
                        ? dubPool.find(s => s.rank === 2 || s.family === 'waves')
                        : (pKey === 's3' || pKey === 'server3' || pKey === 'anihoshi')
                          ? dubPool.find(s => s.rank === 3 || s.family === 'anihoshi')
                          : null);
                  const chosenDub = dubPref || dubPool[0];
                  if (chosenDub) {
                    setLoadStream(false);
                    selectServer(chosenDub, reEnriched, false).catch(() => { });
                  }
                }
              }

              if (isBgComplete) {
                finalizeDubAfterComplete(reEnriched);
              }
            }, false, true).then(() => {
              if (lastFetchedRef.current === fetchKey) {
                isScrapingRef.current = false;
                setIsScraping(false);
                finalizeDubAfterComplete(serversRef.current);
              }
            }).catch(() => {
              if (lastFetchedRef.current === fetchKey) {
                isScrapingRef.current = false;
                setIsScraping(false);
              }
            });
          };
          if (needImmediateTrackScrape) {
            runBackgroundRefresh();
          } else {
            // Defer background enrichment until ExoPlayer forward buffer is healthy (>= 12s) so it never steals startup bandwidth
            waitForHealthyBuffer(6500, 400).then(() => {
              if (mountedRef.current && lastFetchedRef.current === fetchKey) {
                runBackgroundRefresh();
              }
            });
          }
        }
      } else {
        // ── Cold path: eager server selection ──
        // Pass onServersFound callback so the FIRST scraper to return
        // triggers immediate server selection + embed extraction,
        // while remaining scrapers continue in the background.
        let eagerSelectionDone = false;

        const onServersFound = (partialServers, isComplete = false) => {
          setStreamErr(null);
    setStreamErrCode(null);
          if (isComplete && lastFetchedRef.current === fetchKey) {
            if (scrapeTimeoutTimerRef.current) {
              clearTimeout(scrapeTimeoutTimerRef.current);
              scrapeTimeoutTimerRef.current = null;
            }
            isScrapingRef.current = false;
            setIsScraping(false);
          }
          if (!partialServers?.length) {
            if (isComplete && lastFetchedRef.current === fetchKey) {
              finalizeDubAfterComplete(serversRef.current);
            }
            return;
          }
          // ⚡ Sequence guard: Discard stale servers if user has already switched episodes
          if (lastFetchedRef.current !== fetchKey) return;
          const safeServers = partialServers.filter(ps => {
            if (ps.videoUrl && isCrossEpisodeDuplicate(anime, epParam, ps.videoUrl)) {
              console.warn(`[onServersFound] Dropping server "${ps.name}" for ep ${epParam}: URL matches another episode!`);
              return false;
            }
            if (ps.embedUrl && isCrossEpisodeDuplicate(anime, epParam, ps.embedUrl)) {
              console.warn(`[onServersFound] Dropping server "${ps.name}" for ep ${epParam}: embed matches another episode!`);
              return false;
            }
            return true;
          });
          if (!safeServers.length) return;
          // Merge incoming partial servers with any already discovered servers FOR THIS EPISODE
          const existing = serversRef.current || [];
          const merged = [...existing];
          safeServers.forEach(ps => {
            const psName = (ps.name || '').trim().toLowerCase();
            const psOrigName = (ps.originalName || ps.name || '').trim().toLowerCase();
            const psType = (ps.type || 'sub').trim().toLowerCase();
            const psFamily = ps.family || getServerFamily(ps);
            const idx = merged.findIndex(x => {
              const xType = (x.type || 'sub').trim().toLowerCase();
              if (xType !== psType) return false;
              const xFamily = x.family || getServerFamily(x);
              // CRITICAL: Servers from different families must NEVER merge or overwrite each other!
              if (psFamily && xFamily && psFamily !== xFamily) return false;
              if (x.id && ps.id && x.id === ps.id) return true;
              const xOrigName = (x.originalName || x.name || '').trim().toLowerCase();
              if (xOrigName && psOrigName && xOrigName === psOrigName) return true;
              return psFamily && xFamily && psFamily === xFamily;
            });
            if (idx === -1) {
              merged.push({ ...ps, name: ps.name, type: ps.type || 'sub', family: psFamily });
            } else if (!ps.isPlaceholder) {
              // Replace placeholder with real discovered server
              merged[idx] = { ...merged[idx], ...ps, isPlaceholder: false, family: psFamily };
            } else if (ps.isHLS && isDirectStreamUrl(ps.videoUrl) && !merged[idx].isHLS) {
              merged[idx] = { ...merged[idx], ...ps, isPlaceholder: false, family: psFamily };
            }
          });
          const sorted = sortServers(merged, isScrapingRef.current);
          const cachedSubs = getEpisodeSubtitles(anime?.id, epParam);
          const enriched = enrichDubSubtitles(sorted, cachedSubs);
          setServers(enriched);
          serversRef.current = enriched;
          setAllSubtitleTracks(buildAllSubtitleTracks(enriched));
          setActiveServer(prev => {
            if (!prev) return prev;
            const prevFam = prev.family || getServerFamily(prev);
            const matching = enriched.find(s =>
              (s.id && prev.id && s.id === prev.id) ||
              (s.name === prev.name && s.type === prev.type) ||
              (s.originalName && prev.originalName && s.originalName === prev.originalName) ||
              ((s.family || getServerFamily(s)) === prevFam && (s.type || 'sub') === (prev.type || 'sub'))
            );
            if (matching && matching.subtitles && matching.subtitles.length > 0 && (!prev.subtitles || prev.subtitles.length === 0)) {
              return { ...prev, subtitles: matching.subtitles };
            }
            if (!prev.subtitles || prev.subtitles.length === 0) {
              const anyWithSubs = enriched.find(s => s.subtitles && s.subtitles.length > 0);
              if (anyWithSubs) {
                return { ...prev, subtitles: anyWithSubs.subtitles };
              }
            }
            return prev;
          });
          saveCachedServers(anime, epParam, enriched, !isComplete);
          setLoadStream(false);
          if (isComplete) {
            finalizeDubAfterComplete(enriched);
          }

          if (audioTrackRef.current === 'dub' && !inFlightSubSubsRef.current) {
            resolveSubSubtitlesForDub(anime, epParam);
          }

          // If user has manually picked a server, NEVER override their choice!
          if (userSelectedServerRef.current) return;

          // Strictly respect the active audio track — NEVER auto-switch between sub and dub unless DUB is confirmed unavailable!
          const track = audioTrackRef.current || 'sub';
          let trackServers = getTrackServers(enriched, track);
          if (!trackServers.length && isAdult) {
            // Most adult anime only have SUB; switch active track pill cleanly to match real server type
            const fallbackTrack = (enriched[0]?.type || 'sub').toLowerCase() === 'dub' ? 'dub' : 'sub';
            audioTrackRef.current = fallbackTrack;
            setAudioTrack(fallbackTrack);
            trackServers = enriched;
          }
          if (!trackServers.length) {
            const altTrack = track === 'sub' ? 'dub' : 'sub';
            const altServers = getTrackServers(enriched, altTrack).filter(s => !s.isPlaceholder && (s.embedUrl || s.videoUrl));
            const hintsNow = getEpisodeSubDubHints(anime?.id, epParam);
            const elapsedMs = Date.now() - fetchStartTimeRef.current;
            const immediateDubFallback =
              track === 'sub' &&
              altServers.length > 0 &&
              (!isScrapingRef.current || hintsNow.dubOnly || elapsedMs >= 1800);
            const immediateSubFallback =
              track === 'dub' &&
              altServers.length > 0 &&
              (!isScrapingRef.current || (hintsNow.subOnly && anime?.status === 'FINISHED'));
            if ((immediateDubFallback || immediateSubFallback) && !activeUrlRef.current && !inFlightServerRef.current) {
              console.log(`[useAnimeStream] ${track.toUpperCase()} unavailable on ep ${epParam} — immediately switching to ${altTrack.toUpperCase()}.`);
              audioTrackRef.current = altTrack;
              setAudioTrack(altTrack);
              trackServers = altServers;
              showToast?.(
                altTrack === 'dub'
                  ? `Subtitled stream unavailable for Episode ${epParam} — playing Dub`
                  : `English Dub unavailable for Episode ${epParam} — playing Sub`
              );
            } else {
              return;
            }
          }
          const topServer = trackServers[0];
          const topName = (topServer.name || '').toLowerCase();
          const isTopPriorityServer = topServer.family === 'anihd' || topName === 's1' || topName.includes('anihd') || topName.includes('megaplay');

          // ── Deterministic S1 Priority & Fallback Engine (Option B) ──
          // S1 (anihd HLS: nekotube.cc primary, bb.veloxcdn.team backup) is default #1.
          // S2 (waves HLS: hls1.drama1.cfd primary, hls.dramahot.top / megavid backup) is #2.
          // S3 (anihoshi MP4: cdn.anihoshi.tv) is #3 when available.
          const s1 = trackServers.find(s => (s.rank === 1 || s.family === 'anihd') && !isFamilyStreamContaminated(s.family || getServerFamily(s), s.videoUrl, s.referer));
          const s2 = trackServers.find(s => (s.rank === 2 || s.family === 'waves') && s !== s1) || trackServers.find(s => s !== s1);

          // If an active stream is already playing or user manually picked a server, do not override
          if (activeUrlRef.current || userSelectedServerRef.current) return;

          // Helper to select and play a resolved server
          const playResolvedCandidate = (candidate, resolved, expectedToken = null) => {
            if (lastFetchedRef.current !== fetchKey) return;
            if (userSelectedServerRef.current || activeUrlRef.current) return;
            if (expectedToken != null && serverSwitchTokenRef.current !== expectedToken) return;
            const candTrack = (candidate.type || 'sub').toLowerCase();
            const wantedTrack = (audioTrackRef.current || 'sub').toLowerCase();
            if (!isAdult && candTrack !== wantedTrack) {
              console.log(`[playResolvedCandidate] Skipping "${candidate.name}" (${candTrack}) — active track is ${wantedTrack}`);
              return;
            }
            if (server1WaitTimerRef.current) {
              clearTimeout(server1WaitTimerRef.current);
              server1WaitTimerRef.current = null;
            }

            const candFam = candidate.family || getServerFamily(candidate);
            if (resolved?.videoUrl && isFamilyStreamContaminated(candFam, resolved.videoUrl, resolved?.referer || candidate?.referer)) {
              console.warn(`[playResolvedCandidate] Aborted: stream URL is contaminated for family ${candFam}!`);
              inFlightServerRef.current = null;
              return;
            }

            const finalSubs = (resolved.subtitles?.length) ? resolved.subtitles : (candidate.subtitles || []);
            const candNameLower = (candidate.name || '').toLowerCase();
            const candUrlLower = (resolved.videoUrl || candidate.videoUrl || '').toLowerCase();
            let effRef = resolved.referer || candidate.referer;
            if (candUrlLower.includes('vidtube') || candUrlLower.includes('crystaldrift') || candUrlLower.includes('mistyhorizon')) {
              effRef = 'https://vidtube.site/';
            } else if (!effRef) {
              if (candUrlLower.includes('dramahot') || candUrlLower.includes('drama1.cfd') || candUrlLower.includes('zokoanime')) {
                effRef = 'https://zokoanime.video/';
              } else if (
                candNameLower.includes('anihd') || candNameLower.includes('megaplay') || candNameLower.includes('mega') ||
                candUrlLower.includes('nexabloom') || candUrlLower.includes('nekotube') || candUrlLower.includes('imgnex') ||
                candUrlLower.includes('veloxcdn') || candUrlLower.includes('shiora') || candUrlLower.includes('midnightvale') ||
                candUrlLower.includes('wanderingworlds')
              ) {
                effRef = 'https://megaplay.buzz/';
              } else if (candNameLower.includes('waves') || candUrlLower.includes('echovideo') || candUrlLower.includes('roburnt') || candUrlLower.includes('dpopdrop')) {
                effRef = 'https://play.echovideo.ru/';
              }
            }
            const isHlsStream = Boolean(resolved.isHLS !== undefined ? resolved.isHLS : (resolved.videoUrl?.includes('.m3u8')));
            const updatedSrv = { ...candidate, ...resolved, name: candidate.name, type: candidate.type, referer: effRef, isHLS: isHlsStream, subtitles: finalSubs, family: candFam, isPlaceholder: false };

            const token = ++serverSwitchTokenRef.current;
            setServerSwitchToken(token);
            setActiveServer(updatedSrv);
            setActiveName(candidate.name);
            const finalCandType = candidate.type || 'sub';
            setActiveType(finalCandType);
            activeTypeRef.current = finalCandType;
            currentPriorityRef.current = getServerSortPriority(candidate.name, candidate.type, candidate.isHLS, candidate.family);
            setActiveUrl(resolved.videoUrl);
            activeUrlRef.current = resolved.videoUrl;
            updatePlaybackBufferState({ hasActiveUrl: true, isBuffering: true, bufferedAheadSec: 0 });
            setIsActiveHLS(isHlsStream);
            setExtracting(false);
            setLoadStream(false);
            inFlightServerRef.current = null;
            if (isHlsStream) {
              prefetchM3U8AndFirstSegment(resolved.videoUrl, effRef);
            }
            reportPlaybackSuccess(updatedSrv, resolved.videoUrl);

            // Lightweight Edge KV play confirmation
            scheduleReportSuccess(updatedSrv);

            // Merge resolved server into live list
            const baseList = serversRef.current.length > 0 ? serversRef.current : enriched;
            const matchIndex = baseList.findIndex(s =>
              (s.name === candidate.name && s.type === candidate.type) ||
              (s.id && candidate.id && s.id === candidate.id) ||
              (s.originalName && candidate.originalName && s.originalName === candidate.originalName) ||
              ((s.family || getServerFamily(s)) === candFam && (s.type || 'sub') === (candidate.type || 'sub'))
            );
            let updatedList;
            if (matchIndex >= 0) {
              updatedList = baseList.map((s, idx) => idx === matchIndex ? updatedSrv : s);
            } else {
              updatedList = [updatedSrv, ...baseList];
            }
            const cachedSubsNow = getEpisodeSubtitles(anime?.id, epParam);
            const freshEnriched = enrichDubSubtitles(updatedList, cachedSubsNow);
            serversRef.current = freshEnriched;
            const freshTracks = buildAllSubtitleTracks(freshEnriched);
            setServers(freshEnriched);
            setAllSubtitleTracks(freshTracks);
            if (!freshTracks || freshTracks.length === 0) {
              ensureEpisodeSubtitles(updatedSrv, freshTracks);
            }
            if (!freshTracks || freshTracks.length === 0 || audioTrackRef.current === 'dub') {
              resolveSubSubtitlesForDub(anime, epParam);
            }
          };

          // Defer Server 2 fallback pre-warm until initial playback buffer is healthy so cellular startup stays uncontested
          if (s2 && !isDirectStreamUrl(s2.videoUrl)) {
            waitForHealthyBuffer(7500, 500).then(() => {
              if (lastFetchedRef.current === fetchKey && !userSelectedServerRef.current && mountedRef.current) {
                resolveSingleServer(s2, anime, epParam)
                  .then((resolvedS2) => {
                    if (
                      resolvedS2?.videoUrl &&
                      isDirectStreamUrl(resolvedS2.videoUrl) &&
                      activeUrlRef.current &&
                      getCdnHost(resolvedS2.videoUrl) !== getCdnHost(activeUrlRef.current)
                    ) {
                      setStandbyStream({
                        primaryUrl: activeUrlRef.current,
                        url: resolvedS2.videoUrl,
                        referer: resolvedS2.referer || '',
                      });
                    }
                  })
                  .catch(() => { });
              }
            });
          } else if (s2?.videoUrl && isDirectStreamUrl(s2.videoUrl) && activeUrlRef.current && getCdnHost(s2.videoUrl) !== getCdnHost(activeUrlRef.current)) {
            setStandbyStream({
              primaryUrl: activeUrlRef.current,
              url: s2.videoUrl,
              referer: s2.referer || '',
            });
          }

          // Case 1: Server 1 is available!
          if (s1) {
            // Cancel any pending wait timer for Server 1 arrival
            if (server1WaitTimerRef.current) {
              clearTimeout(server1WaitTimerRef.current);
              server1WaitTimerRef.current = null;
            }

            // Direct stream ready on Server 1 (e.g. from cache or instant hit)
            if (isDirectStreamUrl(s1.videoUrl)) {
              selectServer(s1, enriched, false).catch(() => { });
              return;
            }

            // Server 1 needs embed resolution:
            if (!eagerSelectionDone) {
              eagerSelectionDone = true;
              const eagerToken = serverSwitchTokenRef.current;
              const eagerType = s1.type || track;
              setExtracting(true);
              setActiveServer({ ...s1, type: eagerType });
              setActiveName(s1.name || '');
              setActiveType(eagerType);
              activeTypeRef.current = eagerType;
              inFlightServerRef.current = s1.name;

              const S1_RESOLVE_TIMEOUT_MS = 4500;
              const withS1Timeout = Promise.race([
                resolveSingleServer(s1, anime, epParam),
                new Promise((_, reject) => setTimeout(() => reject(new Error('Server 1 resolve timeout')), S1_RESOLVE_TIMEOUT_MS))
              ]);

              withS1Timeout
                .then(resolved => {
                  if (!resolved?.videoUrl || !isDirectStreamUrl(resolved.videoUrl)) {
                    throw new Error('Server 1 returned invalid stream URL');
                  }
                  console.log(`[useAnimeStream] Server 1 (${s1.name}) resolved successfully! Starting playback.`);
                  playResolvedCandidate(s1, resolved, eagerToken);
                })
                .catch(err => {
                  if (lastFetchedRef.current !== fetchKey) return;
                  if (userSelectedServerRef.current || activeUrlRef.current) return;
                  if (serverSwitchTokenRef.current !== eagerToken) return;
                  console.warn(`[useAnimeStream] Server 1 (${s1.name}) failed or timed out:`, err?.message || err);
                  markStreamUrlDead(s1.videoUrl || s1.embedUrl);

                  // Server 1 backups must only cycle through same-family mirrors without failing over to Server 2 (AniHD).
                  if (s1.mirrors && s1.mirrors.length > 0) {
                    const [nextMirror, ...restMirrors] = s1.mirrors;
                    console.log(`[useAnimeStream] Server 1 primary failed, trying Server 1 backup mirror: ${nextMirror.originalName || nextMirror.name}...`);
                    const mirrorS1 = {
                      ...s1,
                      ...nextMirror,
                      name: s1.name,
                      displayName: s1.displayName,
                      family: s1.family || 'anihd',
                      mirrors: restMirrors
                    };
                    const withMirrorTimeout = Promise.race([
                      resolveSingleServer(mirrorS1, anime, epParam),
                      new Promise((_, reject) => setTimeout(() => reject(new Error('Server 1 mirror resolve timeout')), 4000))
                    ]);
                    withMirrorTimeout
                      .then(resolvedMirror => {
                        if (resolvedMirror?.videoUrl && isDirectStreamUrl(resolvedMirror.videoUrl)) {
                          playResolvedCandidate(mirrorS1, resolvedMirror, eagerToken);
                        } else {
                          markStreamUrlDead(mirrorS1.videoUrl || mirrorS1.embedUrl);
                          if (serverSwitchTokenRef.current === eagerToken) {
                            selectServer(mirrorS1, enriched, false).catch(() => { });
                          }
                        }
                      })
                      .catch(mirrorErr => {
                        if (lastFetchedRef.current !== fetchKey || serverSwitchTokenRef.current !== eagerToken) return;
                        console.warn('[useAnimeStream] Server 1 backup mirror failed:', mirrorErr?.message);
                        markStreamUrlDead(mirrorS1.videoUrl || mirrorS1.embedUrl);
                        inFlightServerRef.current = null;
                        const availableServers = filterWorkingServers(serversRef.current.length > 0 ? serversRef.current : enriched);
                        const activeWantTrack = audioTrackRef.current || 'sub';
                        const trackList = getTrackServers(availableServers, activeWantTrack);
                        const nextBest = trackList.find(s => s.name !== s1.name && (s.embedUrl || s.videoUrl))
                          || (isAdult ? availableServers.find(s => s.name !== s1.name && (s.embedUrl || s.videoUrl)) : null);
                        if (nextBest) {
                          selectServer(nextBest, availableServers, false).catch(() => { });
                        } else if (isScrapingRef.current) {
                          // ⚡ Reset eagerSelectionDone so the next onServersFound call can select a server
                          eagerSelectionDone = false;
                          console.log('[useAnimeStream] Awaiting other live scrapers...');
                        } else {
                          setExtracting(false);
                          setLoadStream(false);
                          if (!activeUrlRef.current) {
                            setStreamErr('Unable to connect to streaming servers. Tap retry or select another server.');
                          }
                        }
                      });
                  } else {
                    // No more Server 1 mirrors. Seamlessly auto-failover to next best server (Server 2 / AniWaves)
                    console.warn('[useAnimeStream] Server 1 has no more mirrors. Auto-failing over to next available server.');
                    inFlightServerRef.current = null;
                    const availableServers = serversRef.current.length > 0 ? serversRef.current : enriched;
                    const activeWantTrack = audioTrackRef.current || 'sub';
                    const trackList = getTrackServers(availableServers, activeWantTrack);
                    const nextBest = trackList.find(s => s.name !== s1.name && (s.embedUrl || s.videoUrl))
                      || (isAdult ? availableServers.find(s => s.name !== s1.name && (s.embedUrl || s.videoUrl)) : null);
                    if (nextBest) {
                      selectServer(nextBest, availableServers, false).catch(() => { });
                    } else if (isScrapingRef.current) {
                      // ⚡ Reset eagerSelectionDone so the next onServersFound call (from a later scraper)
                      // can attempt server selection with fresh servers — this is what makes retry work automatically.
                      eagerSelectionDone = false;
                      console.log('[useAnimeStream] Awaiting other live scrapers for next available server...');
                    } else {
                      setExtracting(false);
                      setLoadStream(false);
                      if (!activeUrlRef.current) {
                        setStreamErr('Unable to connect to streaming servers. Tap retry or select another server.');
                      }
                    }
                  }
                });
            }
            return;
          }

          // Case 2: S1 has NOT arrived yet, but S2/S3 have arrived while scrapers are still running.
          if (isScrapingRef.current) {
            const pKey2 = (settings?.preferredServer || '').toLowerCase().replace(/\s+/g, '');
            if (pKey2 === 's2' || pKey2 === 'server2' || pKey2 === 'waves' || pKey2 === 'megavid' || pKey2 === 's3' || pKey2 === 'server3' || pKey2 === 'anihoshi') {
              const targetFam = (pKey2 === 's3' || pKey2 === 'server3' || pKey2 === 'anihoshi') ? 'anihoshi' : 'waves';
              const prefTarget = trackServers.find(s => s.family === targetFam) || trackServers[0];
              if (prefTarget && !activeUrlRef.current) {
                console.log(`[useAnimeStream] Preferred server is ${prefTarget.name}. Playing immediately without waiting.`);
                selectServer(prefTarget, enriched, false).catch(() => { });
                return;
              }
            }
            if (!server1WaitTimerRef.current) {
              console.log('[useAnimeStream] S2/S3 arrived, waiting up to 450ms for S1 to finish loading...');
              setExtracting(true);
              server1WaitTimerRef.current = setTimeout(() => {
                server1WaitTimerRef.current = null;
                if (!mountedRef.current || lastFetchedRef.current !== fetchKey) return;
                if (userSelectedServerRef.current || activeUrlRef.current) return;
                if (!inFlightServerRef.current) {
                  const availableServers = filterWorkingServers(serversRef.current.length > 0 ? serversRef.current : enriched);
                  const trackList = getTrackServers(availableServers, audioTrackRef.current || 'sub');
                  const s2Target = trackList.find(s => (s.family === 'waves' || s.rank === 2) && !isStreamUrlDead(s.videoUrl)) || trackList[0];
                  if (s2Target && !isStreamUrlDead(s2Target.videoUrl)) {
                    console.log(`[useAnimeStream] S1 wait expired (450ms). Auto-playing fallback (${s2Target.name}).`);
                    selectServer(s2Target, availableServers, false).catch(() => { });
                    return;
                  }
                }

                setExtracting(false);
              }, 450);
            }
            return;
          }

          // Case 3: Scraping finished and Server 1 was not found on this anime.
          if (!activeUrlRef.current && !eagerSelectionDone && trackServers.length > 0) {
            eagerSelectionDone = true;
            selectServer(trackServers[0], enriched, false).catch(() => { });
          }
        };

        const res = await getAniNekoServers(anime, epParam, onServersFound, false);
        // Store the backup expander so we can trigger it if primary servers fail
        if (res?.expandBackups) {
          expandBackupsRef.current = res.expandBackups;
        }
        // ⚡ Sequence guard: Discard result if user navigated to a different episode while scraping
        if (lastFetchedRef.current !== fetchKey) return;
        srvList = res?.servers || [];

        if (!srvList.length && serversRef.current.length === 0) {
          awaitingRetryTimer = true;
          errorGraceTimerRef.current = setTimeout(() => {
            errorGraceTimerRef.current = null;
            if (!mountedRef.current || lastFetchedRef.current !== fetchKey || activeUrlRef.current || inFlightServerRef.current || serversRef.current.length > 0) return;
            // ⚡ Silent auto-retry: first failure tries again automatically (mirrors what Retry button does)
            if (silentRetryCountRef.current < 1) {
              silentRetryCountRef.current++;
              console.log(`[useAnimeStream] No servers found — auto-retrying silently (attempt ${silentRetryCountRef.current})...`);
              invalidateStreamCache(anime, epParam);
              lastFetchedRef.current = null;
              isScrapingRef.current = false;
              fetchStream();
              return;
            }
            isScrapingRef.current = false;
            setIsScraping(false);
            setStreamErrCode('NO_STREAM_RELEASED');
            setStreamErr('No streaming servers have uploaded this episode or movie yet. Check back soon!');
            if (anime?.id && Number(epParam) >= 1 && !isExplicitHentaiAnime(anime)) {
              clampVerifiedEpisodeCount(anime.id, Number(epParam) - 1, totalEpisodes);
              getVerifiedEpisodeCount(anime, { airedHint: totalEpisodes, forceFresh: true }).catch(() => { });
            }
            setExtracting(false);
            setLoadStream(false);
          }, 600);
          return;
        }

        // ⚡ Safety net: if parallel race also failed to produce a URL after all scrapers done,
        // auto-retry once silently before showing an error.
        errorGraceTimerRef.current = setTimeout(() => {
          errorGraceTimerRef.current = null;
          if (!mountedRef.current || lastFetchedRef.current !== fetchKey || activeUrlRef.current) return;
          inFlightServerRef.current = null; // Unblock any hung server after 10s!
          if (!userSelectedServerRef.current) {
            const curTrackNow = (audioTrackRef.current || 'sub').toLowerCase();
            const altTrackNow = curTrackNow === 'sub' ? 'dub' : 'sub';
            const altPool = getTrackServers(serversRef.current, altTrackNow);
            if (altPool.length > 0) {
              console.log(`[useAnimeStream] ${curTrackNow.toUpperCase()} unavailable/timed out on ep ${epParam} — auto-switching to ${altTrackNow.toUpperCase()}.`);
              audioTrackRef.current = altTrackNow;
              setAudioTrack(altTrackNow);
              showToast?.(
                altTrackNow === 'dub'
                  ? `Subtitled stream unavailable for Episode ${epParam} — auto-switched to Dub`
                  : `English Dub unavailable for Episode ${epParam} — auto-switched to Sub`
              );
              selectServer(altPool[0], serversRef.current, false).catch(() => { });
              return;
            }
            // ⚡ Silent auto-retry: if servers exist but none resolved, retry once automatically
            if (silentRetryCountRef.current < 1 && serversRef.current.length > 0) {
              silentRetryCountRef.current++;
              console.log(`[useAnimeStream] Servers found but stream failed to load — auto-retrying silently (attempt ${silentRetryCountRef.current})...`);
              invalidateStreamCache(anime, epParam);
              lastFetchedRef.current = null;
              isScrapingRef.current = false;
              fetchStream();
              return;
            }
            setExtracting(false);
            setLoadStream(false);
            if (serversRef.current.length > 0) {
              setStreamErr('Unable to connect to streaming servers. Please tap retry or pick a different server.');
              reportAppEvent({
                eventType: 'stream_error',
                severity: 'high',
                title: `Stream Timeout · ${anime?.title?.english || anime?.title?.romaji || `Anime #${anime?.id}`}`,
                body: `Ep ${epParam} (${audioTrackRef.current?.toUpperCase() || 'SUB'}) failed across ${serversRef.current.length} servers`,
                animeId: anime?.id ? String(anime.id) : null,
                animeTitle: anime?.title?.english || anime?.title?.romaji || '',
                episode: Number(epParam) || null,
              }).catch(() => {});
            } else {
              setStreamErrCode('NO_STREAM_RELEASED');
              setStreamErr('No streaming servers have uploaded this episode or movie yet. Check back soon!');
              if (anime?.id && Number(epParam) >= 1 && !isExplicitHentaiAnime(anime)) {
                clampVerifiedEpisodeCount(anime.id, Number(epParam) - 1, totalEpisodes);
                getVerifiedEpisodeCount(anime, { airedHint: totalEpisodes, forceFresh: true }).catch(() => { });
              }
            }
          }
        }, 10000); // 10s max wait

        // After ALL scrapers finish: combine srvList with any servers in serversRef.current
        const allKnown = [...srvList].filter(s => !s.isPlaceholder || (s.embedUrl || s.videoUrl));
        serversRef.current.forEach(ex => {
          if (ex.isPlaceholder && !ex.embedUrl && !ex.videoUrl) return; // DISCARD UNRESOLVED PLACEHOLDERS!
          const exName = (ex.name || '').trim().toLowerCase();
          const exType = (ex.type || 'sub').trim().toLowerCase();
          if (!allKnown.some(x =>
            (x.name || '').trim().toLowerCase() === exName &&
            (x.type || 'sub').trim().toLowerCase() === exType
          )) {
            allKnown.push(ex);
          }
        });
        const sortedFinal = sortServers(allKnown);
        const mergedFinal = sortedFinal.map(s => {
          const sName = (s.name || '').trim().toLowerCase();
          const sType = (s.type || 'sub').trim().toLowerCase();
          const existing = serversRef.current.find(x =>
            (x.name || '').trim().toLowerCase() === sName &&
            (x.type || 'sub').trim().toLowerCase() === sType
          );
          if (existing?.isHLS) {
            return { ...s, ...existing };
          }
          return s;
        }).filter(s => !s.isPlaceholder || (s.embedUrl || s.videoUrl));
        const cachedSubs = getEpisodeSubtitles(anime?.id, epParam);
        const finalEnriched = enrichDubSubtitles(mergedFinal, cachedSubs);
        setServers(finalEnriched);
        serversRef.current = finalEnriched;
        const finalTracks = buildAllSubtitleTracks(finalEnriched);
        setAllSubtitleTracks(finalTracks);
        saveCachedServers(anime, epParam, finalEnriched, Boolean(res?.isPartial || finalEnriched.length < 3));

        // Never finalize DUB availability or flip user away from DUB while background scrapers are still running (res?.isPartial)
        if (!res?.isPartial) {
          finalizeDubAfterComplete(finalEnriched);
        }

        if (!finalTracks || finalTracks.length === 0) {
          const targetSrv = finalEnriched.find(s => (s.type || 'sub') === 'sub' && (s.embedUrl || s.videoUrl)) || finalEnriched.find(s => s.embedUrl || s.videoUrl);
          ensureEpisodeSubtitles(targetSrv, finalTracks);
        }

        if (audioTrackRef.current === 'dub') {
          resolveSubSubtitlesForDub(anime, epParam);
        }

        if (!userSelectedServerRef.current && !activeUrlRef.current && !inFlightServerRef.current) {
          const track = audioTrackRef.current || 'sub';
          let trackServers = getTrackServers(finalEnriched, track);
          if (!trackServers.length) {
            const subList = getTrackServers(finalEnriched, 'sub');
            const dubList = getTrackServers(finalEnriched, 'dub');
            if (track === 'dub' && subList.length > 0 && !res?.isPartial) {
              console.log(`[useAnimeStream] No DUB servers found after all scrapers finished. Falling back to SUB.`);
              audioTrackRef.current = 'sub';
              setAudioTrack('sub');
              trackServers = subList;
              showToast?.(`English Dub is unavailable for Episode ${epParam} — auto-switched to Sub`);
            } else if (track === 'sub' && dubList.length > 0 && !res?.isPartial) {
              console.log(`[useAnimeStream] No SUB servers found after all scrapers finished. Falling back to DUB.`);
              audioTrackRef.current = 'dub';
              setAudioTrack('dub');
              trackServers = dubList;
              showToast?.(`Subtitled stream unavailable for Episode ${epParam} — auto-switched to Dub`);
            } else if (isAdult) {
              trackServers = finalEnriched;
            }
          }
          const pKeyFinal = (settings?.preferredServer || '').toLowerCase().replace(/\s+/g, '');
          const prefMatch = (pKeyFinal === 's1' || pKeyFinal === 'server1' || pKeyFinal === 'anihd')
            ? trackServers.find(s => s.rank === 1 || s.family === 'anihd')
            : (pKeyFinal === 's2' || pKeyFinal === 'server2' || pKeyFinal === 'waves' || pKeyFinal === 'megavid')
              ? trackServers.find(s => s.rank === 2 || s.family === 'waves')
              : (pKeyFinal === 's3' || pKeyFinal === 'server3' || pKeyFinal === 'anihoshi')
                ? trackServers.find(s => s.rank === 3 || s.family === 'anihoshi')
                : null;
          let chosen = prefMatch || (trackServers.length > 0 ? trackServers[0] : null);
          if (chosen && (chosen.name !== activeName || !activeUrlRef.current)) {
            await selectServer(chosen, finalEnriched, false);
          }
        }
        if (res?.isPartial) {
          awaitingBackgroundCompletion = true;
          if (!scrapeTimeoutTimerRef.current) {
            scrapeTimeoutTimerRef.current = setTimeout(() => {
              scrapeTimeoutTimerRef.current = null;
              if (mountedRef.current && lastFetchedRef.current === fetchKey) {
                isScrapingRef.current = false;
                setIsScraping(false);
                finalizeDubAfterComplete(serversRef.current);
              }
            }, 16000);
          }
        } else if (!inFlightServerRef.current) {
          isScrapingRef.current = false;
          setIsScraping(false);
        }
      }
    } catch (err) {
      console.error('[useAnimeStream] Error:', err);
      if (err?.code === 'NO_STREAM_RELEASED') {
        if (lastFetchedRef.current !== fetchKey || activeUrlRef.current || inFlightServerRef.current || serversRef.current.length > 0) return;
        setStreamErrCode('NO_STREAM_RELEASED');
        setStreamErr('No streaming servers have uploaded this episode or movie yet. Check back soon!');
        if (anime?.id && Number(epParam) >= 1 && !isExplicitHentaiAnime(anime)) {
          clampVerifiedEpisodeCount(anime.id, Number(epParam) - 1, totalEpisodes);
          getVerifiedEpisodeCount(anime, { airedHint: totalEpisodes, forceFresh: true }).catch(() => { });
        }
        setLoadStream(false);
        setExtracting(false);
        isScrapingRef.current = false;
        setIsScraping(false);
        return;
      }
      if (lastFetchedRef.current !== fetchKey || activeUrlRef.current || inFlightServerRef.current || serversRef.current.length > 0) return;
      awaitingRetryTimer = true;
      scrapeTimeoutTimerRef.current = setTimeout(() => {
        scrapeTimeoutTimerRef.current = null;
        if (!mountedRef.current || lastFetchedRef.current !== fetchKey || activeUrlRef.current || inFlightServerRef.current || serversRef.current.length > 0) return;
        // ⚡ Silent auto-retry on scraper exception (first attempt)
        if (silentRetryCountRef.current < 1) {
          silentRetryCountRef.current++;
          console.log(`[useAnimeStream] Scraper exception — auto-retrying silently (attempt ${silentRetryCountRef.current})...`);
          invalidateStreamCache(anime, epParam);
          lastFetchedRef.current = null;
          isScrapingRef.current = false;
          fetchStream();
          return;
        }
        setStreamErr('Failed to load video stream. Tap retry.');
        reportAppEvent({
          eventType: 'stream_error',
          severity: 'high',
          title: `Scraper Failed · ${anime?.title?.english || anime?.title?.romaji || `Anime #${anime?.id}`}`,
          body: `Ep ${epParam}: ${String(err?.message || 'Scraper exception').slice(0, 180)}`,
          animeId: anime?.id ? String(anime.id) : null,
          animeTitle: anime?.title?.english || anime?.title?.romaji || '',
          episode: Number(epParam) || null,
        }).catch(() => {});
        isScrapingRef.current = false;
        setIsScraping(false);
        setLoadStream(false);
      }, 600);
    } finally {
      if (lastFetchedRef.current === fetchKey) {
        if (!awaitingBackgroundCompletion && !awaitingRetryTimer) {
          isScrapingRef.current = false;
          setIsScraping(false);
        }
        if (activeUrlRef.current || serversRef.current.length > 0) {
          setLoadStream(false);
        }
      }
    }
  }, [anime, epParam, selectServer, resolveSubSubtitlesForDub]); // ← no 'servers' or 'audioTrack' dep — uses refs

  // Retrying clears the cache for this episode and re-runs a clean full scraper pass
  const retryStream = useCallback(() => {
    if (anime && epParam) {
      invalidateStreamCache(anime, epParam);
      if (activeServerRef.current) {
        clearServerCooldown(activeServerRef.current, `${anime?.id || ''}_ep${epParam || ''}`);
      }
    }
    stalledHostsRef.current.clear();
    failoverAttemptsRef.current = 0;
    lastFailoverKeyRef.current = '';
    lastFailoverAtRef.current = 0;
    silentRetryCountRef.current = 0; // reset so manual retry gets a clean slate
    lastFetchedRef.current = null;
    fetchStream();
  }, [anime, epParam, fetchStream]);

  // Silent token refresh on HTTP 401/403/410 after pause/sleep/PiP without blacklisting the active server.
  const refreshActiveServerToken = useCallback(async ({ reason, time } = {}) => {
    const curAnime = animeRef.current;
    const curEp = epParamRef.current;
    const curSrv = activeServerRef.current;
    if (!curAnime || !curEp || !curSrv) return false;
    if (isRefreshingTokenRef.current) return true;

    const now = Date.now();
    tokenRefreshHistoryRef.current = tokenRefreshHistoryRef.current.filter((ts) => now - ts < 60_000);
    if (tokenRefreshHistoryRef.current.length >= 2) {
      return false;
    }
    tokenRefreshHistoryRef.current.push(now);
    isRefreshingTokenRef.current = true;
    try {
      invalidateServerStreamCache(curSrv, curAnime, curEp);
      clearServerCooldown(curSrv, `${curAnime?.id || ''}_ep${curEp || ''}`);
      const refreshed = await resolveSingleServer({ ...curSrv, videoUrl: '', isHLS: false }, curAnime, curEp, {
        bypassCache: true,
      });
      if (!mountedRef.current) return false;
      if (refreshed?.videoUrl && isDirectStreamUrl(refreshed.videoUrl)) {
        const effRef = refreshed.referer || curSrv.referer || '';
        const mergedSrv = {
          ...curSrv,
          ...refreshed,
          referer: effRef,
          _cooldownUntil: 0,
        };
        setActiveServer(mergedSrv);
        activeServerRef.current = mergedSrv;
        setActiveUrl(refreshed.videoUrl);
        activeUrlRef.current = refreshed.videoUrl;
        updatePlaybackBufferState({ hasActiveUrl: true, isBuffering: true, bufferedAheadSec: 0 });
        if (mergedSrv.isHLS) {
          prefetchM3U8AndFirstSegment(refreshed.videoUrl, effRef);
        }
        return true;
      }
      return false;
    } catch (_) {
      return false;
    } finally {
      isRefreshingTokenRef.current = false;
    }
  }, []);

  const reportActiveStreamQoE = useCallback(({ streamUrl = '', ttfbMs = 0, rebufferCount = 0, fatal = false, durationSec = 0 } = {}) => {
    const curSrv = activeServerRef.current;
    const url = streamUrl || activeUrlRef.current || curSrv?.videoUrl || '';
    const host = getCdnHost(url);
    const fam = curSrv?.family || (curSrv ? getServerFamily(curSrv) : '');
    if (!host && !fam) return;
    reportStreamQoE({ cdnHost: host, family: fam, ttfbMs, rebufferCount, fatal, durationSec });
  }, []);

  // Mid-playback self-healing failover when ExoPlayer hits a stalled/throttled CDN or segment error.
  // Never permanently removes servers from the UI bar; places slow CDN/servers on timed cooldown and prefers distinct CDNs.
  const failoverActiveServer = useCallback(({ reason, time } = {}) => {
    const curAnime = animeRef.current;
    const curEp = epParamRef.current;
    if (!curAnime || !curEp) return false;
    const now = Date.now();
    const curSrv = activeServerRef.current;
    const curUrl = activeUrlRef.current;
    const curTrack = (curSrv?.type || audioTrackRef.current || 'sub').toLowerCase();
    const epCtx = `${curAnime?.id || ''}_ep${curEp || ''}`;
    const curHost = getCdnHost(curUrl);
    const failKey = `${curSrv?.name || ''}__${curHost || curUrl || ''}`;

    // Only debounce duplicate events for the SAME failing server/host; switch immediately across distinct CDNs
    if (lastFailoverKeyRef.current === failKey && now - lastFailoverAtRef.current < 1200) return false;
    if (now - lastFailoverAtRef.current < 350) return false;
    if (failoverAttemptsRef.current >= 8) {
      showToast?.('Stream connection unstable — try Retry or switch Server');
      return false;
    }
    lastFailoverAtRef.current = now;
    lastFailoverKeyRef.current = failKey;
    failoverAttemptsRef.current++;

    const reasonStr = String(reason || '');
    const isHard404 = /404|410/i.test(reasonStr);
    const isTlsOrCertError = /SSLHandshakeException|CertPathValidatorException|Trust anchor|SSLPeerUnverifiedException|PKIX path/i.test(reasonStr);

    if (curHost) markHostStalled(curHost, isTlsOrCertError ? 15 * 60_000 : 90_000);

    let cdUntil = now + (isTlsOrCertError ? 10 * 60_000 : 60_000);
    if (curUrl) {
      if (isHard404) markStreamUrlDead(curUrl);
      else markUrlCooldown(curUrl, isTlsOrCertError ? 10 * 60_000 : 60_000);
    }
    if (curSrv) {
      cdUntil = markServerCooldown(curSrv, epCtx, isTlsOrCertError ? 10 * 60_000 : 60_000);
      invalidateServerStreamCache(curSrv, curAnime, curEp);
    }

    if (curSrv?.mirrors && curSrv.mirrors.length > 0) {
      const mirrors = [...curSrv.mirrors];
      // Prefer a mirror from a distinct CDN / endpoint before falling back to alias mirrors (e.g. AniHD-1 sharing nekotube)
      let pickIdx = mirrors.findIndex(m => {
        const mHost = getCdnHost(m.videoUrl);
        if (isTlsOrCertError && curHost && mHost && mHost === curHost) return false;
        if (mHost && isHostStalled(mHost)) return false;
        if (m.videoUrl && (isStreamUrlDead(m.videoUrl) || isUrlOnCooldown(m.videoUrl))) return false;
        if ((curSrv.embedUrl || '').includes('/stream/s-2/') && (m.embedUrl || '').includes('/videojs/stream/')) return false;
        return true;
      });
      if (pickIdx === -1) {
        pickIdx = mirrors.findIndex(m => {
          const mHost = getCdnHost(m.videoUrl);
          if (isTlsOrCertError && curHost && mHost && mHost === curHost) return false;
          if (mHost && isHostStalled(mHost)) return false;
          return !m.videoUrl || (!isStreamUrlDead(m.videoUrl) && !isUrlOnCooldown(m.videoUrl));
        });
      }
      if (pickIdx >= 0) {
        const nextMirror = mirrors.splice(pickIdx, 1)[0];
        showToast?.(isTlsOrCertError
          ? `${curSrv.displayName || curSrv.name} certificate error — switching to verified mirror...`
          : `${curSrv.displayName || curSrv.name} unstable — trying backup mirror...`);
        const nextMirrorCandidate = {
          ...curSrv,
          ...nextMirror,
          videoUrl: nextMirror.videoUrl || '',
          isHLS: Boolean(nextMirror.isHLS && nextMirror.videoUrl),
          name: curSrv.name,
          displayName: curSrv.displayName,
          family: curSrv.family,
          mirrors,
          _cooldownUntil: cdUntil,
        };
        serversRef.current = (serversRef.current || []).map(s =>
          (s.id && curSrv.id && s.id === curSrv.id) || (s.name === curSrv.name && s.type === curSrv.type)
            ? nextMirrorCandidate
            : s
        );
        setServers(serversRef.current);
        selectServer(nextMirrorCandidate, serversRef.current, false);
        return true;
      }
    }

    if (curSrv) {
      serversRef.current = (serversRef.current || []).map(s =>
        (s.id && curSrv.id && s.id === curSrv.id) || (s.name === curSrv.name && s.type === curSrv.type)
          ? { ...s, _cooldownUntil: cdUntil }
          : s
      );
      setServers(serversRef.current);
    }

    const pool = rankWorkingServers(getTrackServers(serversRef.current || [], curTrack), epCtx);
    const nextBest = pool.find(s => {
      const same = curSrv && (s.id && curSrv.id ? s.id === curSrv.id : (s.name === curSrv.name && s.type === curSrv.type));
      if (same) return false;
      const sHost = getCdnHost(s.videoUrl);
      if (sHost && isHostStalled(sHost)) return false;
      return !isServerOnCooldown(s, epCtx);
    });

    if (nextBest) {
      showToast?.(`${curSrv?.displayName || curSrv?.name || 'Server'} unstable — switched to ${nextBest.displayName || nextBest.name}`);
      selectServer(nextBest, serversRef.current, false);
      return true;
    }

    if (expandBackupsRef.current) {
      expandBackupsRef.current();
      const refreshedPool = rankWorkingServers(getTrackServers(serversRef.current || [], curTrack), epCtx);
      const backupPick = refreshedPool.find(s => {
        const same = curSrv && (s.id && curSrv.id ? s.id === curSrv.id : (s.name === curSrv.name && s.type === curSrv.type));
        if (same) return false;
        const sHost = getCdnHost(s.videoUrl);
        return !(sHost && isHostStalled(sHost));
      });
      if (backupPick) {
        showToast?.(`${curSrv?.displayName || curSrv?.name || 'Server'} unstable — switched to ${backupPick.displayName || backupPick.name}`);
        selectServer(backupPick, serversRef.current, false);
        return true;
      }
    }
    if (curSrv) {
      // Every candidate on this track is temporarily stalled/on cooldown — clear stale host poison
      // so the reconnect actually hits the live stream while keeping the user's chosen language (never flipping SUB->DUB).
      stalledHostsRef.current.clear();
      clearServerCooldown(curSrv, epCtx);
      showToast?.('Refreshing stream connection...');
      selectServer({ ...curSrv, type: curTrack, videoUrl: '', _cooldownUntil: 0 }, serversRef.current, false);
      return true;
    }
    return false;
  }, [getTrackServers, selectServer, showToast]);

  // When switching to DUB track, ensure sub dialogue subtitles are fetched & shared (deferred if during entrance slide)
  useEffect(() => {
    if (playParam && audioTrack === 'dub' && anime && epParam && !isInitialSlideRef.current) {
      resolveSubSubtitlesForDub(anime, epParam);
    }
  }, [playParam, audioTrack, anime, epParam, resolveSubSubtitlesForDub]);

  const wasPlayParamRef = useRef(false);
  const isInitialSlideRef = useRef(true);

  useEffect(() => {
    if (!playParam || !activeUrl || !epParam || !anime) return undefined;
    if (totalEpisodes && Number(epParam) >= Number(totalEpisodes)) return undefined;
    if (nextEpPrewarmTimerRef.current) clearTimeout(nextEpPrewarmTimerRef.current);
    nextEpPrewarmTimerRef.current = setTimeout(() => {
      waitForHealthyBuffer(12000, 400).then((healthy) => {
        if (healthy && mountedRef.current && activeUrlRef.current === activeUrl) {
          prefetchUpcomingEpisode(false);
        }
      });
    }, 9000);
    return () => {
      if (nextEpPrewarmTimerRef.current) {
        clearTimeout(nextEpPrewarmTimerRef.current);
        nextEpPrewarmTimerRef.current = null;
      }
    };
  }, [playParam, activeUrl, epParam, anime, totalEpisodes, prefetchUpcomingEpisode]);

  useEffect(() => {
    if (playParam && epParam && anime) {
      wasPlayParamRef.current = true;
      isInitialSlideRef.current = false;
      fetchStream();
      return () => {
        if (prefetchTimerRef.current) clearTimeout(prefetchTimerRef.current);
        if (nextEpisodePrefetchTimerRef.current) clearTimeout(nextEpisodePrefetchTimerRef.current);
        if (nextEpPrewarmTimerRef.current) clearTimeout(nextEpPrewarmTimerRef.current);
      };
    } else {
      wasPlayParamRef.current = false;
      isInitialSlideRef.current = true;
    }
    // Cancel any in-flight prefetch timer when episode changes
    return () => {
      if (prefetchTimerRef.current) clearTimeout(prefetchTimerRef.current);
      if (nextEpisodePrefetchTimerRef.current) clearTimeout(nextEpisodePrefetchTimerRef.current);
      if (nextEpPrewarmTimerRef.current) clearTimeout(nextEpPrewarmTimerRef.current);
    };
  }, [playParam, epParam, anime, fetchStream]);

  return {
    servers,
    subServers,
    dubServers,
    activeServer,
    activeUrl,
    setActiveUrl,
    activeName,
    activeType,
    audioTrack,
    setAudioTrack: setAudioTrackSync, // synchronized version — updates ref + state atomically
    loadStream,
    extracting,
    streamErr,
    streamErrCode,
    isActiveHLS,
    setIsActiveHLS,
    serverSwitchToken,
    allSubtitleTracks,
    selectServer,
    fetchStream,
    retryStream,
    failoverActiveServer,
    refreshActiveServerToken,
    reportActiveStreamQoE,
    standbyStream,
    prefetchUpcomingEpisode,
    englishDubServers,
    isScraping,
  };
}
