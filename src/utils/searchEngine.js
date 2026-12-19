/**
 * AniLab Fused Search Engine (4-Layer Matching Algorithm)
 * ════════════════════════════════════════════════════════════════
 *
 * Implements a weighted 4-layer fuzzy matching algorithm:
 *   - Layer 1: Alias / Synonym Matching (35% weight)
 *   - Layer 2: Sørensen–Dice N-gram/Trigram overlap (25% weight)
 *   - Layer 3: Levenshtein Edit Distance Typo-tolerance (20% weight)
 *   - Layer 4: Term Frequency / TF-IDF for description/genres (20% weight)
 */

import { cppComputeTextBatchScores } from './cppEngine.js';

// Popular anime alias/acronym dictionary
const ALIASES = {
  'fma': ['fullmetal alchemist', 'fullmetal alchemist: brotherhood', 'hagane no renkinjutsushi'],
  'fmab': ['fullmetal alchemist: brotherhood', 'fullmetal alchemist'],
  'aot': ['attack on titan', 'shingeki no kyojin'],
  'jjk': ['jujutsu kaisen'],
  'mha': ['my hero academia', 'boku no hero academia'],
  'ds': ['demon slayer', 'kimetsu no yaiba'],
  'hxh': ['hunter x hunter'],
  'op': ['one piece'],
  'sao': ['sword art online'],
  'tg': ['tokyo ghoul'],
  'narto': ['naruto', 'naruto shippuden'],
  'titan': ['attack on titan', 'shingeki no kyojin'],
  'slime isekai': ['that time i got reincarnated as a slime', 'tensei shitara slime datta ken'],
  'haram': ['harem'],
};

// ── Layer 2 Helpers: Sørensen-Dice Trigrams ──────────────────────
function getTrigrams(str) {
  const s = str.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (s.length < 3) {
    // Fallback to bigrams or single characters if too short
    const grams = [];
    for (let i = 0; i < s.length - 1; i++) grams.push(s.slice(i, i + 2));
    return grams.length ? grams : s.split('');
  }
  const trigrams = [];
  for (let i = 0; i < s.length - 2; i++) {
    trigrams.push(s.slice(i, i + 3));
  }
  return trigrams;
}

function diceCoefficient(str1, str2) {
  const t1 = getTrigrams(str1);
  const t2 = getTrigrams(str2);
  if (!t1.length || !t2.length) return 0;
  
  const s1 = new Set(t1);
  let intersection = 0;
  for (const tri of t2) {
    if (s1.has(tri)) intersection++;
  }
  return (2 * intersection) / (t1.length + t2.length);
}

// ── Layer 3 Helpers: Levenshtein Distance ─────────────────────────
// High-performance single-pass Levenshtein with O(min(N,M)) memory and zero 2D array allocations
function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  // If length difference is greater than 3, typo distance cannot be an acceptable match
  if (Math.abs(a.length - b.length) > 3) return 4;

  let s1 = a;
  let s2 = b;
  if (s1.length > s2.length) {
    s1 = b;
    s2 = a;
  }

  const len1 = s1.length;
  const len2 = s2.length;
  let v0 = new Int32Array(len1 + 1);
  let v1 = new Int32Array(len1 + 1);

  for (let i = 0; i <= len1; i++) v0[i] = i;

  for (let i = 0; i < len2; i++) {
    v1[0] = i + 1;
    const s2Char = s2.charCodeAt(i);
    for (let j = 0; j < len1; j++) {
      const cost = s1.charCodeAt(j) === s2Char ? 0 : 1;
      v1[j + 1] = Math.min(v1[j] + 1, v0[j + 1] + 1, v0[j] + cost);
    }
    const tmp = v0;
    v0 = v1;
    v1 = tmp;
  }
  return v0[len1];
}

function levenshteinSimilarity(str1, str2) {
  const s1 = str1.toLowerCase().replace(/[^a-z0-9]/g, '');
  const s2 = str2.toLowerCase().replace(/[^a-z0-9]/g, '');
  const maxLen = Math.max(s1.length, s2.length);
  if (maxLen === 0) return 1.0;
  const dist = levenshtein(s1, s2);
  return (maxLen - dist) / maxLen;
}

// Word-level typo matching
function wordLevenshteinSimilarity(query, target) {
  const qWords = query.toLowerCase().split(/\s+/).filter(Boolean);
  const tWords = target.toLowerCase().split(/\s+/).filter(Boolean);
  if (!qWords.length || !tWords.length) return 0;

  let totalSim = 0;
  for (const qw of qWords) {
    let maxWordSim = 0;
    for (const tw of tWords) {
      const sim = levenshteinSimilarity(qw, tw);
      if (sim > maxWordSim) maxWordSim = sim;
    }
    totalSim += maxWordSim;
  }
  return totalSim / qWords.length;
}

// ── Score calculation per layer ───────────────────────────────────

