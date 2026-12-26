import { fetchM3U8Playlist, getServerSortPriority, isStreamUrlDead } from '../api/stream.js';
import { getCdnHealthPenalty } from './slugMapClient.js';

export function getCdnHost(url) {
  if (!url || typeof url !== 'string') return '';
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function isHindiServer(s) {
  if (!s) return false;
  if (s.isHindi === true) return true;
  if (s.type === 'hindi') return true;
  if (typeof s.id === 'string' && s.id.startsWith('hindi_')) return true;
  const n = (s.name || '').toLowerCase();
  const o = (s.originalName || '').toLowerCase();
  const p = (s.provider || '').toLowerCase();
  const f = (s.family || '').toLowerCase();
  const u = ((s.videoUrl || '') + ' ' + (s.embedUrl || '')).toLowerCase();
  return (
    n.includes('hindi') || o.includes('hindi') || p.includes('hindi') || f.includes('hindi') ||
    n.includes('salt') || o.includes('salt') || u.includes('animesalt') ||
    n.includes('dekho') || o.includes('dekho') || u.includes('animedekho') ||
    f.includes('hindi_megaplay') || f.includes('hindi_megavid') || f.includes('hindi_vidmoly') || f.includes('hindi_dekho')
  );
}

export function getServerFamily(server) {
  if (!server) return 'other';
  const name = (server.name || '').toLowerCase();
  const orig = (server.originalName || '').toLowerCase();
  const embed = (server.embedUrl || '').toLowerCase();
  const video = (server.videoUrl || '').toLowerCase();
  const referer = (server.referer || '').toLowerCase();
  const all = `${name} ${orig} ${embed} ${video} ${referer}`;

  if (all.includes('hstream') || all.includes('hentaicity')) return 'hstream';

  // Hindi dubs: strict check so Hindi servers NEVER become AniHD, AniWaves, or Gogo
  const isHindi = server.isHindi === true ||
    (server.type || '').toLowerCase() === 'hindi' ||
    (typeof server.id === 'string' && server.id.startsWith('hindi_')) ||
    name.includes('hindi') || orig.includes('hindi') ||
    name.includes('salt') || orig.includes('salt') || embed.includes('animesalt') ||
    name.includes('dekho') || orig.includes('dekho') || embed.includes('animedekho') ||
    all.includes('ravok') || all.includes('as-cdn');

  if (isHindi) {
    if (all.includes('vidmoly')) return 'hindi_vidmoly';
    if (all.includes('vidstream') || all.includes('megavid') || all.includes('ravok') || all.includes('as-cdn')) return 'hindi_vidstream';
    if (all.includes('vid.megaplay.su') || (all.includes('megaplay') && !all.includes('megaplay.buzz'))) return 'hindi_megaplay';
    if (all.includes('streamtape') || name.includes('dekho') || orig.includes('dekho')) return 'hindi_dekho';
    return 'hindi_vidstream';
  }

  // S3 (Light Direct MP4: AniHoshi) - Check before Waves/MegaVid so MP4 stays strictly isolated from HLS S2!
  if (
    server.family === 'anihoshi' ||
    all.includes('anihoshi.tv') ||
    name === 's3' || orig === 's3' ||
    name === 'server 3'
  ) {
    return 'anihoshi';
  }

  // S2 (Backup Adaptive HLS: Zoko / MegaVid / Waves) - Check stream/embed/referer domains FIRST so it never gets misclassified!
  if (
    server.family === 'megavid' ||
    name.includes('megavid') || orig.includes('megavid') ||
    video.includes('megavid.buzz') || embed.includes('megavid.buzz') ||
    all.includes('megavid.se') ||
    all.includes('zokoanime') ||
    all.includes('dramahot') ||
    all.includes('drama1.cfd') ||
    all.includes('echovideo') ||
    all.includes('roburnt') ||
    all.includes('dpopdrop') ||
    all.includes('savedly') ||
    all.includes('burntburst') ||
    all.includes('winghoster') ||
    all.includes('vhscdn') ||
    all.includes('.store') ||
    all.includes('eclipseharbor') ||
    all.includes('emeralddrift') ||
    all.includes('play.echovideo.ru') ||
    name.includes('waves') || orig.includes('waves') ||
    name === 's2' || orig === 's2' ||
    server.family === 'waves'
  ) {
    return 'waves';
  }

  // S1 (Primary Fastest Adaptive HLS: AniHD / MegaPlay / MegaCloud / HD-2 / Vidstream-2)
  if (
    name === 's1' || orig === 's1' ||
    name.includes('anihd') || orig.includes('anihd') ||
    name.includes('megaplay') || orig.includes('megaplay') ||
    name.includes('megacloud') || orig.includes('megacloud') ||
    name === 'hd-1' || orig === 'hd-1' || name === 'hd-2' || orig === 'hd-2' ||
    name.startsWith('hd-1') || orig.startsWith('hd-1') || name.startsWith('hd-2') || orig.startsWith('hd-2') ||
    name.includes('vidstream-2') || orig.includes('vidstream-2') ||
    ((name.includes('vidstream') || orig.includes('vidstream')) && !all.includes('vidstreaming')) ||
    embed.includes('megaplay.buzz') ||
    embed.includes('megacloud') ||
    embed.includes('nexabloom') ||
    embed.includes('midnightvale') ||
    embed.includes('nekotube') ||
    embed.includes('veloxcdn') ||
    embed.includes('vidtube') ||
    embed.includes('crystaldrift') ||
    embed.includes('mistyhorizon') ||
    video.includes('nexabloom') ||
    video.includes('midnightvale') ||
    video.includes('nekotube') ||
    video.includes('veloxcdn') ||
    video.includes('crystaldrift') ||
    video.includes('mistyhorizon') ||
    all.includes('anihd-1') ||
    all.includes('anihd-b') ||
    all.includes('anivid') ||
    all.includes('wanderingworlds') ||
    all.includes('midnightvoyage') ||
    all.includes('goldenanchor') ||
    all.includes('twilightharbor') ||
    all.includes('kryntal') ||
    all.includes('norami') ||
    all.includes('imgnex') ||
    all.includes('dokicloud') ||
    all.includes('akirax') ||
    all.includes('shiora') ||
    all.includes('mikora') ||
    all.includes('quavex') ||
    all.includes('streamzone') ||
    all.includes('silverorbit') ||
    all.includes('stellarfrontier') ||
    all.includes('frontier.space') ||
    all.includes('shadownest') ||
    all.includes('hiddenvertex') ||
    all.includes('vertex') ||
    all.includes('rapid-cloud') ||
    all.includes('mfast') ||
    all.includes('anikoto') ||
    all.includes('anipixcdn') ||
    server.family === 'anihd'
  ) {
    return 'anihd';
  }

  // GogoAnime / Vidstreaming (Family 3)
  if (
    name.includes('vidstreaming') || orig.includes('vidstreaming') ||
    name.includes('gogo') || orig.includes('gogo') ||
    name.includes('streamsb') || orig.includes('streamsb') ||
    name.includes('streamhg') || orig.includes('streamhg') ||
    name.includes('earnvids') || orig.includes('earnvids') ||
    embed.includes('anihdplay') || embed.includes('embtuku') ||
    server.family === 'gogo'
  ) {
    return 'gogo';
  }

  return 'other';
}

export function isFamilyStreamContaminated(family, url, referer = '') {
  if (!url || typeof url !== 'string') return false;
  const fam = (family || '').toLowerCase();
  const u = `${url} ${referer || ''}`.toLowerCase();
  if (fam === 'anihd' || fam === 'hd-1' || fam === 'hd-2' || fam.includes('megaplay') || fam.includes('megacloud') || fam === 'other') {
    // S1 (AniHD) must NEVER contain S2 (Zoko/MegaVid/Waves) or S3 (AniHoshi MP4) URLs
    if (
      u.includes('echovideo') || u.includes('roburnt') || u.includes('dpopdrop') ||
      u.includes('savedly') || u.includes('burntburst') || u.includes('play.echovideo.ru') ||
      u.includes('zokoanime') || u.includes('dramahot') || u.includes('drama1.cfd') ||
      u.includes('anihoshi.tv')
    ) {
      return true;
    }
  } else if (fam === 'waves') {
    // S2 (Waves/Zoko HLS) must NEVER contain S1 (MegaPlay/Nexabloom/NekoTube) or S3 (AniHoshi MP4) URLs
    if (
      u.includes('megaplay.buzz') || u.includes('nexabloom') || u.includes('midnightvale') ||
      u.includes('vid.megaplay.su') || u.includes('nekotube') || u.includes('veloxcdn') ||
      u.includes('crystaldrift') || u.includes('mistyhorizon') || u.includes('vidtube.site') ||
      u.includes('imgnex') || u.includes('shiora') || u.includes('anihoshi.tv')
    ) {
      return true;
    }
  } else if (fam === 'anihoshi') {
    // S3 (AniHoshi MP4) must never hold HLS playlists from S1 or S2
    if (
      u.includes('.m3u8') || u.includes('megaplay.buzz') || u.includes('nexabloom') ||
      u.includes('nekotube') || u.includes('dramahot') || u.includes('drama1.cfd')
    ) {
      return true;
    }
  } else if (fam.startsWith('hindi_')) {
    // Hindi streams must NEVER be mainstream AniHD or Waves streams
    if (u.includes('megaplay.buzz') || u.includes('echovideo')) {
      return true;
    }
  }
  return false;
}

export function getCanonicalFamilyRank(family, isHindi = false) {
  if (isHindi) {
    if (family === 'hindi_vidstream' || family === 'hindi_megavid' || family === 'hindi_megaplay') return 1;
    if (family === 'hindi_vidmoly') return 2;
    if (family === 'hindi_dekho') return 3;
    return 4;
  }
  if (family === 'hstream') return 1;
  if (family === 'anihd') return 1;    // S1: Fastest Adaptive HLS (nekotube.cc / veloxcdn)
  if (family === 'waves') return 2;    // S2: Backup Adaptive HLS (hls1.drama1.cfd / megavid)
  if (family === 'anihoshi') return 3; // S3: Light Direct MP4 (cdn.anihoshi.tv)
  return 4;
}

export const sortServers = (list, isScrapingActive = false) => {
  if (!Array.isArray(list)) return [];
  const cleanList = list.filter(s => {
    if (!s) return false;
    if (s._isDead) return false;
    if (s.videoUrl && isStreamUrlDead(s.videoUrl)) return false;
    if (s.embedUrl && isStreamUrlDead(s.embedUrl)) return false;
    const n = (s?.name || '').toLowerCase();
    const u = ((s?.videoUrl || '') + ' ' + (s?.embedUrl || '')).toLowerCase();
    if (n.includes('abyss') || n.includes('animo') || u.includes('abyssplayer') || u.includes('sssrr.org')) return false;
    // Exclude non-working Dekho Hindi servers (only Vidmoly and VidStream are valid for Dekho)
    if (n.includes('dekho') && !n.includes('vidmoly') && !n.includes('vidstream')) return false;

    // Purge expired signed CDN tokens (e.g. ravok.buzz or tokens with expires= in past)
    const expMatch = u.match(/[?&]expires=(\d+)/i) || u.match(/[?&]exp=(\d+)/i);
    if (expMatch) {
      const expSec = Number(expMatch[1]);
      if (expSec > 0 && Math.floor(Date.now() / 1000) >= expSec - 60) return false;
    }

    const fam = s?.family || getServerFamily(s);
    if (s?.videoUrl && isFamilyStreamContaminated(fam, s.videoUrl, s?.referer)) {
      s.videoUrl = '';
      s.isHLS = false;
    }
    if (s?.embedUrl && isFamilyStreamContaminated(fam, s.embedUrl, s?.referer)) {
      s.embedUrl = '';
    }

    return true;
  });

  // Group by (type + family) to merge identical CDN streams into unique providers
  const groups = new Map();
  for (const s of cleanList) {
    const family = s.family || getServerFamily(s);
    const isHnd = family.startsWith('hindi_') || s.isHindi || s.type === 'hindi' || isHindiServer(s);
    const type = isHnd ? 'hindi' : ((s.type || 'sub').toLowerCase() === 'dub' ? 'dub' : 'sub');
    const key = `${type}_${family}`;

    if (!groups.has(key)) {
      groups.set(key, []);
    }
    groups.get(key).push({ ...s, type, family });
  }

  const deduplicated = [];

  for (const [key, candidates] of groups.entries()) {
    // Pick the best ready candidate in this family
    candidates.sort((a, b) => {
      // 1. Direct stream ready (avoid raw embed URLs or ISP-blocked tiktokcdn)
      const aUrlLow = (a.videoUrl || '').toLowerCase();
      const bUrlLow = (b.videoUrl || '').toLowerCase();
      const aDirect = ((aUrlLow.includes('.m3u8') || aUrlLow.includes('.mp4')) && !aUrlLow.includes('proxy/placeholder') && !aUrlLow.includes('megaplay.buzz/stream/') && !aUrlLow.includes('vidtube.site/stream/') && !aUrlLow.includes('tiktokcdn.com')) ? 0 : 1;
      const bDirect = ((bUrlLow.includes('.m3u8') || bUrlLow.includes('.mp4')) && !bUrlLow.includes('proxy/placeholder') && !bUrlLow.includes('megaplay.buzz/stream/') && !bUrlLow.includes('vidtube.site/stream/') && !bUrlLow.includes('tiktokcdn.com')) ? 0 : 1;
      if (aDirect !== bDirect) return aDirect - bDirect;

      // 2. Penalize unhealthy / stalling CDNs (502/timeout telemetry + Worker QoE + known slow mirrors)
      const qoeDelta = getCdnHealthPenalty(a) - getCdnHealthPenalty(b);
      if (Math.abs(qoeDelta) >= 0.45) return qoeDelta;

      const cdnTier = (u) => {
        if (!u) return 2;
        if (u.includes('tiktokcdn.com')) return 5;
        if (u.includes('nekotube') || u.includes('nexabloom')) return 0;
        if (u.includes('veloxcdn') || u.includes('imgnex') || u.includes('megavid.buzz/vid/') || u.includes('drama1.cfd') || u.includes('anihoshi.tv')) return 1;
        if (u.includes('dramahot.top') || u.includes('crystaldrift') || u.includes('mistyhorizon') || u.includes('cp.megavid.buzz')) return 3;
        return 2;
      };
      const aTier = cdnTier(aUrlLow);
      const bTier = cdnTier(bUrlLow);
      if (aTier !== bTier) return aTier - bTier;

      if (Math.abs(qoeDelta) >= 0.1) return qoeDelta;

      // 3. Cloud Edge preference
      const aCloud = (a.name || '').includes('Cloud Edge') || (a.originalName || '').includes('Cloud Edge') ? 0 : 1;
      const bCloud = (b.name || '').includes('Cloud Edge') || (b.originalName || '').includes('Cloud Edge') ? 0 : 1;
      if (aCloud !== bCloud) return aCloud - bCloud;

      // 4. Server priority
      const pA = getServerSortPriority(a.originalName || a.name, a.type, a.isHLS, a.family);
      const pB = getServerSortPriority(b.originalName || b.name, b.type, b.isHLS, b.family);
      return pA - pB;
    });

    const primary = candidates[0];
    const existingMirrors = primary.mirrors || [];
    const otherCandidates = candidates.slice(1);
    const combinedMirrors = [...existingMirrors, ...otherCandidates].filter(m =>
      m.videoUrl !== primary.videoUrl || m.embedUrl !== primary.embedUrl
    );

    const family = primary.family || getServerFamily(primary);
    const preservedOrigName = primary.originalName && !primary.originalName.startsWith('Server ')
      ? primary.originalName
      : (primary.name && !primary.name.startsWith('Server ') ? primary.name : family);

    deduplicated.push({
      ...primary,
      originalName: preservedOrigName,
      family,
      mirrors: combinedMirrors
    });
  }

  // Sort overall deterministically by canonical family rank and priority
  deduplicated.sort((a, b) => {
    const isAHnd = a.family?.startsWith('hindi_') || a.isHindi || a.type === 'hindi' || isHindiServer(a);
    const isBHnd = b.family?.startsWith('hindi_') || b.isHindi || b.type === 'hindi' || isHindiServer(b);
    const rA = getCanonicalFamilyRank(a.family || getServerFamily(a), isAHnd);
    const rB = getCanonicalFamilyRank(b.family || getServerFamily(b), isBHnd);
    if (rA !== rB) return rA - rB;

    const pA = getServerSortPriority(a.originalName || a.name, a.type, a.isHLS, a.family);
    const pB = getServerSortPriority(b.originalName || b.name, b.type, b.isHLS, b.family);
    return pA - pB;
  });

  // Assign clean standardized labels: Server 1 (Fastest), Server 2, Server 3
  // Keep SUB, English DUB, and HINDI DUB counts strictly independent.
  // Maintain deterministic canonical ranks so AniHD (Server 2) NEVER masquerades as Server 1.
  const trackCounts = { sub: 0, dub: 0, hindi: 0 };

  for (const s of deduplicated) {
    const isHindi = s.isHindi || s.family?.startsWith('hindi_') || isHindiServer(s);
    if (isHindi) {
      s.isHindi = true;
      s.type = 'hindi';
      // Fix referer for Hindi servers to match provider CDN
      const u = (s.videoUrl || '').toLowerCase();
      if (u.includes('ravok.buzz') || (s.originalName || '').toLowerCase().includes('vidstream') || (s.name || '').toLowerCase().includes('vidstream') || s.family === 'hindi_vidstream') {
        s.referer = 'https://ravok.buzz/';
      } else if (u.includes('as-cdn') || (s.originalName || '').toLowerCase().includes('salt')) {
        s.referer = 'https://animesalt.ro/';
      } else if (u.includes('megavid.buzz')) {
        s.referer = 'https://megavid.buzz/';
      } else if (u.includes('vidmoly') || u.includes('vmpx') || u.includes('vmbox') || u.includes('vmnow') || (s.originalName || '').toLowerCase().includes('vidmoly') || s.family === 'hindi_vidmoly') {
        s.referer = 'https://vidmoly.biz/';
      } else if (u.includes('vid.megaplay.su')) {
        s.referer = 'https://vid.megaplay.su/';
      }
    }
    const trkKey = isHindi ? 'hindi' : ((s.type || 'sub').toLowerCase() === 'dub' ? 'dub' : 'sub');
    const cRank = getCanonicalFamilyRank(s.family, isHindi);

    // Canonical rank is deterministic (Option B — strictly isolated families, short labels):
    // S1 (rank 1): AniHD / MegaPlay HLS (nekotube.cc primary, bb.veloxcdn.team backup)
    // S2 (rank 2): Zoko / MegaVid HLS (hls1.drama1.cfd primary, hls.dramahot.top / megavid backup)
    // S3 (rank 3): AniHoshi direct MP4 (cdn.anihoshi.tv, shown only when available)
    let rank = cRank;
    if (!rank || rank > 4) {
      trackCounts[trkKey] = (trackCounts[trkKey] || 0) + 1;
      rank = Math.max(4, trackCounts[trkKey]);
    }

    s.rank = rank;
    s.id = `${trkKey}_${rank}`;
    s.track = trkKey;
    s.displayName = isHindi
      ? (rank === 1 ? 'Server 1 (Fastest)' : `Server ${rank}`)
      : `S${rank}`;
    s.name = s.displayName;
    if (isHindi) {
      if (s.family === 'hindi_vidstream' || (s.originalName || '').toLowerCase().includes('vidstream') || (s.name || '').toLowerCase().includes('vidstream')) {
        s.provider = 'VidStream Hindi';
      } else if (s.family === 'hindi_megaplay' || (s.originalName || '').toLowerCase().includes('megaplay')) {
        s.provider = 'MegaPlay Hindi';
      } else if (s.family === 'hindi_vidmoly' || (s.originalName || '').toLowerCase().includes('vidmoly')) {
        s.provider = 'Vidmoly Hindi';
      } else if (s.family === 'hindi_dekho' || (s.originalName || '').toLowerCase().includes('dekho')) {
        s.provider = 'Dekho Direct';
      } else {
        s.provider = 'MegaVid Hindi';
      }
    } else {
      s.provider = s.family === 'anihd' ? 'AniHD'
        : (s.family === 'waves' ? 'ZokoAnime'
          : (s.family === 'anihoshi' ? 'AniHoshi MP4'
            : (s.family === 'gogo' ? 'Gogo' : 'Mirror')));
    }
  }

  // Keep S1 (anihd HLS), S2 (waves HLS), and S3 (anihoshi MP4 when present) cleanly separated;
  // fold any extra rank > 3 servers as hidden backup mirrors under S1 (or S2 if S1 absent).
  const primaryVisibleServers = [];
  const extraMirrorsByTrack = { sub: [], dub: [], hindi: [] };

  for (const s of deduplicated) {
    const isHindi = s.isHindi || s.family?.startsWith('hindi_') || isHindiServer(s);
    const trkKey = isHindi ? 'hindi' : ((s.type || 'sub').toLowerCase() === 'dub' ? 'dub' : 'sub');
    if (!isHindi && s.rank > 3) {
      extraMirrorsByTrack[trkKey].push(s);
    } else {
      primaryVisibleServers.push(s);
    }
  }

  // Attach extra mirrors to Server 1
  for (const s of primaryVisibleServers) {
    const trkKey = s.isHindi ? 'hindi' : ((s.type || 'sub').toLowerCase() === 'dub' ? 'dub' : 'sub');
    if (!s.isHindi && s.rank === 1 && extraMirrorsByTrack[trkKey]?.length > 0) {
      s.mirrors = [...(s.mirrors || []), ...extraMirrorsByTrack[trkKey]];
      extraMirrorsByTrack[trkKey] = [];
    }
  }
  // If Server 1 was not present, attach to Server 2
  for (const s of primaryVisibleServers) {
    const trkKey = s.isHindi ? 'hindi' : ((s.type || 'sub').toLowerCase() === 'dub' ? 'dub' : 'sub');
    if (!s.isHindi && s.rank === 2 && extraMirrorsByTrack[trkKey]?.length > 0) {
      s.mirrors = [...(s.mirrors || []), ...extraMirrorsByTrack[trkKey]];
      extraMirrorsByTrack[trkKey] = [];
    }
  }

  return primaryVisibleServers;
};

/**
 * Calculates the true number of currently released & watchable episodes for ANY anime.
 * For currently releasing anime, AniList gives `episodes` as the total planned count (e.g. 24),
 * but only episodes up to `nextAiringEpisode.episode - 1` (e.g. 23) have actually aired!
 * For unreleased anime, returns 0.
 * For finished anime, returns the total episode count.
 */
function hasStartDatePassed(startDate, nowMs = Date.now()) {
  const year = Number(startDate?.year);
  if (!year) return false;

  const now = new Date(nowMs);
  const currentYear = now.getFullYear();
  if (year < currentYear) return true;
  if (year > currentYear) return false;

  // Same year: avoid treating year-only or same-month partial dates as already released.
  const month = Number(startDate?.month);
  if (!month) return false;

  const currentMonth = now.getMonth() + 1;
  if (month < currentMonth) return true;
  if (month > currentMonth) return false;

  const day = Number(startDate?.day);
  if (!day) return false;

  return new Date(year, month - 1, day).getTime() <= nowMs - 86_400_000;
}

/**
 * Returns true when an anime has no aired episodes yet (upcoming / pre-premiere).
 */
export function isAnimeUnreleased(anime) {
  if (!anime) return false;
  const aired = getAiredEpisodeCount(anime);
  if (anime.status === 'NOT_YET_RELEASED') {
    return !aired || aired <= 0;
  }
  if (anime.status === 'RELEASING' && anime.nextAiringEpisode?.episode === 1 && aired <= 0) {
    return true;
  }
  return false;
}

/**
 * Returns true when a recently premiered MOVIE has no streamingEpisodes listed yet
 * (typically a theatrical-only premiere awaiting digital / Blu-ray distribution).
 */
export function isRecentTheatricalMoviePendingDigital(anime) {
  if (!anime || anime.format !== 'MOVIE') return false;
  if (Array.isArray(anime.streamingEpisodes) && anime.streamingEpisodes.length > 0) return false;
  const year = Number(anime.startDate?.year);
  if (!year) return true;
  const month = Number(anime.startDate?.month) || 1;
  const day = Number(anime.startDate?.day) || 1;
  const startMs = new Date(year, month - 1, day).getTime();
  if (!Number.isFinite(startMs)) return false;
  return startMs > Date.now() - (180 * 86_400_000);
}

/**
 * Returns true for explicit Hentai-genre titles (hosted on dedicated adult scrapers rather
 * than mainstream AniKoto/AniNeko/HiAnime servers). Non-Hentai Ecchi/TV isAdult titles
 * like Interspecies Reviewers remain false so they use mainstream verification.
 */
export function isExplicitHentaiAnime(anime) {
  if (!anime) return false;
  if (String(anime.id) === '2697') return true;
  return Array.isArray(anime.genres) && anime.genres.some(g => typeof g === 'string' && /hentai/i.test(g));
}

/**
 * Returns true only when an anime could legitimately have zero online
 * streams yet (a recent theatrical movie pending digital release, or a
 * brand-new release within 60 days that still has <= 1 aired episode and no
 * official streamingEpisodes listed).
 * Multi-episode, already-airing, and older catalog anime must NEVER be blocked.
 */
export function shouldCheckPrePlayAvailability(anime) {
  if (!anime?.id) return false;
  if (isAnimeUnreleased(anime)) return false;
  if (isExplicitHentaiAnime(anime)) return false;
  if (isRecentTheatricalMoviePendingDigital(anime)) return true;

  if (Array.isArray(anime.streamingEpisodes) && anime.streamingEpisodes.length > 0) {
    return false;
  }
  const aired = getAiredEpisodeCount(anime);
  if (aired > 1) return false;
  if (anime.nextAiringEpisode?.episode && Number(anime.nextAiringEpisode.episode) > 2) {
    return false;
  }

  const year = Number(anime.startDate?.year);
  if (!year) return true;
  const month = Number(anime.startDate?.month) || 1;
  const day = Number(anime.startDate?.day) || 1;
  const startMs = new Date(year, month - 1, day).getTime();
  if (!Number.isFinite(startMs)) return false;
  return startMs > Date.now() - (60 * 86_400_000);
}

export function getAiredEpisodeCount(anime) {
  if (!anime) return 0;

  const nowMs = Date.now();
  const currentYear = new Date(nowMs).getFullYear();
  const startYear = Number(anime.startDate?.year) || 0;
  const nextEp = anime.nextAiringEpisode?.episode;
  const nextAiringAtMs = Number(anime.nextAiringEpisode?.airingAt) * 1000;

  if (nextEp === 1 && Number.isFinite(nextAiringAtMs) && nextAiringAtMs > nowMs) {
    return 0;
  }

  if (anime.status === 'NOT_YET_RELEASED') {
    // Only treat as an AniList database anomaly if startDate has definitively passed.
    if (hasStartDatePassed(anime.startDate, nowMs)) {
      return anime.episodes || 1;
    }
    return 0;
  }

  const isAiring = anime.status === 'RELEASING';

  if (isAiring && nextEp && nextEp > 1) {
    if (Number.isFinite(nextAiringAtMs) && nextAiringAtMs > 0 && nextAiringAtMs <= nowMs) {
      const planned = Number(anime.episodes) || 0;
      return planned > 0 ? Math.min(nextEp, planned) : nextEp;
    }
    return nextEp - 1;
  }
  if (isAiring && nextEp === 1) {
    if (Number.isFinite(nextAiringAtMs) && nextAiringAtMs > 0 && nextAiringAtMs <= nowMs) {
      return 1;
    }
    // If start date is in a past year or anime has multiple episodes listed, nextEp === 1 is invalid/stale
    if ((startYear && startYear < currentYear) || (anime.episodes && anime.episodes > 1)) {
      return anime.episodes || 1;
    }
    return 0;
  }
  // RELEASING with no nextAiringEpisode (AniList data gap, Kitsu/MAL fallback, or ongoing OVAs):
  // Prevent ghost/fake 12 or 24 episode buttons by dynamically calculating aired weeks or checking live scraper count
  if (isAiring && !nextEp) {
    // 1. Check if scrapers have already discovered the verified episode count on streaming servers
    if (anime.id) {
      try {
        const discovered = Number(localStorage.getItem(`discovered_ep_count_${anime.id}`));
        if (discovered && discovered > 0) {
          return Math.min(discovered, anime.episodes || discovered);
        }
      } catch (_) { }
    }

    // 2. Dynamic air date calculation (Weeks elapsed since premiere)
    if (startYear && anime.startDate?.month && anime.startDate?.day) {
      const startMs = new Date(startYear, anime.startDate.month - 1, anime.startDate.day).getTime();
      const nowMs = Date.now();
      if (nowMs < startMs) return 0; // Not yet premiered!
      const elapsedWeeks = Math.floor((nowMs - startMs) / (7 * 24 * 60 * 60 * 1000)) + 1;
      const planned = anime.episodes || Infinity;
      return Math.min(elapsedWeeks, planned);
    }

    // 3. Fallback: If premiere year is in the past, trust episodes; if current year without dates, trust anime.episodes or 1
    if (startYear && startYear < currentYear) {
      return anime.episodes || 1;
    }
    return anime.episodes || 1;
  }

  // Fallback for FINISHED or partial metadata objects (e.g. Continue Watching / History):
  // Also check live scraper episode discovery count & latestEpisode before returning 0.
  let discovered = 0;
  if (anime.id) {
    try {
      discovered = Number(localStorage.getItem(`discovered_ep_count_${anime.id}`)) || 0;
    } catch (_) { }
  }
  const hinted = Number(anime.episodes || anime.latestEpisode || 0);
  if (hinted > 0) return Math.max(hinted, discovered);
  if (discovered > 0) return discovered;
  return anime.status === 'FINISHED' ? 1 : 0;
}

export const isDownloadable = (srv) => {
  if (!srv) return false;
  const name = (srv.name || '').toLowerCase();
  const orig = (srv.originalName || '').toLowerCase();
  const prov = (srv.provider || '').toLowerCase();
  const fam = (srv.family || '').toLowerCase();
  const embedUrl = (srv.embedUrl || '').toLowerCase();
  const videoUrl = (srv.videoUrl || '').toLowerCase();
  const allNames = `${name} ${orig} ${prov} ${fam}`;

  // 1. Block known dead, broken, or unextractable iframe hosts
  // - WavesHD is iframe-only via echovideo unless already resolved to direct HLS
  // - AniVid is iframe-only via vidplay
  // - dood / playmogo are dead/parked
  // - vivibebe / ibyteimg are 403 domain forbidden
  // - bibiemb / vibevibe are 500 account trouble
  if (allNames.includes('anivid') || embedUrl.includes('anivid') || videoUrl.includes('anivid') || embedUrl.includes('vidplay') || videoUrl.includes('vidplay')) return false;
  if ((allNames.includes('waves') || embedUrl.includes('echovideo') || videoUrl.includes('echovideo')) && !srv.isHLS && !videoUrl.includes('.m3u8')) return false;
  if (allNames.includes('dood') || allNames.includes('playmogo') || embedUrl.includes('dood') || embedUrl.includes('playmogo') || videoUrl.includes('dood') || videoUrl.includes('playmogo')) return false;
  if (embedUrl.includes('vivibebe') || videoUrl.includes('vivibebe') || videoUrl.includes('ibyteimg') || videoUrl.includes('byteimg')) return false;
  // Exclude non-working Dekho Hindi servers (only Vidmoly and VidStream are valid for Dekho)
  if (allNames.includes('dekho') && !allNames.includes('vidmoly') && !allNames.includes('vidstream') && !embedUrl.includes('vidmoly') && !embedUrl.includes('ravok.buzz')) return false;

  // 2. Already confirmed direct HLS or video streams
  if (srv.isHLS || videoUrl.includes('.m3u8') || videoUrl.includes('.mp4')) {
    return true;
  }

  // 3. Known downloadable & decryptable providers that can be resolved on-demand:
  // - AniHD, NekoHD, MegaPlay, MegaVid, Neko-VidStream, VidStream, Vidmoly, StreamHG, Earnvids, Otaku, etc.
  const isSupportedProvider =
    allNames.includes('anihd') ||
    allNames.includes('neko') ||
    allNames.includes('megaplay') ||
    allNames.includes('megavid') ||
    allNames.includes('salt') ||
    allNames.includes('vidstream') ||
    allNames.includes('vidmoly') ||
    allNames.includes('streamhg') ||
    allNames.includes('earnvids') ||
    allNames.includes('otaku') ||
    allNames.includes('gogo') ||
    allNames.includes('anitaku') ||
    allNames.includes('hstream') ||
    allNames.includes('hentaicity') ||
    allNames.includes('server') ||
    fam.startsWith('hindi_') ||
    fam === 'anihd' || fam === 'waves' || fam === 'gogo';

  if (isSupportedProvider) return true;

  // 4. Supported embed/video domains that can be decrypted on-demand
  const isSupportedUrl =
    embedUrl.includes('vidmoly') ||
    embedUrl.includes('megaplay') ||
    embedUrl.includes('megavid') ||
    embedUrl.includes('megacloud') ||
    embedUrl.includes('anineko') ||
    embedUrl.includes('otakuhg') ||
    embedUrl.includes('otakuvid') ||
    videoUrl.includes('vidmoly') ||
    videoUrl.includes('megaplay') ||
    videoUrl.includes('megavid') ||
    videoUrl.includes('megacloud') ||
    videoUrl.includes('anineko');

  return isSupportedUrl;
};

export const enrichDubSubtitles = (list, extraSubs = []) => {
  if (!list || !list.length) return list;

  // Find all subtitle tracks available across any server for this episode, or passed via extraSubs
  const allAvailableSubs = [];
  const seenUrls = new Set();

  // Add extraSubs (e.g. from cached episode subtitles)
  if (Array.isArray(extraSubs)) {
    for (const sub of extraSubs) {
      const url = sub.file || sub.url;
      if (url && !seenUrls.has(url)) {
        seenUrls.add(url);
        allAvailableSubs.push(sub);
      }
    }
  }

  // Add subtitles from non-hardsub SUB servers
  for (const s of list) {
    const low = (s.name || '').toLowerCase();
    const isDub = s.type === 'dub' || s.type === 'hindi' || low.includes('dub') || low.includes('hindi');
    // Do not borrow subtitles from hardsub or waves servers
    if (low.includes('hardsub') || low.includes('waves')) continue;
    if (s.subtitles?.length) {
      for (const sub of s.subtitles) {
        const url = sub.file || sub.url;
        if (url && !seenUrls.has(url)) {
          seenUrls.add(url);
          allAvailableSubs.push({ ...sub, isFromSub: !isDub });
        }
      }
    }
  }

  if (allAvailableSubs.length === 0) return list;

  return list.map(s => {
    // Do NOT attach external subtitles to HardSub or WavesHD servers (they use burned-in subtitles)
    const low = (s.name || '').toLowerCase();
    if (low.includes('hardsub') || low.includes('waves')) {
      return s;
    }

    const isDub = s.type === 'dub' || s.type === 'hindi' || low.includes('dub') || low.includes('hindi');
    if (isDub) {
      // For DUB servers: always ensure full dialogue SUB subtitles are shared!
      // Keep any existing dub tracks (like Signs & Songs) and merge full dialogue tracks.
      const existing = Array.isArray(s.subtitles) ? [...s.subtitles] : [];
      const cleanedExisting = existing.map(track => {
        const lbl = (track.label || '').toLowerCase();
        if (/sign|song|s&s/i.test(lbl)) {
          return { ...track, label: 'English (Signs & Songs)' };
        }
        return track;
      });
      const existingUrls = new Set(cleanedExisting.map(t => t.file || t.url));
      const mergedSubs = [...cleanedExisting];

      for (const sub of allAvailableSubs) {
        const url = sub.file || sub.url;
        if (url && !existingUrls.has(url)) {
          existingUrls.add(url);
          mergedSubs.push(sub);
        }
      }
      return { ...s, subtitles: mergedSubs };
    }

    // For SUB servers: if this server has no subtitles, populate with available subtitles
    if (!s.subtitles || s.subtitles.length === 0) {
      return { ...s, subtitles: allAvailableSubs };
    }

    return s;
  });
};

/**
 * Builds a merged, deduplicated list of subtitle tracks across all servers.
 * Deduplicates by normalized language label — so only ONE "English" track shows
 * up even when NekoHD, AniHD, and Waves all provide their own English VTT.
 * Server priority: AniHD > NekoHD > Waves > others (prefer higher-quality sources).
 * SUB servers ALWAYS take precedence over DUB servers for dialogue tracks.
 */
export const buildAllSubtitleTracks = (list) => {
  if (!list || !list.length) return [];

  // Server priority — lower number = preferred when same language exists on multiple servers
  const getServerPriority = (serverName, isDub) => {
    const n = (serverName || '').toLowerCase();
    let base = 5;
    if (n.includes('anihd')) base = 1;
    else if (n.includes('neko')) base = 2;
    else if (n.includes('waves')) base = 3;
    else if (n.includes('anivid')) base = 4;
    // CRITICAL: DUB servers should NOT take priority over SUB servers for full-dialogue subtitles!
    if (isDub || n.includes('dub')) base += 20;
    return base;
  };

  const guessLangFromFile = (file) => {
    if (!file) return '';
    const f = file.toLowerCase();
    if (f.includes('/ar.') || f.includes('_ara') || f.includes('arabic')) return 'arabic';
    if (f.includes('/es.') || f.includes('_spa') || f.includes('spanish')) return 'spanish';
    if (f.includes('/fr.') || f.includes('_fre') || f.includes('french')) return 'french';
    if (f.includes('/de.') || f.includes('_ger') || f.includes('german')) return 'german';
    if (f.includes('/it.') || f.includes('_ita') || f.includes('italian')) return 'italian';
    if (f.includes('/pt.') || f.includes('_por') || f.includes('portuguese')) return 'portuguese';
    if (f.includes('/ru.') || f.includes('_rus') || f.includes('russian')) return 'russian';
    if (f.includes('/ja.') || f.includes('_jpn') || f.includes('japanese')) return 'japanese';
    if (f.includes('/en.') || f.includes('_eng') || f.includes('english')) return 'english';
    return '';
  };

  const isForcedTrack = (label, file) => {
    const raw = (label || '').toLowerCase();
    const f = (file || '').toLowerCase();
    return /forced/i.test(raw) || /forced[\._\-]/i.test(f);
  };

  const isSignsTrack = (label, file) => {
    const raw = (label || '').toLowerCase();
    const f = (file || '').toLowerCase();
    return /sign|song|s&s|dubtitle/i.test(raw) || /signs?[\._\-]/i.test(f);
  };

  // Normalize label → canonical language key for dedup
  const normalizeLabel = (label, file) => {
    const raw = (label || '').toLowerCase();
    const f = (file || '').toLowerCase();
    if (isSignsTrack(raw, f)) {
      return 'english (signs & songs)';
    }
    if (isForcedTrack(raw, f)) {
      return 'english (forced)';
    }
    if (!label) {
      return guessLangFromFile(file) || 'unknown';
    }
    const clean = raw
      .replace(/\s*[\(\[].*?[\)\]]/g, '') // strip (CC), [SDH], etc.
      .replace(/\s*-\s*\w+$/, '')          // strip "- SDH", "- HI" suffixes
      .trim();
    if (clean.startsWith('eng')) return 'english';
    if (clean.startsWith('ara')) return 'arabic';
    if (clean.startsWith('spa') || clean.startsWith('esp')) return 'spanish';
    if (clean.startsWith('fre') || clean.startsWith('fra')) return 'french';
    if (clean.startsWith('ger') || clean.startsWith('deu')) return 'german';
    if (clean.startsWith('ita')) return 'italian';
    if (clean.startsWith('por')) return 'portuguese';
    if (clean.startsWith('rus')) return 'russian';
    if (clean.startsWith('jpn') || clean.startsWith('jap')) return 'japanese';
    return clean || 'unknown';
  };

  // Collect all candidates grouped by normalized language key
  const byLang = {}; // { 'english': [{sub, priority, serverName}, ...] }

  for (const srv of list) {
    if (!srv.subtitles?.length) continue;
    const isDub = srv.type === 'dub' || srv.type === 'hindi' || (srv.name || '').toLowerCase().includes('dub') || (srv.name || '').toLowerCase().includes('hindi');
    const priority = getServerPriority(srv.name, isDub);

    for (const sub of srv.subtitles) {
      const url = sub.file || sub.url;
      if (!url) continue;
      const lang = normalizeLabel(sub.label, url);
      if (!byLang[lang]) byLang[lang] = [];
      byLang[lang].push({ sub: { ...sub, file: url }, priority, serverName: srv.name });
    }
  }

  // For each language, pick the single best candidate (lowest priority number)
  const tracks = [];
  let idCounter = 1000;

  // Define display order: English dialogue first, then Signs & Songs, then Forced, then alphabetical
  const langOrder = (lang) => {
    if (lang === 'english') return '0';
    if (lang === 'english (signs & songs)') return '1';
    if (lang === 'english (forced)') return '2';
    return lang;
  };
  const sortedLangs = Object.keys(byLang).sort((a, b) =>
    langOrder(a).localeCompare(langOrder(b)));

  for (const lang of sortedLangs) {
    const candidates = byLang[lang];
    // Sort by: prefer non-forced/non-signs tracks for dialogue, then server priority
    candidates.sort((a, b) => {
      const aIsForced = isForcedTrack(a.sub.label, a.sub.file) || isSignsTrack(a.sub.label, a.sub.file);
      const bIsForced = isForcedTrack(b.sub.label, b.sub.file) || isSignsTrack(b.sub.label, b.sub.file);
      if (!aIsForced && bIsForced) return -1;
      if (aIsForced && !bIsForced) return 1;
      return a.priority - b.priority;
    });

    // Deduplicate candidates that have the exact same file URL
    const seenUrls = new Set();
    const distinctCandidates = candidates.filter(c => {
      const u = (c.sub.file || '').trim();
      if (!u || seenUrls.has(u)) return false;
      seenUrls.add(u);
      return true;
    });

    if (lang === 'english') {
      // ⚡ STRICT LIMIT: Exactly TWO English dialogue options (Primary & Alternative)
      const primaryCandidate = distinctCandidates[0] || candidates[0];
      if (primaryCandidate) {
        const remaining = distinctCandidates.slice(1);
        tracks.push({
          id: idCounter++,
          label: 'English',
          file: primaryCandidate.sub.file,
          referer: primaryCandidate.sub.referer || '',
          default: true,
          serverName: primaryCandidate.serverName,
          alternatives: remaining.map(c => ({
            file: c.sub.file,
            referer: c.sub.referer || '',
            serverName: c.serverName,
            label: 'English',
          })),
        });

        if (remaining.length > 0) {
          const altCandidate = remaining[0];
          tracks.push({
            id: idCounter++,
            label: 'English (Alternative)',
            file: altCandidate.sub.file,
            referer: altCandidate.sub.referer || '',
            default: false,
            serverName: altCandidate.serverName,
            alternatives: [primaryCandidate, ...remaining.slice(1)].map(c => ({
              file: c.sub.file,
              referer: c.sub.referer || '',
              serverName: c.serverName,
              label: 'English (Alternative)',
            })),
          });
        }
      }
    } else {
      const best = distinctCandidates[0] || candidates[0];
      const sub = best.sub;
      let displayLabel = sub.label
        ? sub.label.replace(/\b\w/g, c => c.toUpperCase())
        : lang.replace(/\b\w/g, c => c.toUpperCase());
      if (lang === 'english (signs & songs)') {
        displayLabel = 'English (Signs & Songs)';
      } else if (lang === 'english (forced)') {
        displayLabel = 'English (Forced)';
      }
      tracks.push({
        id: idCounter++,
        label: displayLabel,
        file: sub.file,
        referer: sub.referer || '',
        default: false,
        serverName: best.serverName,
      });
    }
  }

  return tracks;
};

/**
 * Prepares dual subtitle tracks for download:
 * - Eng 1: Full dialogue English subtitle (originating from SUB / Japanese audio)
 * - Eng 2: Signs & Songs / CC English subtitle (originating from DUB / English audio)
 *
 * Guarantees that both tracks are preserved, labeled 'Eng 1' and 'Eng 2',
 * and passed cleanly into OfflineDownloader and AniPlayer.
 */
export const buildDualDownloadSubtitles = ({
  currentSubtitles = [],
  currentServer = null,
  allServers = [],
  cachedSubtitles = []
}) => {
  const pool = [];
  const seenUrls = new Set();

  const addTrack = (track, srcServerType = '', serverName = '') => {
    if (!track) return;
    const url = track.file || track.url || (typeof track === 'string' ? track : '');
    if (!url || typeof url !== 'string' || seenUrls.has(url)) return;
    const lblLow = `${track.label || ''} ${track.lang || ''} ${track.name || ''}`.toLowerCase();
    const urlLow = url.toLowerCase();
    if (urlLow.includes('thumbnails.vtt') || lblLow.includes('thumbnail') || lblLow.includes('sprite')) return;
    seenUrls.add(url);
    pool.push({
      ...track,
      url,
      file: url,
      referer: track.referer || currentServer?.referer || '',
      srcServerType: srcServerType || track.srcServerType || '',
      serverName: serverName || track.serverName || ''
    });
  };

  // 1. Add current server / resolved subtitles
  if (Array.isArray(currentSubtitles)) {
    for (const t of currentSubtitles) addTrack(t, currentServer?.type || 'sub', currentServer?.name);
  }
  if (currentServer?.subtitles && Array.isArray(currentServer.subtitles)) {
    for (const t of currentServer.subtitles) addTrack(t, currentServer.type || 'sub', currentServer.name);
  }

  // 2. Add subtitles from all other servers discovered for this episode
  if (Array.isArray(allServers)) {
    for (const s of allServers) {
      if (Array.isArray(s.subtitles)) {
        for (const t of s.subtitles) addTrack(t, s.type || 'sub', s.name);
      }
    }
  }

  // 3. Add cached episode subtitles
  if (Array.isArray(cachedSubtitles)) {
    for (const t of cachedSubtitles) addTrack(t, 'cached', 'Cache');
  }

  const isSignsOrDubTrack = (track) => {
    const raw = `${track.label || ''} ${track.lang || ''} ${track.name || ''}`.toLowerCase();
    const f = (track.url || track.file || '').toLowerCase();
    if (raw.includes('sign') || raw.includes('song') || raw.includes('s&s') || raw.includes('cc') || raw.includes('forced') || raw.includes('eng 2') || raw.includes('eng2')) {
      return true;
    }
    if (/signs?[\._\-]/i.test(f) || /forced[\._\-]/i.test(f)) {
      return true;
    }
    if (track.srcServerType === 'dub' && (raw.includes('sign') || raw.includes('song') || raw.includes('s&s'))) {
      return true;
    }
    return false;
  };

  const isEnglishTrack = (track) => {
    const raw = `${track.label || ''} ${track.lang || ''} ${track.name || ''}`.toLowerCase();
    const f = (track.url || track.file || '').toLowerCase();
    if (raw.includes('english') || raw.includes('eng') || raw.startsWith('en') || !raw) return true;
    if (f.includes('/en.') || f.includes('_eng') || f.includes('english')) return true;
    return false;
  };

  let eng1 = null; // Full dialogue / SUB
  let eng2 = null; // Signs & Songs / DUB / CC

  // Pass 1: Find dedicated Signs & Songs / CC / DUB track for Eng 2
  for (const t of pool) {
    if (isEnglishTrack(t) && isSignsOrDubTrack(t)) {
      eng2 = t;
      break;
    }
  }

  // Pass 2: Find dedicated Dialogue / SUB track for Eng 1 (English, not signs/songs)
  for (const t of pool) {
    if (isEnglishTrack(t) && !isSignsOrDubTrack(t)) {
      // Prefer tracks from SUB servers
      if (!eng1 || (t.srcServerType === 'sub' && eng1.srcServerType !== 'sub')) {
        eng1 = t;
      }
    }
  }

  // Pass 3: If eng2 is still null, look for a second distinct English track in pool
  if (!eng2) {
    for (const t of pool) {
      if (isEnglishTrack(t)) {
        const u = t.url || t.file;
        const u1 = eng1 ? (eng1.url || eng1.file) : null;
        if (u && u !== u1) {
          eng2 = t;
          break;
        }
      }
    }
  }

  // Pass 4: Fallback for eng1 if not found
  if (!eng1) {
    for (const t of pool) {
      if (isEnglishTrack(t)) {
        eng1 = t;
        break;
      }
    }
    if (!eng1 && pool.length > 0) {
      eng1 = pool[0];
    }
  }

  const result = [];
  if (eng1) {
    result.push({
      ...eng1,
      label: 'Eng 1',
      lang: 'Eng 1',
      rawLabel: 'Eng 1',
      subType: 'dialogue'
    });
  }
  if (eng2 && (eng2.url || eng2.file) !== (eng1?.url || eng1?.file)) {
    result.push({
      ...eng2,
      label: 'Eng 2',
      lang: 'Eng 2',
      rawLabel: 'Eng 2',
      subType: 'signs'
    });
  }

  // If other non-English languages exist (e.g. Spanish, French), append them
  for (const t of pool) {
    if (!isEnglishTrack(t)) {
      const u = t.url || t.file;
      if (u !== eng1?.url && u !== eng2?.url) {
        result.push(t);
      }
    }
  }

  return result.length > 0 ? result : (currentSubtitles || []);
};

/**
 * Normalizes video dimensions to standard consumer resolution labels.
 * Handles standard 16:9, classic 4:3, and cinematic 2.35:1 ultrawide formats
 * (e.g. 1920x816 -> 1080p, 1280x544 -> 720p, 854x360 -> 480p).
 */
export function normalizeResolutionLabel(width = 0, height = 0) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;

  // 4K (2160p)
  if (w >= 3600 || h >= 2000) return '2160p';
  // 2K / QHD (1440p)
  if (w >= 2400 || h >= 1300) return '1440p';
  // Full HD (1080p): standard 1920x1080, cinematic 1920x800-816, 4:3 1440x1080
  if (w >= 1600 || h >= 800) return '1080p';
  // HD (720p): standard 1280x720, cinematic 1280x536-544, 4:3 960x720
  if (w >= 1100 || h >= 650) return '720p';
  // SD (480p): standard 854x480, cinematic 854x360-364, 4:3 640x480
  if (w >= 700 || h >= 430) return '480p';
  // 360p: standard 640x360, cinematic 640x272, 4:3 480x360
  if (w >= 450 || h >= 240) return '360p';
  // Fallback to raw height if available
  if (h > 0) return `${h}p`;
  return '';
}

