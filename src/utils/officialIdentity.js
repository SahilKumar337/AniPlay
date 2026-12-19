/**
 * Immutable developer identity checks bound strictly to verified Supabase Auth user IDs.
 * Cannot be spoofed by copying display names, nicknames, or avatar preset strings.
 */
export const OFFICIAL_DEV_USER_IDS = new Set([
  '763dd998-ff66-4a0c-a0d9-856825356c4e',
]);

export const BRAND_AVATAR_PRESET = 'aniplay-brand';

/**
 * Returns true only when the given Supabase user_id belongs to a verified AniPlay developer account.
 */
export function isOfficialDevUser(userId) {
  if (!userId || typeof userId !== 'string') return false;
  return OFFICIAL_DEV_USER_IDS.has(userId.trim().toLowerCase());
}

/**
 * Returns true only when an account explicitly selects the official AniPlay mark preset
 * AND passes verified developer identity verification.
 */
export function isBrandLogoAvatar(avatarValue, userId) {
  return isOfficialDevUser(userId) && avatarValue === BRAND_AVATAR_PRESET;
}

/**
 * Resolves the display username stored when posting a comment.
 * Verified developer accounts publish under their profile name ("Aniplay DEV") rather than email prefix.
 */
export function resolveCommentDisplayName(user, localProfile = null) {
  const nick = (localProfile?.nickname || localProfile?.username || '').trim();
  if (isOfficialDevUser(user?.id)) {
    return nick && nick !== 'Anime Fan' ? nick : 'Aniplay DEV';
  }
  const emailHandle = user?.email ? String(user.email).split('@')[0].trim() : '';
  return emailHandle || nick || 'Anime Fan';
}