function getAliasScore(query, anime) {
  const q = query.toLowerCase().trim();
  const titles = [
    anime.title?.english,
    anime.title?.romaji,
    anime.title?.native,
    ...(anime.synonyms || [])
  ].filter(Boolean).map(t => t.toLowerCase());

  // Check direct alias dictionary mappings
  const mapped = ALIASES[q];
  if (mapped) {
    for (const m of mapped) {
      for (const t of titles) {
        if (t.includes(m) || m.includes(t)) return 1.0;
      }
    }
  }

  // Check exact matches or abbreviation matches
  for (const t of titles) {
    if (t === q) return 1.0;
    
    // Check abbreviation (e.g. "aot" matching "attack on titan")
    const abbr = t.split(/\s+/).map(w => w[0]).join('').replace(/[^a-z0-9]/g, '');
    if (abbr === q && q.length >= 2) return 1.0;

    // Substring match with length ratio penalty
    if (t.includes(q)) {
      return q.length / t.length;
    }
  }

  return 0.0;
}

function getTrigramScore(query, anime) {
  const titles = [
    anime.title?.english,
    anime.title?.romaji
  ].filter(Boolean);
  
  let maxDice = 0;
  for (const t of titles) {
    const dice = diceCoefficient(query, t);
    if (dice > maxDice) maxDice = dice;
  }
  return maxDice;
}

function getLevenshteinScore(query, anime) {
  const titles = [
    anime.title?.english,
    anime.title?.romaji
  ].filter(Boolean);

  let maxLev = 0;
  for (const t of titles) {
    // 1. Full string similarity
    const fullSim = levenshteinSimilarity(query, t);
    // 2. Word-level similarity (handles typos on individual words)
    const wordSim = wordLevenshteinSimilarity(query, t);
    const score = Math.max(fullSim, wordSim);
    if (score > maxLev) maxLev = score;
  }
  return maxLev;
}

function getTfidfScore(query, anime) {
  const qWords = query.toLowerCase().split(/\s+/).filter(w => w.length > 1);
  if (!qWords.length) return 0.0;

  const desc = (anime.description || '').toLowerCase().replace(/<[^>]+>/g, ' ');
  const genres = (anime.genres || []).map(g => g.toLowerCase());
  
  let score = 0;
  let matches = 0;

  for (const w of qWords) {
    let wordScore = 0;
    
    // Match in genres (high importance)
    if (genres.some(g => g.includes(w))) {
      wordScore += 2.0;
      matches++;
    }
    
    // Match in description (zero-allocation count loop)
    if (desc.includes(w)) {
      let occurrences = 0;
      let pos = 0;
      while ((pos = desc.indexOf(w, pos)) !== -1) {
        occurrences++;
        pos += w.length;
        if (occurrences >= 3) break;
      }
      wordScore += Math.min(occurrences * 0.5, 1.5);
      matches++;
    }

    score += wordScore;
  }

  // Normalize by query words count
  return Math.min(score / (qWords.length * 1.5), 1.0);
}

// ── Unified ranking engine entry point ─────────────────────────────

export function getFusedScore(query, anime) {
  if (!query || !query.trim()) return 0.0;

  const s1 = getAliasScore(query, anime);       // Layer 1 (35%)
  const s2 = getTrigramScore(query, anime);     // Layer 2 (25%)
  const s3 = getLevenshteinScore(query, anime); // Layer 3 (20%)
  const s4 = getTfidfScore(query, anime);       // Layer 4 (20%)

  const totalScore = (s1 * 0.35) + (s2 * 0.25) + (s3 * 0.20) + (s4 * 0.20);
  
  return totalScore;
}

/**
 * Ranks and filters an array of anime objects based on the 4-layer matching score.
 */
export function searchAndRankAnime(query, animes) {
  if (!query || !query.trim() || !Array.isArray(animes) || animes.length === 0) return animes;

  // Batch-evaluate Layers 2 & 3 (Sørensen-Dice + Levenshtein) in native C++ JSI when mounted
  const batchTitles = [];
  const titleSpan = new Array(animes.length);
  for (let i = 0; i < animes.length; i++) {
    const a = animes[i];
    const start = batchTitles.length;
    if (a?.title?.english) batchTitles.push(String(a.title.english));
    if (a?.title?.romaji) batchTitles.push(String(a.title.romaji));
    titleSpan[i] = [start, batchTitles.length];
  }

  const cppScores = batchTitles.length > 0 ? cppComputeTextBatchScores(query, batchTitles) : null;

  const scored = new Array(animes.length);
  for (let i = 0; i < animes.length; i++) {
    const anime = animes[i];
    let score;
    if (cppScores) {
      const [start, end] = titleSpan[i];
      let maxDice = 0;
      let maxLev = 0;
      for (let idx = start; idx < end; idx++) {
        const d = cppScores[idx * 2];
        const l = cppScores[idx * 2 + 1];
        if (d > maxDice) maxDice = d;
        if (l > maxLev) maxLev = l;
      }
      const s1 = getAliasScore(query, anime);
      const s4 = getTfidfScore(query, anime);
      score = (s1 * 0.35) + (maxDice * 0.25) + (maxLev * 0.20) + (s4 * 0.20);
    } else {
      score = getFusedScore(query, anime);
    }
    scored[i] = { anime, score };
  }

  // Filter out completely unrelated anime, keep only those with non-zero match scores
  const filtered = scored.filter(item => item.score > 0.05);

  if (filtered.length === 0 && animes.length > 0) {
    return animes; // Never wipe out valid API search results
  }

  // Sort by score descending (best matches first)
  filtered.sort((a, b) => b.score - a.score);

  return filtered.map(item => item.anime);
}