/**
 * Parses qualities from an HLS master playlist URL and its content.
 * Returns variants ordered with exact width, height, bitrate, url, and hasSeparateAudio metadata.
 */
const _masterQualitiesCache = new Map(); // masterUrl -> { list, ts }

export const parseMasterPlaylistQualities = async (masterUrl, playlistContent, referer) => {
  try {
    if (!masterUrl) return [];
    if (!playlistContent) {
      const cached = _masterQualitiesCache.get(masterUrl);
      if (cached && Date.now() - cached.ts < 15 * 60 * 1000) {
        return cached.list;
      }
    }

    const playlist = playlistContent || await fetchM3U8Playlist(masterUrl, referer || masterUrl);
    if (!playlist) return [];

    const lines = playlist.split(/\r?\n/);
    const hasSeparateAudio = lines.some((l) => {
      const t = l.trim();
      return /^#EXT-X-MEDIA:/i.test(t) && /TYPE\s*=\s*AUDIO/i.test(t) && /\bURI\s*=/i.test(t);
    });

    const byName = new Map();
    const base = masterUrl.substring(0, masterUrl.lastIndexOf('/') + 1);

    let masterQuery = '';
    try {
      const u = new URL(masterUrl);
      masterQuery = u.search;
    } catch (_) { }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (/^#EXT-X-STREAM-INF:/i.test(line)) {
        let name = '';
        let width = 0;
        let height = 0;
        let bitrate = 0;

        const resMatch = line.match(/RESOLUTION=(\d+)x(\d+)/i);
        if (resMatch) {
          width = parseInt(resMatch[1], 10) || 0;
          height = parseInt(resMatch[2], 10) || 0;
        }
        const bwMatch = line.match(/(?:^|[,:])BANDWIDTH=(\d+)/i) || line.match(/AVERAGE-BANDWIDTH=(\d+)/i);
        if (bwMatch) {
          bitrate = parseInt(bwMatch[1], 10) || 0;
        }

        const nameMatch = line.match(/NAME="?([^",\s]+)"?/i);
        const nameNumMatch = nameMatch?.[1]?.trim()?.match(/(\d{3,4})p?/i);
        const nameNum = nameNumMatch ? parseInt(nameNumMatch[1], 10) : 0;
        const isStdNameNum = [240, 360, 480, 720, 1080, 1440, 2160].includes(nameNum);
        const tierMinBps = { 480: 700_000, 720: 1_800_000, 1080: 4_000_000, 1440: 8_000_000, 2160: 15_000_000 };

        if (width > 0 || height > 0) {
          const resLabel = normalizeResolutionLabel(width, height) || (height > 0 ? `${height}p` : 'HD');
          const resNum = parseInt(resLabel, 10) || height || 0;
          // Some CDNs mislabel RESOLUTION=640x360 while NAME="480p" & BANDWIDTH>=700kbps on real 854x466 streams.
          if (isStdNameNum && nameNum > resNum && bitrate >= (tierMinBps[nameNum] || Infinity)) {
            name = `${nameNum}p`;
            height = nameNum;
            width = Math.round((nameNum * 16) / 9);
          } else {
            name = resLabel;
          }
        } else if (isStdNameNum) {
          name = `${nameNum}p`;
          height = nameNum;
        }
        if (!name && bitrate > 0) {
          const kbps = Math.round(bitrate / 1000);
          if (kbps >= 4000) { name = '1080p'; height = 1080; }
          else if (kbps >= 1800) { name = '720p'; height = 720; }
          else if (kbps >= 700) { name = '480p'; height = 480; }
          else if (kbps >= 250) { name = '360p'; height = 360; }
        }
        if (!name) name = 'HD';
        if (!height) height = parseInt(name, 10) || 0;
        if (!width && height > 0) width = Math.round((height * 16) / 9);

        let urlLine = '';
        for (let j = i + 1; j < lines.length; j++) {
          const candidate = lines[j].trim();
          if (candidate && !candidate.startsWith('#')) {
            urlLine = candidate;
            break;
          }
        }

        if (urlLine) {
          // Skip trick-play I-frame thumbnail playlists and broken <120kbps streams
          if (/iframes?|trickplay|thumbnail/i.test(urlLine) || (bitrate > 0 && bitrate < 120_000)) {
            continue;
          }
          let absoluteUrl = urlLine;
          if (!/^https?:\/\//i.test(urlLine)) {
            try {
              absoluteUrl = new URL(urlLine, masterUrl).href;
            } catch (_) {
              absoluteUrl = urlLine.startsWith('/') ? base + urlLine.slice(1) : base + urlLine;
            }
          }

          if (masterQuery && !absoluteUrl.includes('?')) {
            absoluteUrl += masterQuery;
          }

          const existing = byName.get(name);
          if (!existing || bitrate > existing.bitrate) {
            byName.set(name, {
              name,
              url: absoluteUrl,
              masterUrl,
              width,
              height,
              bitrate,
              hasSeparateAudio,
            });
          }
        }
      }
    }

    const qualities = Array.from(byName.values()).sort(
      (a, b) => (b.height - a.height) || (b.bitrate - a.bitrate)
    );
    Object.defineProperty(qualities, 'hasSeparateAudio', {
      value: hasSeparateAudio,
      enumerable: false,
      configurable: true,
    });
    if (qualities.length > 0) {
      _masterQualitiesCache.set(masterUrl, { list: qualities, ts: Date.now() });
    }
    return qualities;
  } catch (e) {
    console.error('Error parsing qualities:', e);
    return [];
  }
};

