import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  ActivityIndicator,
} from 'react-native';
import { Heart, MessageSquare, Send, CornerDownRight } from 'lucide-react-native';
import {
  fetchCloudComments,
  postCloudComment,
  toggleCommentLike,
  fetchUserLikedCommentIds,
  supabase,
} from '../../api/supabase.js';
import { useThemeApp, useAuthApp, useCommentLikes } from '../../context/AppContext.jsx';
import { SpringPressable, FloatingCircleButton } from '../MotionPrimitives.jsx';
import { PremiumButton, PremiumPill } from '../PremiumUI.jsx';
import AniPlayLogo from '../AniPlayLogo.jsx';
import OfficialDevBadge from '../OfficialDevBadge.jsx';
import { getThemePalette, hexToRgba, FONTS, TYPE } from '../../constants/theme.js';
import { isOfficialDevUser, resolveCommentDisplayName } from '../../utils/officialIdentity.js';

function formatRelTime(iso) {
  if (!iso) return '';
  const sec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 60) return 'just now';
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86400)}d ago`;
}

export default function CommentSection({ animeId, episode = 0 }) {
  const { isDarkMode, accentColor, showToast } = useThemeApp();
  const { user } = useAuthApp();
  const { isCommentLiked, toggleLikedComment } = useCommentLikes();
  const theme = getThemePalette(isDarkMode, accentColor);

  const [comments, setComments] = useState([]);
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [posting, setPosting] = useState(false);
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState(null);
  const [cloudLikes, setCloudLikes] = useState({});

  const loadComments = useCallback(async (offset = 0) => {
    if (!animeId || !supabase) {
      setLoading(false);
      setLoadingMore(false);
      return;
    }
    if (offset > 0) setLoadingMore(true);
    try {
      const { data, count } = await fetchCloudComments(animeId, offset);
      setComments(prev => {
        if (offset === 0) return data;
        const seen = new Set(prev.map(c => c.id));
        return [...prev, ...(data || []).filter(c => c && !seen.has(c.id))];
      });
      setTotalCount(count || data.length);
      const ids = (data || []).map(c => c.id);
      if (ids.length > 0) {
        const likedSet = await fetchUserLikedCommentIds(ids).catch(() => new Set());
        if (likedSet instanceof Set) {
          const next = {};
          likedSet.forEach(id => { next[id] = true; });
          setCloudLikes(prev => ({ ...prev, ...next }));
        }
      }
    } catch (_) {
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [animeId]);

  useEffect(() => {
    setText('');
    setReplyTo(null);
    setComments([]);
    setLoading(true);
    loadComments(0);
  }, [animeId, loadComments]);

  const handlePost = async () => {
    const body = text.trim();
    if (!body) return;
    if (!supabase) {
      showToast('Comments require cloud connection');
      return;
    }
    setPosting(true);
    try {
      let localProfile = null;
      try {
        localProfile = JSON.parse(localStorage.getItem('aniplay_local_profile') || '{}');
      } catch (_) {}
      const username = resolveCommentDisplayName(user, localProfile);
      const inserted = await postCloudComment(animeId, username, body, replyTo?.id || null, episode);
      setText('');
      setReplyTo(null);
      if (Array.isArray(inserted) && inserted[0]) {
        setComments(prev => [inserted[0], ...prev]);
        setTotalCount(c => c + 1);
      } else {
        loadComments(0);
      }
      showToast('Comment posted');
    } catch (err) {
      showToast(err?.message || 'Failed to post comment');
    } finally {
      setPosting(false);
    }
  };

  const handleLike = async (comment) => {
    const currentlyLiked = Boolean(cloudLikes[comment.id] ?? isCommentLiked(comment.id));
    const nextLiked = !currentlyLiked;
    setCloudLikes(prev => ({ ...prev, [comment.id]: nextLiked }));
    toggleLikedComment(comment.id);
    setComments(prev =>
      prev.map(c =>
        c.id === comment.id
          ? { ...c, likes_count: Math.max(0, (c.likes_count || 0) + (nextLiked ? 1 : -1)) }
          : c
      )
    );
    try {
      await toggleCommentLike(comment.id, nextLiked);
    } catch (_) {
      setCloudLikes(prev => ({ ...prev, [comment.id]: currentlyLiked }));
      toggleLikedComment(comment.id);
      setComments(prev =>
        prev.map(c =>
          c.id === comment.id
            ? { ...c, likes_count: Math.max(0, (c.likes_count || 0) + (currentlyLiked ? 1 : -1)) }
            : c
        )
      );
      showToast('Could not update like');
    }
  };

  const topLevel = comments.filter(c => !c.parent_id);
  const repliesByParent = {};
  comments.filter(c => c.parent_id).forEach(c => {
    if (!repliesByParent[c.parent_id]) repliesByParent[c.parent_id] = [];
    repliesByParent[c.parent_id].push(c);
  });

  const renderComment = (item, isReply = false) => {
    const liked = Boolean(cloudLikes[item.id] ?? isCommentLiked(item.id));
    const isDevAuthor = isOfficialDevUser(item?.user_id);
    return (
      <View
        key={item.id}
        style={[
          styles.commentCard,
          {
            backgroundColor: isReply ? theme.surfaceElevated : theme.bgCard,
            borderColor: isDevAuthor ? hexToRgba('#a855f7', 0.48) : theme.border,
            marginLeft: isReply ? 22 : 0,
          },
        ]}
      >
        <View style={styles.cHeader}>
          <View style={styles.cAuthorRow}>
            {isDevAuthor ? (
              <AniPlayLogo size={24} style={styles.devAvatarLogo} />
            ) : (
              <View style={[styles.avatar, { backgroundColor: accentColor }]}>
                <Text style={styles.avatarChar}>{(item.username || 'A').charAt(0).toUpperCase()}</Text>
              </View>
            )}
            <Text style={[styles.username, { color: theme.textPrimary, flexShrink: 1 }]} numberOfLines={1}>
              {item.username || 'Anonymous'}
            </Text>
            {isDevAuthor ? <OfficialDevBadge size="sm" /> : null}
          </View>
          <Text style={[styles.timeText, { color: theme.textTertiary }]}>{formatRelTime(item.created_at)}</Text>
        </View>

        <Text style={[styles.content, { color: theme.textSecondary }]}>{item.content}</Text>

        <View style={styles.cActions}>
          <SpringPressable
            scaleTo={0.96}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            style={styles.actionBtn}
            onPress={() => handleLike(item)}
          >
            <Heart size={13} color={liked ? accentColor : theme.textTertiary} fill={liked ? accentColor : 'transparent'} />
            <Text style={[TYPE.numeric, TYPE.label, { color: liked ? accentColor : theme.textTertiary }]}>
              {item.likes_count || 0}
            </Text>
          </SpringPressable>
          {!isReply ? (
            <SpringPressable
              scaleTo={0.96}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              style={styles.actionBtn}
              onPress={() => setReplyTo(item)}
            >
              <CornerDownRight size={13} color={theme.textTertiary} />
              <Text style={[TYPE.label, { color: theme.textTertiary }]}>Reply</Text>
            </SpringPressable>
          ) : null}
        </View>
      </View>
    );
  };

  return (
    <View style={styles.container}>
      <Text style={[styles.heading, { color: theme.textPrimary }]}>
        Discussion <Text style={[TYPE.numeric, { color: theme.textTertiary }]}>({totalCount})</Text>
      </Text>

      {replyTo ? (
        <View style={[styles.replyBanner, { backgroundColor: hexToRgba(accentColor, 0.08), borderColor: hexToRgba(accentColor, 0.4) }]}>
          <Text style={[TYPE.label, { color: theme.textSecondary, flex: 1 }]} numberOfLines={1}>
            Replying to <Text style={{ color: accentColor, fontFamily: FONTS.sansBold }}>{replyTo.username}</Text>
          </Text>
          <PremiumPill
            label="Cancel"
            active
            variant="soft"
            size="sm"
            tintColor={theme.danger}
            isDarkMode={isDarkMode}
            accentColor={accentColor}
            onPress={() => setReplyTo(null)}
          />
        </View>
      ) : null}

      <View style={[styles.inputRow, { backgroundColor: theme.bgCard, borderColor: theme.borderActive }]}>
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder={replyTo ? 'Write a reply...' : 'Share your thoughts...'}
          placeholderTextColor={theme.textTertiary}
          multiline
          style={[styles.input, { color: theme.textPrimary }]}
        />
        <FloatingCircleButton
          isDarkMode={isDarkMode}
          size={36}
          active={Boolean(text.trim())}
          accentColor={accentColor}
          accessibilityLabel="Post comment"
          onPress={() => {
            if (!posting && text.trim()) handlePost();
          }}
          style={!text.trim() ? { opacity: 0.45 } : undefined}
        >
          {posting ? <ActivityIndicator size="small" color="#fff" /> : <Send size={15} color={text.trim() ? theme.onAccent : theme.textSecondary} />}
        </FloatingCircleButton>
      </View>

      {loading ? (
        <ActivityIndicator style={{ paddingVertical: 24 }} color={accentColor} />
      ) : topLevel.length === 0 ? (
        <View style={styles.empty}>
          <MessageSquare size={28} color={theme.textTertiary} />
          <Text style={[TYPE.bodyCompact, { color: theme.textSecondary }]}>No comments yet. Start the discussion!</Text>
        </View>
      ) : (
        <View style={{ gap: 10 }}>
          {topLevel.map(c => (
            <View key={c.id} style={{ gap: 8 }}>
              {renderComment(c, false)}
              {(repliesByParent[c.id] || []).map(r => renderComment(r, true))}
            </View>
          ))}
          {comments.length < totalCount ? (
            <PremiumButton
              title={`Load more comments (${totalCount - comments.length} left)`}
              variant="subtle"
              pill
              size="sm"
              fullWidth
              loading={loadingMore}
              isDarkMode={isDarkMode}
              accentColor={accentColor}
              onPress={() => loadComments(comments.length)}
            />
          ) : null}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 12 },
  heading: { ...TYPE.sectionTitle, fontSize: 16 },
  replyBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 10,
    borderWidth: 1,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    padding: 8,
    paddingLeft: 12,
    borderRadius: 14,
    borderWidth: 1,
    gap: 8,
  },
  input: { ...TYPE.body, flex: 1, minHeight: 36, maxHeight: 96, lineHeight: 19 },
  empty: { alignItems: 'center', paddingVertical: 28, gap: 8 },
  commentCard: { borderRadius: 14, borderWidth: 1, padding: 12, gap: 7 },
  cHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  cAuthorRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 },
  avatar: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  devAvatarLogo: { borderWidth: 1, borderColor: 'rgba(255,255,255,0.26)' },
  avatarChar: { fontFamily: FONTS.displayBold, color: '#fff', fontSize: 11 },
  username: { ...TYPE.rowTitle, fontSize: 13 },
  timeText: { ...TYPE.meta, fontSize: 11 },
  content: { ...TYPE.body, fontSize: 13, lineHeight: 19.5 },
  cActions: { flexDirection: 'row', gap: 16, marginTop: 2 },
  actionBtn: { flexDirection: 'row', alignItems: 'center', gap: 5 },
});
