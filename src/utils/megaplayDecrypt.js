import CryptoJS from 'crypto-js';
import { getAniPlayNative } from './nativeHttp';

/**
 * MegaPlay / MegaCloud / Norami / Shiora / Mikora Stream Decryptor & CDN Token Signer
 *
 * Prefers off-JS-thread Android native cipher/HMAC (via AniPlayNative) with automatic
 * pure-JS CryptoJS fallback so AES-256-CBC decryption and HMAC-SHA256 signing stay fast and lock-free.
 */

function wordArrayToBase64Url(wordArray) {
  return CryptoJS.enc.Base64.stringify(wordArray)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function padAsciiToWordArray(str, targetBytes) {
  const bytes = new Uint8Array(targetBytes);
  const src = String(str);
  for (let i = 0; i < Math.min(src.length, targetBytes); i++) {
    bytes[i] = src.charCodeAt(i) & 0xff;
  }
  const words = [];
  for (let i = 0; i < bytes.length; i += 4) {
    words.push(
      ((bytes[i] || 0) << 24) |
      ((bytes[i + 1] || 0) << 16) |
      ((bytes[i + 2] || 0) << 8) |
      (bytes[i + 3] || 0)
    );
  }
  return CryptoJS.lib.WordArray.create(words, targetBytes);
}

/**
 * Decrypts the "enc" string from MegaPlay getSources response using AES-256-CBC.
 * Returns parsed JSON object: { file: "https://..." }
 */
export async function decryptMegaPlayEnc(encStr) {
  if (!encStr || typeof encStr !== 'string') return null;

  try {
    const native = getAniPlayNative();
    if (typeof native?.decryptMegaPlay === 'function') {
      const nativeJson = await native.decryptMegaPlay(encStr);
      if (typeof nativeJson === 'string' && nativeJson.length > 0) {
        return JSON.parse(nativeJson);
      }
    }

    const keyStr = 'i?LMTAx0Q6,:}50U';
    const ivStr = "W0;27ToaUpl_P%'c";

    const key = padAsciiToWordArray(keyStr, 32);
    const iv = padAsciiToWordArray(ivStr, 16);

    let b64 = String(encStr).replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';

    const cipherParams = CryptoJS.lib.CipherParams.create({
      ciphertext: CryptoJS.enc.Base64.parse(b64),
    });

    const decrypted = CryptoJS.AES.decrypt(cipherParams, key, {
      iv,
      mode: CryptoJS.mode.CBC,
      padding: CryptoJS.pad.Pkcs7,
    });

    const decryptedText = decrypted.toString(CryptoJS.enc.Utf8);
    if (!decryptedText) return null;
    return JSON.parse(decryptedText);
  } catch (err) {
    console.warn('[MegaPlayDecrypt] Decryption failed:', err?.message || err);
    return null;
  }
}

/**
 * Generates an HMAC-SHA256 CDN token and appends it to the m3u8 URL.
 * Required by CDNs like fetch.nexabloom.top to allow access to master playlists and segments.
 */
export async function signMegaPlayCdnToken(m3u8Url) {
  if (!m3u8Url || typeof m3u8Url !== 'string') return m3u8Url;
  if (/[?&]token=/.test(m3u8Url)) return m3u8Url;

  const match = m3u8Url.match(/\/([a-f0-9]{32})\/([a-f0-9]{32})\//i);
  if (!match) return m3u8Url;

  try {
    const native = getAniPlayNative();
    if (typeof native?.signMegaPlayToken === 'function') {
      const nativeSigned = await native.signMegaPlayToken(m3u8Url);
      if (typeof nativeSigned === 'string' && nativeSigned.length > 0) {
        return nativeSigned;
      }
    }

    const cdnSecret = 'MpCdnT0k3n!9f2K#xQ7vL5mR8wN1pY4s';
    const pathKey = match[1].toLowerCase() + '/' + match[2].toLowerCase();
    const expiry = Math.floor(Date.now() / 1000) + 7200;
    const payloadStr = `${expiry}|${pathKey}`;

    const payloadWords = CryptoJS.enc.Utf8.parse(payloadStr);
    const sigWords = CryptoJS.HmacSHA256(payloadStr, cdnSecret);

    const token = `${wordArrayToBase64Url(payloadWords)}.${wordArrayToBase64Url(sigWords)}`;
    const sep = m3u8Url.includes('?') ? '&' : '?';
    return `${m3u8Url}${sep}token=${encodeURIComponent(token)}`;
  } catch (err) {
    console.warn('[MegaPlayDecrypt] Token generation failed:', err?.message || err);
    return m3u8Url;
  }
}

/**
 * Universal resolver: takes any /stream/getSources JSON response,
 * extracts and decrypts the stream file if needed, and signs the CDN token.
 */
export async function resolveMegaPlayStream(sourcesJson) {
  if (!sourcesJson || typeof sourcesJson !== 'object') return null;

  let rawFile = sourcesJson.file ||
    sourcesJson.url ||
    sourcesJson.stream ||
    sourcesJson.link ||
    sourcesJson.sources?.file ||
    sourcesJson.sources?.url ||
    (Array.isArray(sourcesJson.sources) ? (sourcesJson.sources[0]?.file || sourcesJson.sources[0]?.url || (typeof sourcesJson.sources[0] === 'string' ? sourcesJson.sources[0] : null)) : null);

  if (!rawFile && (sourcesJson.enc || sourcesJson.encrypted)) {
    const decrypted = await decryptMegaPlayEnc(sourcesJson.enc || sourcesJson.encrypted);
    if (decrypted) {
      rawFile = decrypted.file || decrypted.url || decrypted.stream || (Array.isArray(decrypted.sources) ? decrypted.sources[0]?.file : null);
    }
  }

  if (rawFile && typeof rawFile === 'string' && (rawFile.includes('.m3u8') || rawFile.includes('.mp4') || rawFile.startsWith('http'))) {
    return await signMegaPlayCdnToken(rawFile);
  }

  return null;
}