/**
 * Validates that a resolved m3u8 URL has real (non-ad) video segments.
 */
export const validateM3U8 = async (m3u8Url, referer) => {
  try {
    const AD_CDN_DOMAINS = ['doubleclick.net', 'googleads', 'adserver', 'popads'];
    const playlist = await fetchM3U8Playlist(m3u8Url, referer);
    if (!playlist || !playlist.includes('#EXTM3U')) return 0;

    let mediaPlaylist = playlist;
    if (playlist.includes('#EXT-X-STREAM-INF')) {
      const lines = playlist.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (/^#EXT-X-STREAM-INF:/i.test(lines[i].trim()) && lines[i + 1]?.trim()) {
          let varUrl = lines[i + 1].trim();
          if (!varUrl.startsWith('http')) {
            const base = m3u8Url.substring(0, m3u8Url.lastIndexOf('/') + 1);
            varUrl = base + varUrl;
            try {
              const u = new URL(m3u8Url);
              if (u.search && !varUrl.includes('?')) varUrl += u.search;
            } catch (_) { }
          }
          try { mediaPlaylist = await fetchM3U8Playlist(varUrl, referer); } catch { }
          break;
        }
      }
    }

    const segLines = mediaPlaylist.split('\n')
      .map(l => l.trim())
      .filter(l => !l.startsWith('#') && l.length > 0);

    const cleanSegs = segLines.filter(seg => !AD_CDN_DOMAINS.some(d => seg.includes(d)));
    return cleanSegs.length;
  } catch (e) {
    console.warn('[Downloads] validateM3U8 failed:', e.message);
    return -1;
  }
};

