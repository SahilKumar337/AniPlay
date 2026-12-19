import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { AlertTriangle } from 'lucide-react-native';
import { FastPopupModal, FrostedModalSurface } from './MotionPrimitives.jsx';
import { PremiumButton } from './PremiumUI.jsx';
import { RADIUS, TYPE, getThemePalette, hexToRgba } from '../constants/theme.js';

function ConfirmActionModal({
  visible,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = true,
  isDarkMode = true,
  accentColor = '#6C63FF',
  onCancel,
  onConfirm,
}) {
  const theme = getThemePalette(isDarkMode, accentColor);
  const iconTint = destructive ? theme.danger : accentColor;
  const iconBg = destructive ? theme.dangerDim : hexToRgba(accentColor, 0.14);

  return (
    <FastPopupModal
      visible={visible}
      onRequestClose={onCancel}
      backdropColor={isDarkMode ? 'rgba(0,0,0,0.44)' : 'rgba(15,23,42,0.28)'}
    >
      <FrostedModalSurface
        variant="popup"
        isDarkMode={isDarkMode}
        accentColor={destructive ? theme.danger : accentColor}
        borderRadius={RADIUS.lg}
        blurRadius={24}
        style={styles.cardWrap}
        innerStyle={styles.card}
      >
        <View
          style={[
            styles.iconCircle,
            { backgroundColor: iconBg, borderWidth: 1, borderColor: hexToRgba(iconTint, 0.34) },
          ]}
        >
          <AlertTriangle size={18} color={iconTint} />
        </View>
        <Text style={[styles.title, { color: theme.textPrimary }]}>{title}</Text>
        {message ? (
          <Text style={[styles.message, { color: theme.textSecondary }]}>{message}</Text>
        ) : null}

        <View style={styles.actions}>
          <PremiumButton
            title={cancelLabel}
            variant="secondary"
            size="sm"
            isDarkMode={isDarkMode}
            accentColor={accentColor}
            accessibilityLabel={cancelLabel}
            onPress={() => onCancel?.()}
            style={styles.actionBtn}
          />

          <PremiumButton
            title={confirmLabel}
            variant={destructive ? 'danger' : 'primary'}
            size="sm"
            isDarkMode={isDarkMode}
            accentColor={accentColor}
            hapticType="medium"
            accessibilityLabel={confirmLabel}
            onPress={() => onConfirm?.()}
            style={styles.actionBtn}
          />
        </View>
      </FrostedModalSurface>
    </FastPopupModal>
  );
}

export default React.memo(ConfirmActionModal);

const styles = StyleSheet.create({
  cardWrap: {
    width: '100%',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.38,
    shadowRadius: 20,
    elevation: 12,
  },
  card: {
    width: '100%',
    padding: 15,
    alignItems: 'center',
  },
  iconCircle: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 9,
  },
  title: {
    ...TYPE.modalTitle,
    fontSize: 15.5,
    textAlign: 'center',
    marginBottom: 4,
  },
  message: {
    ...TYPE.bodyCompact,
    fontSize: 12.5,
    lineHeight: 17,
    textAlign: 'center',
    marginBottom: 14,
  },
  actions: {
    width: '100%',
    flexDirection: 'row',
    gap: 8,
  },
  actionBtn: {
    flex: 1,
  },
});
