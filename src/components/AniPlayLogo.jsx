import React from 'react';
import { StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Path } from 'react-native-svg';

/**
 * Signature AniPlay Brand Mark:
 * Purple-to-magenta gradient rounded squircle with a crisp centered white rounded Play triangle.
 */
export default function AniPlayLogo({ size = 32, style }) {
  const radius = Math.round(size * 0.31);
  const iconSize = Math.round(size * 0.50);

  return (
    <LinearGradient
      colors={['#6C63FF', '#9B44F0', '#FF25C5']}
      locations={[0, 0.48, 1]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={[
        styles.squircle,
        {
          width: size,
          height: size,
          borderRadius: radius,
        },
        style,
      ]}
    >
      <Svg width={iconSize} height={iconSize} viewBox="0 0 24 24">
        <Path
          d="M7.8 4.45C6.8 3.87 5.5 4.59 5.5 5.75V18.25C5.5 19.41 6.8 20.13 7.8 19.55L18.75 13.3C19.75 12.73 19.75 11.27 18.75 10.7L7.8 4.45Z"
          fill="#FFFFFF"
        />
      </Svg>
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  squircle: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
});