/**
 * Retrieve persisted DUB availability for an anime from localStorage (true | false | null)
 * @param {string|number} animeId
 * @returns {boolean|null}
 */
export function getStoredAnimeDubStatus(animeId) {
  if (!animeId) return null;
  try {
    const val = localStorage.getItem(`anime_has_dub_${animeId}`);
    if (val === 'true') return true;
    if (val === 'false') return false;
  } catch (_) { }
  return null;
}

/**
 * Persist DUB availability for an anime to localStorage
 * @param {string|number} animeId
 * @param {boolean} hasDub
 */
export function saveStoredAnimeDubStatus(animeId, hasDub) {
  if (!animeId || typeof hasDub !== 'boolean') return;
  _dubQuickCache.set(String(animeId), hasDub);
  try {
    localStorage.setItem(`anime_has_dub_${animeId}`, String(hasDub));
  } catch (_) { }
}

const animeEpisodeDubMapCache = new Map(); // animeId -> Map<number, boolean>

/**
 * Retrieve whether a SPECIFIC episode of an anime has English Dub.
 * @param {string|number} animeId
 * @param {number|string} episode
 * @returns {boolean|null} true if Dub available, false if Dub NOT available, null if unknown
 */
export function getEpisodeDubAvailability(animeId, episode) {
  if (!animeId || !episode) return null;
  const aid = String(animeId);
  const epNum = Number(episode);
  if (isNaN(epNum) || epNum <= 0) return null;

  // 1. Check in-memory map
  if (animeEpisodeDubMapCache.has(aid)) {
    const map = animeEpisodeDubMapCache.get(aid);
    if (map.has(epNum)) return map.get(epNum);
  }

  // 2. Check cached episode servers FIRST (authoritative ground truth)
  try {
    const rawCache = localStorage.getItem(`stream_v32_cache_${aid}-${epNum}`) || localStorage.getItem(`stream_v28_cache_${aid}-${epNum}`) || localStorage.getItem(`stream_v27_cache_${aid}-${epNum}`);
    if (rawCache) {
      const parsed = JSON.parse(rawCache);
      const srvs = parsed?.data?.servers;
      if (Array.isArray(srvs) && srvs.length > 0 && !parsed.data?.isPartial) {
        const has = srvs.some(s => s.type === 'dub' && !isHindiServer(s) && !s.name?.toLowerCase().includes('hindi'));
        setEpisodeDubAvailability(aid, epNum, has);
        return has;
      }
    }
  } catch (_) { }

  // 3. Check persistent localStorage map
  try {
    const raw = localStorage.getItem(`anime_ep_dub_map_${aid}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (typeof parsed[epNum] === 'boolean') {
        if (!animeEpisodeDubMapCache.has(aid)) animeEpisodeDubMapCache.set(aid, new Map());
        animeEpisodeDubMapCache.get(aid).set(epNum, parsed[epNum]);
        return parsed[epNum];
      }
    }
  } catch (_) { }

  return null;
}

/**
 * Store whether a SPECIFIC episode has English Dub.
 * @param {string|number} animeId
 * @param {number|string} episode
 * @param {boolean} hasDub
 */
export function setEpisodeDubAvailability(animeId, episode, hasDub) {
  if (!animeId || !episode || typeof hasDub !== 'boolean') return;
  const aid = String(animeId);
  const epNum = Number(episode);
  if (isNaN(epNum) || epNum <= 0) return;

  if (!animeEpisodeDubMapCache.has(aid)) {
    animeEpisodeDubMapCache.set(aid, new Map());
  }
  const epMap = animeEpisodeDubMapCache.get(aid);
  if (epMap.get(epNum) === hasDub) return; // No change
  epMap.set(epNum, hasDub);

  try {
    const raw = localStorage.getItem(`anime_ep_dub_map_${aid}`);
    const obj = raw ? JSON.parse(raw) : {};
    obj[epNum] = hasDub;
    localStorage.setItem(`anime_ep_dub_map_${aid}`, JSON.stringify(obj));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('anime:ep_dub_updated', { detail: { animeId: aid, episode: epNum, hasDub } }));
    }
  } catch (_) { }
}

/**
 * Parses AniKoto episode list HTML and bulk-records per-episode DUB availability.
 * AniKoto embeds `data-num="N"` and `data-dub="0"` or `data-dub="1"` for every episode.
 */
export function recordAnimeEpisodeListDubs(animeId, epsHtml) {
  if (!animeId || !epsHtml || typeof epsHtml !== 'string') return;
  const aid = String(animeId);
  if (!animeEpisodeDubMapCache.has(aid)) {
    animeEpisodeDubMapCache.set(aid, new Map());
  }
  const epMap = animeEpisodeDubMapCache.get(aid);
  let updated = false;

  const re = /data-num="(\d+)"[^>]*data-dub="([01])"|data-dub="([01])"[^>]*data-num="(\d+)"/g;
  let m;
  while ((m = re.exec(epsHtml)) !== null) {
    const epNum = Number(m[1] || m[4]);
    const dubFlag = m[2] || m[3];
    if (!isNaN(epNum) && epNum > 0 && dubFlag !== undefined) {
      const hasDub = dubFlag === '1';
      epMap.set(epNum, hasDub);
      updated = true;
    }
  }

  if (updated) {
    try {
      const raw = localStorage.getItem(`anime_ep_dub_map_${aid}`);
      const obj = raw ? JSON.parse(raw) : {};
      for (const [k, v] of epMap.entries()) {
        obj[k] = v;
      }
      localStorage.setItem(`anime_ep_dub_map_${aid}`, JSON.stringify(obj));
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('anime:ep_dub_updated', { detail: { animeId: aid } }));
      }
    } catch (_) { }
  }
}

/**
 * Check if an anime has DUB by inspecting persistent storage or cached stream servers
 * @param {object} anime
 * @param {number|string} [targetEp]
 * @returns {boolean|null}
 */
const _dubQuickCache = new Map();
let _streamCacheBasesSet = null;

function getStreamCacheBaseSet() {
  if (_streamCacheBasesSet !== null) return _streamCacheBasesSet;
  const set = new Set();
  try {
    if (typeof localStorage !== 'undefined') {
      const len = localStorage.length || 0;
      for (let i = 0; i < len; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        let rest = null;
        if (k.startsWith('stream_v32_cache_')) rest = k.slice(17);
        else if (k.startsWith('stream_v28_cache_')) rest = k.slice(17);
        else if (k.startsWith('stream_v27_cache_')) rest = k.slice(17);
        else if (k.startsWith('stream_v26_cache_')) rest = k.slice(17);
        if (rest) {
          const dash = rest.lastIndexOf('-');
          set.add(dash > 0 ? rest.slice(0, dash) : rest);
        }
      }
    }
  } catch (_) {}
  _streamCacheBasesSet = set;
  return set;
}

export function noteStreamCacheBase(animeOrKey) {
  if (!animeOrKey) return;
  const set = getStreamCacheBaseSet();
  if (typeof animeOrKey === 'object') {
    const baseKey = animeOrKey.id || animeOrKey.idMal || animeOrKey.title?.romaji;
    if (baseKey != null) set.add(String(baseKey));
    if (animeOrKey.id != null) _dubQuickCache.delete(String(animeOrKey.id));
  } else {
    set.add(String(animeOrKey));
  }
}

export function hasStreamCacheForBase(baseKey) {
  if (baseKey == null) return false;
  return getStreamCacheBaseSet().has(String(baseKey));
}

export function checkAnimeDubFromCache(anime, targetEp = 1) {
  if (!anime?.id) return null;
  const cacheId = String(anime.id);
  if (_dubQuickCache.has(cacheId)) return _dubQuickCache.get(cacheId);
  if (typeof anime._hasDub === 'boolean' && (targetEp == null || Number(targetEp) <= 1)) {
    return anime._hasDub;
  }

  const stored = getStoredAnimeDubStatus(anime.id);
  if (stored !== null) {
    _dubQuickCache.set(cacheId, stored);
    return stored;
  }

  const baseKey = anime.id || anime.idMal || anime.title?.romaji || 'unknown';
  if (!getStreamCacheBaseSet().has(String(baseKey))) {
    return null;
  }
  const eps = [Number(targetEp) || 1, 1, 2, 3];
  for (const ep of eps) {
    if (!ep || ep <= 0) continue;
    try {
      const raw = localStorage.getItem(`stream_v32_cache_${baseKey}-${ep}`) || localStorage.getItem(`stream_v28_cache_${baseKey}-${ep}`) || localStorage.getItem(`stream_v27_cache_${baseKey}-${ep}`) || localStorage.getItem(`stream_v26_cache_${baseKey}-${ep}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        const srvs = parsed?.data?.servers;
        if (Array.isArray(srvs) && srvs.length > 0) {
          const has = srvs.some(s => s.type === 'dub' || (s.name || '').toLowerCase().includes('dub'));
          saveStoredAnimeDubStatus(anime.id, has);
          _dubQuickCache.set(cacheId, has);
          return has;
        }
      }
    } catch (_) { }
  }
  _dubQuickCache.set(cacheId, null);
  return null;
}

