import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { ShieldCheck } from 'lucide-react-native';
import { FONTS } from '../constants/theme.js';

/**
 * High-contrast verified developer badge pill rendered inline beside display names
 * in ProfileScreen and CommentSection only when verified by immutable user_id.
 */
export default function OfficialDevBadge({ size = 'sm', style }) {
  const isCompact = size === 'sm';

  return (
    <LinearGradient
      colors={['#7c3aed', '#c026d3']}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      accessibilityLabel="Verified AniPlay Developer"
      style={[
        styles.pill,
        isCompact ? styles.pillSm : styles.pillMd,
        style,
      ]}
    >
      <View style={styles.inner}>
        <ShieldCheck size={isCompact ? 10 : 12} color="#ffffff" strokeWidth={2.4} />
        <Text style={[styles.label, isCompact ? styles.labelSm : styles.labelMd]}>DEV</Text>
      </View>
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  pill: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.28)',
    alignSelf: 'center',
  },
  pillSm: {
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  pillMd: {
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  inner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  label: {
    color: '#ffffff',
    fontFamily: FONTS.displayExtraBold,
    letterSpacing: 0.6,
  },
  labelSm: {
    fontSize: 9,
    lineHeight: 11,
  },
  labelMd: {
    fontSize: 10.5,
    lineHeight: 13,
  },
});
