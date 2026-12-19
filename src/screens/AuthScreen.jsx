import React, { useEffect, useState, useRef, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  BackHandler,
} from 'react-native';
import { ArrowLeft, AlertCircle, CheckCircle2, Eye, EyeOff, KeyRound, MailCheck } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation, useRoute } from '@react-navigation/native';
import {
  supabase,
  cloudSignIn,
  cloudSignUp,
  cloudResetPassword,
  cloudVerifyRecoveryOtp,
  cloudUpdatePassword,
} from '../api/supabase.js';
import { useThemeApp, useAuthApp } from '../context/AppContext.jsx';
import AniPlayLogo from '../components/AniPlayLogo.jsx';
import {
  SpringPressable,
  FloatingCircleButton,
  SlidingSegmentedPill,
  NativeMotionView,
  closeTopFastModal,
} from '../components/MotionPrimitives.jsx';
import { PremiumButton, PremiumPill } from '../components/PremiumUI.jsx';
import { getThemePalette, RADIUS, hexToRgba, TYPE } from '../constants/theme.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function AuthScreen() {
  const navigation = useNavigation();
  const route = useRoute();
  const insets = useSafeAreaInsets();
  const { isDarkMode, showToast } = useThemeApp();
  const { setUser, syncWithCloud } = useAuthApp();
  // Lock Auth screen accent to AniPlay trademark primary across Dark & Light modes
  const accentColor = '#6C63FF';
  const theme = useMemo(() => getThemePalette(isDarkMode, accentColor), [isDarkMode]);
  const isFirstLaunch = Boolean(route?.params?.isFirstLaunch);
  const initialMode = route?.params?.initialMode;

  const passwordInputRef = useRef(null);
  const confirmInputRef = useRef(null);
  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);

  const dismissAuth = () => {
    try { localStorage.setItem('aniplay_first_launch_v2', '1'); } catch (_) {}
    if (navigation.canGoBack()) {
      navigation.goBack();
    } else {
      navigation.reset({ index: 0, routes: [{ name: 'MainTabs' }] });
    }
  };

  // Modes: 'login' | 'signup' | 'forgot' | 'recovery'
  const [mode, setMode] = useState(initialMode === 'recovery' ? 'recovery' : 'login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [resetSent, setResetSent] = useState(false);
  const [showCodeStep, setShowCodeStep] = useState(false);
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [infoMsg, setInfoMsg] = useState('');

  useEffect(() => {
    if (route?.params?.initialMode === 'recovery') {
      setMode('recovery');
      setPassword('');
      setConfirmPassword('');
      setErrorMsg('');
      setInfoMsg('Enter your new password below.');
    }
  }, [route?.params?.initialMode]);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (typeof navigation?.isFocused === 'function' && !navigation.isFocused()) return false;
      if (closeTopFastModal()) return true;
      if (mode === 'forgot' || mode === 'recovery') {
        setMode('login');
        setPassword('');
        setConfirmPassword('');
        setErrorMsg('');
        setInfoMsg('');
        setResetSent(false);
        setShowCodeStep(false);
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [mode]);

  const switchMode = (nextMode) => {
    setMode(nextMode);
    setPassword('');
    setConfirmPassword('');
    setErrorMsg('');
    setInfoMsg('');
    if (nextMode === 'login' || nextMode === 'signup') {
      setResetSent(false);
      setShowCodeStep(false);
    }
  };

  const handleSubmit = async () => {
    setErrorMsg('');
    setInfoMsg('');
    if (!supabase) {
      setErrorMsg('Cloud sync is not configured in this build.');
      return;
    }

    if (mode === 'forgot') {
      const cleanEmail = email.trim();
      if (!EMAIL_RE.test(cleanEmail)) {
        setErrorMsg('Please enter a valid email address.');
        return;
      }
      setLoading(true);
      try {
        if (showCodeStep && resetCode.trim()) {
          const data = await cloudVerifyRecoveryOtp(cleanEmail, resetCode.trim());
          if (!mountedRef.current) return;
          if (data?.user) setUser(data.user);
          setMode('recovery');
          setPassword('');
          setConfirmPassword('');
          setInfoMsg('Code verified! Choose a new password.');
        } else {
          await cloudResetPassword(cleanEmail);
          if (!mountedRef.current) return;
          setResetSent(true);
          setInfoMsg('Password reset email sent! Check your inbox for the reset link or recovery code.');
        }
      } catch (err) {
        if (mountedRef.current) setErrorMsg(err?.message || 'Could not process password reset.');
      } finally {
        if (mountedRef.current) setLoading(false);
      }
      return;
    }

    if (mode === 'recovery') {
      if (!password || password.length < 6) {
        setErrorMsg('Password must be at least 6 characters.');
        return;
      }
      if (password !== confirmPassword) {
        setErrorMsg('Passwords do not match.');
        return;
      }
      setLoading(true);
      try {
        const data = await cloudUpdatePassword(password);
        if (!mountedRef.current) return;
        if (data?.user) setUser(data.user);
        await syncWithCloud(true).catch(() => {});
        if (!mountedRef.current) return;
        showToast('Password updated! Welcome back.');
        dismissAuth();
      } catch (err) {
        if (mountedRef.current) setErrorMsg(err?.message || 'Failed to update password.');
      } finally {
        if (mountedRef.current) setLoading(false);
      }
      return;
    }

    const cleanEmail = email.trim();
    if (!EMAIL_RE.test(cleanEmail)) {
      setErrorMsg('Please enter a valid email address.');
      return;
    }
    if (!password || password.length < 6) {
      setErrorMsg('Password must be at least 6 characters.');
      return;
    }
    if (mode === 'signup' && password !== confirmPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      if (mode === 'signup') {
        const data = await cloudSignUp(cleanEmail, password);
        if (!mountedRef.current) return;
        if (data?.user && !data?.session) {
          setInfoMsg('Verification link sent! Confirm your email, then sign in.');
          showToast('Verification link sent to your email!');
          switchMode('login');
        } else if (data?.user) {
          setUser(data.user);
          await syncWithCloud(true).catch(() => {});
          if (!mountedRef.current) return;
          showToast('Account created & synced!');
          dismissAuth();
        }
      } else {
        const data = await cloudSignIn(cleanEmail, password);
        if (!mountedRef.current) return;
        if (data?.user) {
          setUser(data.user);
          await syncWithCloud(true).catch(() => {});
          if (!mountedRef.current) return;
          showToast('Signed in & synced!');
          dismissAuth();
        }
      }
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err?.message || 'Authentication failed');
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  };

  const isAuthTabMode = mode === 'login' || mode === 'signup';
  const needsConfirmPass = mode === 'signup' || mode === 'recovery';

  const titleText =
    mode === 'forgot'
      ? 'Reset Password'
      : mode === 'recovery'
      ? 'Set New Password'
      : mode === 'login'
      ? (isFirstLaunch ? 'Welcome to AniPlay' : 'Welcome Back')
      : 'Create AniPlay Account';

  const subText =
    mode === 'forgot'
      ? 'Enter the email linked to your account to receive a password reset link or code.'
      : mode === 'recovery'
      ? 'Create a strong new password (at least 6 characters) for your AniPlay account.'
      : 'Sync your watchlist, favorites, watch progress, and preferences across devices.';

  return (
    <KeyboardAvoidingView
      style={[styles.container, { backgroundColor: theme.bgDeep }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={[styles.header, { paddingTop: Math.max(insets.top, 20) + 8 }]}>
        <FloatingCircleButton
          isDarkMode={isDarkMode}
          size={36}
          accessibilityLabel={mode === 'forgot' || mode === 'recovery' ? 'Back to sign in' : 'Go back'}
          onPress={() => {
            if (mode === 'forgot' || mode === 'recovery') {
              switchMode('login');
            } else {
              dismissAuth();
            }
          }}
        >
          <ArrowLeft size={19} color={theme.textPrimary} />
        </FloatingCircleButton>

        {isFirstLaunch && isAuthTabMode ? (
          <PremiumPill
            label="Skip"
            active={false}
            size="sm"
            isDarkMode={isDarkMode}
            accentColor={accentColor}
            accessibilityLabel="Skip sign in"
            onPress={dismissAuth}
          />
        ) : null}
      </View>

      <ScrollView
        contentContainerStyle={[styles.body, { paddingBottom: Math.max(insets.bottom, 36) + 24 }]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
      >
        <View style={{ gap: 14 }}>
          <View style={styles.logoFrame}>
            <AniPlayLogo size={64} />
          </View>

          <Text style={[styles.title, { color: theme.textPrimary }]}>{titleText}</Text>
          <Text style={[styles.sub, { color: theme.textSecondary }]}>{subText}</Text>

          {isAuthTabMode ? (
            <SlidingSegmentedPill
              options={[
                { key: 'login', label: 'Sign In' },
                { key: 'signup', label: 'Sign Up' },
              ]}
              activeKey={mode}
              onSelect={switchMode}
              accentColor={accentColor}
              theme={theme}
            />
          ) : null}
        </View>

        {errorMsg ? (
          <NativeMotionView visible appear transitionMode="fadeUp" style={[styles.errorBox, { borderColor: hexToRgba(theme.danger, 0.4) }]}>
            <AlertCircle size={16} color={theme.danger} />
            <Text style={[styles.errorText, { color: theme.danger }]}>{errorMsg}</Text>
          </NativeMotionView>
        ) : null}

        {infoMsg ? (
          <NativeMotionView visible appear transitionMode="fadeUp" style={[styles.infoBox, { backgroundColor: theme.successDim, borderColor: hexToRgba(theme.success, 0.4) }]}>
            <CheckCircle2 size={16} color={theme.success} />
            <Text style={[styles.infoText, { color: theme.success }]}>{infoMsg}</Text>
          </NativeMotionView>
        ) : null}

        <View style={styles.form}>
          {mode !== 'recovery' ? (
            <TextInput
              value={email}
              onChangeText={setEmail}
              placeholder="Email address"
              placeholderTextColor={theme.textTertiary}
              keyboardType="email-address"
              autoComplete="email"
              autoCapitalize="none"
              returnKeyType={mode === 'forgot' ? 'done' : 'next'}
              onSubmitEditing={() => {
                if (mode === 'forgot') handleSubmit();
                else passwordInputRef.current?.focus();
              }}
              style={[styles.input, { backgroundColor: theme.bgCard, color: theme.textPrimary, borderColor: theme.border }]}
            />
          ) : null}

          {mode !== 'forgot' ? (
            <View style={[styles.passRow, { backgroundColor: theme.bgCard, borderColor: theme.border }]}>
              <TextInput
                ref={passwordInputRef}
                value={password}
                onChangeText={setPassword}
                placeholder={mode === 'recovery' ? 'New password' : 'Password'}
                placeholderTextColor={theme.textTertiary}
                secureTextEntry={!showPass}
                autoCapitalize="none"
                returnKeyType={needsConfirmPass ? 'next' : 'done'}
                onSubmitEditing={() => {
                  if (needsConfirmPass) confirmInputRef.current?.focus();
                  else handleSubmit();
                }}
                style={[styles.passInput, { color: theme.textPrimary }]}
              />
              <SpringPressable
                scaleTo={0.9}
                accessibilityRole="button"
                accessibilityLabel={showPass ? 'Hide password' : 'Show password'}
                onPress={() => setShowPass((s) => !s)}
                style={{ padding: 6 }}
              >
                {showPass ? <EyeOff size={18} color={theme.textSecondary} /> : <Eye size={18} color={theme.textSecondary} />}
              </SpringPressable>
            </View>
          ) : null}

          {needsConfirmPass ? (
            <View style={[styles.passRow, { backgroundColor: theme.bgCard, borderColor: theme.border }]}>
              <TextInput
                ref={confirmInputRef}
                value={confirmPassword}
                onChangeText={setConfirmPassword}
                placeholder={mode === 'recovery' ? 'Confirm new password' : 'Confirm password'}
                placeholderTextColor={theme.textTertiary}
                secureTextEntry={!showPass}
                autoCapitalize="none"
                returnKeyType="done"
                onSubmitEditing={handleSubmit}
                style={[styles.passInput, { color: theme.textPrimary }]}
              />
            </View>
          ) : null}

          {mode === 'forgot' && (resetSent || showCodeStep) ? (
            <View style={{ gap: 10 }}>
              <PremiumButton
                title={showCodeStep ? 'Hide Verification Code Input' : 'Have a 6-digit reset code from email?'}
                variant="subtle"
                size="sm"
                fullWidth
                isDarkMode={isDarkMode}
                accentColor={accentColor}
                leftIcon={<KeyRound size={15} color={isDarkMode ? theme.accentLight : theme.accentDeep} />}
                onPress={() => setShowCodeStep((s) => !s)}
              />
              {showCodeStep ? (
                <TextInput
                  value={resetCode}
                  onChangeText={setResetCode}
                  placeholder="Enter recovery code from email"
                  placeholderTextColor={theme.textTertiary}
                  keyboardType="number-pad"
                  autoCapitalize="none"
                  returnKeyType="done"
                  onSubmitEditing={handleSubmit}
                  style={[styles.input, { backgroundColor: theme.bgCard, color: theme.textPrimary, borderColor: theme.border }]}
                />
              ) : null}
            </View>
          ) : null}

          {mode === 'login' ? (
            <SpringPressable
              scrollFriendly
              scaleTo={0.94}
              onPress={() => switchMode('forgot')}
              style={styles.forgotLinkWrap}
            >
              <Text style={[styles.forgotLinkText, { color: accentColor }]}>Forgot Password?</Text>
            </SpringPressable>
          ) : null}

          <PremiumButton
            title={
              mode === 'forgot'
                ? (showCodeStep && resetCode.trim() ? 'Verify Code & Continue' : resetSent ? 'Resend Reset Email' : 'Send Reset Link')
                : mode === 'recovery'
                ? 'Update Password'
                : mode === 'login'
                ? 'Sign In & Sync'
                : 'Create Account'
            }
            variant="primary"
            pill
            size="lg"
            fullWidth
            loading={loading}
            isDarkMode={isDarkMode}
            accentColor={accentColor}
            onPress={handleSubmit}
            style={{ marginTop: 6 }}
          />

          {mode === 'forgot' ? (
            <PremiumButton
              title="Back to Sign In"
              variant="ghost"
              pill
              size="md"
              fullWidth
              isDarkMode={isDarkMode}
              accentColor={accentColor}
              leftIcon={<MailCheck size={15} color={theme.textSecondary} />}
              onPress={() => switchMode('login')}
            />
          ) : null}

          {isFirstLaunch && isAuthTabMode ? (
            <PremiumButton
              title="Continue as Guest"
              variant="ghost"
              pill
              size="md"
              fullWidth
              isDarkMode={isDarkMode}
              accentColor={accentColor}
              onPress={dismissAuth}
            />
          ) : null}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    paddingHorizontal: 16,
    paddingBottom: 6,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  skipPill: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: RADIUS.pill,
    borderWidth: 1,
  },
  skipText: { ...TYPE.buttonCompact, fontSize: 13 },
  body: { padding: 22, paddingTop: 12, gap: 14 },
  logoFrame: {
    width: 64,
    height: 64,
    borderRadius: 20,
    overflow: 'hidden',
  },
  title: { ...TYPE.heroDisplay, fontSize: 24, lineHeight: 29 },
  sub: { ...TYPE.body, lineHeight: 21 },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(239,68,68,0.12)',
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
  },
  errorText: { ...TYPE.bodyCompact, flex: 1, fontSize: 13 },
  infoBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
  },
  infoText: { ...TYPE.bodyCompact, flex: 1, fontSize: 13 },
  form: { gap: 12, marginTop: 4 },
  input: { ...TYPE.body, height: 50, borderRadius: 14, borderWidth: 1, paddingHorizontal: 14, fontSize: 14.5 },
  passRow: { height: 50, borderRadius: 14, borderWidth: 1, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center' },
  passInput: { ...TYPE.body, flex: 1, fontSize: 14.5 },
  forgotLinkWrap: {
    alignSelf: 'flex-end',
    paddingVertical: 2,
    paddingHorizontal: 4,
  },
  forgotLinkText: {
    ...TYPE.buttonCompact,
    fontSize: 13,
  },
  codeToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  submitBtn: { height: 50, borderRadius: RADIUS.pill, alignItems: 'center', justifyContent: 'center', marginTop: 6 },
  submitText: { ...TYPE.button, color: '#fff', fontSize: 15 },
  guestBtn: { height: 42, alignItems: 'center', justifyContent: 'center', marginTop: 2 },
  guestText: { ...TYPE.buttonCompact, fontSize: 13.5 },
});