const VERIFIED_EP_STORAGE_PREFIX = 'verified_ep_count_';

/**
 * Returns true when an anime should have its episode list verified against scraping servers.
 * Applies to all released multi-episode/non-movie anime so un-uploaded episodes are hidden everywhere.
 */
export function shouldVerifyScraperEpisodes(anime) {
  if (!anime?.id) return false;
  if (isAnimeUnreleased(anime)) return false;
  if (anime.format === 'MOVIE') return false;
  if (isExplicitHentaiAnime(anime)) return false;
  return true;
}

/**
 * Returns true when DetailScreen should briefly wait for scraper verification before
 * revealing episodes (RELEASING / HIATUS / recently finished titles where episode counts lag AniList).
 * Older completed FINISHED titles render at 0ms while still running background verification.
 */
export function shouldHoldUntilVerified(anime) {
  if (!shouldVerifyScraperEpisodes(anime)) return false;
  if (anime.status === 'RELEASING' || anime.status === 'HIATUS') return true;
  if (anime.status === 'FINISHED') {
    const endY = Number(anime.endDate?.year);
    if (endY) {
      const endM = Number(anime.endDate?.month) || 1;
      const endD = Number(anime.endDate?.day) || 28;
      const endMs = new Date(endY, endM - 1, endD).getTime();
      if (Number.isFinite(endMs) && Date.now() - endMs <= 60 * 86_400_000) {
        return true;
      }
    } else if (!anime.episodes || anime.episodes <= 26) {
      const stY = Number(anime.startDate?.year);
      if (!stY) return true;
      const stM = Number(anime.startDate?.month) || 1;
      const stD = Number(anime.startDate?.day) || 1;
      const stMs = new Date(stY, stM - 1, stD).getTime();
      if (!Number.isFinite(stMs) || Date.now() - stMs <= 150 * 86_400_000) {
        return true;
      }
    }
  }
  return false;
}

export function readCachedVerifiedEpCount(anilistId, maxAgeMs = null, allowStaleLagging = false) {
  if (!anilistId) return null;
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(`${VERIFIED_EP_STORAGE_PREFIX}${anilistId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.count !== 'number' || !parsed.confident) return null;
    const age = Date.now() - Number(parsed.checkedAt || 0);
    const defaultTtl = Number(parsed.ttlMs) > 0 ? Number(parsed.ttlMs) : 15 * 60 * 1000;
    const baseTtl = maxAgeMs != null ? maxAgeMs : defaultTtl;
    const effectiveTtl = allowStaleLagging
      ? baseTtl
      : (parsed.count === 0 ? Math.min(baseTtl, 3 * 60 * 1000)
        : (parsed.lagging ? Math.min(baseTtl, 5 * 60 * 1000) : baseTtl));
    if (!Number.isFinite(age) || age > effectiveTtl) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeCachedVerifiedEpCount(anilistId, entry) {
  if (!anilistId || !entry || typeof entry !== 'object') return;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(`${VERIFIED_EP_STORAGE_PREFIX}${anilistId}`, JSON.stringify(entry));
    }
  } catch {}
}

/**
 * Computes playable episode count: caps official AniList aired count against
 * scraper-verified episode availability when confident, while preserving already-downloaded episodes.
 */
export function computeEffectiveEpisodeCount({ anime, officialAired = 0, verifiedState = null, downloadedMaxEp = 0 }) {
  if (!anime) return Math.max(0, downloadedMaxEp || 0);
  if (isAnimeUnreleased(anime)) return Math.max(0, downloadedMaxEp || 0);

  const safeOfficial = Math.max(0, Number(officialAired) || 0);
  if (verifiedState?.confident && typeof verifiedState.count === 'number') {
    const capped = safeOfficial > 0 ? Math.min(safeOfficial, verifiedState.count) : verifiedState.count;
    return Math.max(0, capped, Number(downloadedMaxEp) || 0);
  }
  return Math.max(safeOfficial || Number(anime.episodes) || 0, Number(downloadedMaxEp) || 0);
}

/**
 * Lightweight synchronous card helper: returns verified playable episode count when cached
 * (caps planned/aired AniList episode counts across Home, History, and My List cards).
 */
export function getVerifiedDisplayEpisodeCount(anime, maxAgeMs = 12 * 60 * 60 * 1000) {
  if (!anime?.id) return anime?.episodes || null;
  if (isAnimeUnreleased(anime)) return null;
  const official = getAiredEpisodeCount(anime) || Number(anime.episodes) || 0;
  if (isExplicitHentaiAnime(anime)) return official > 0 ? official : (anime.episodes || null);
  const cached = readCachedVerifiedEpCount(anime.id, maxAgeMs, true);
  if (cached?.confident && typeof cached.count === 'number') {
    if (cached.count <= 0) return official > 0 ? 0 : null;
    return official > 0 ? Math.min(official, cached.count) : cached.count;
  }
  return official > 0 ? official : (anime.episodes || null);
}

export function stampAnimeDubFlags(items) {
  if (!Array.isArray(items) || items.length === 0) return items;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || typeof item !== 'object' || !item.id) continue;
    if (typeof item._hasDub === 'boolean') continue;
    try {
      if (!Object.isFrozen(item)) {
        item._hasDub = checkAnimeDubFromCache(item, 1) === true;
      }
    } catch (_) {}
  }
  return items;
}

/**
 * Synchronously reads verified SUB/DUB availability hints for a specific episode
 * from the cached static catalog / Worker response (`verified_ep_count_<id>`).
 */
export function getEpisodeSubDubHints(animeId, episode) {
  const unknown = { known: false, hasSub: null, hasDub: null, subOnly: false, dubOnly: false };
  if (!animeId || !episode) return unknown;
  const epNum = Number(episode);
  if (!Number.isFinite(epNum) || epNum <= 0) return unknown;
  try {
    if (typeof localStorage === 'undefined') return unknown;
    const raw = localStorage.getItem(`${VERIFIED_EP_STORAGE_PREFIX}${animeId}`);
    if (!raw) return unknown;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return unknown;

    const subEps = Array.isArray(parsed.subEpisodes) ? parsed.subEpisodes : null;
    const dubEps = Array.isArray(parsed.dubEpisodes) ? parsed.dubEpisodes : null;
    const hasSubList = Boolean(subEps && subEps.length > 0);
    const hasDubList = Boolean(dubEps && dubEps.length > 0);
    let hasSub = null;
    let hasDub = null;

    if (hasSubList || hasDubList) {
      hasSub = hasSubList ? subEps.includes(epNum) : false;
      hasDub = hasDubList ? dubEps.includes(epNum) : false;
    } else {
      const subMax = typeof parsed.subMaxEp === 'number' ? parsed.subMaxEp : null;
      const dubMax = typeof parsed.dubMaxEp === 'number' ? parsed.dubMaxEp : null;
      if ((subMax != null && subMax > 0) || (dubMax != null && dubMax > 0)) {
        hasSub = subMax != null && subMax > 0 ? epNum <= subMax : false;
        hasDub = dubMax != null && dubMax > 0 ? epNum <= dubMax : false;
      }
    }

    if (hasSub === null && hasDub === null) return unknown;
    return {
      known: true,
      hasSub,
      hasDub,
      subOnly: hasSub === true && hasDub === false,
      dubOnly: hasSub === false && hasDub === true,
    };
  } catch {
    return unknown;
  }
}
