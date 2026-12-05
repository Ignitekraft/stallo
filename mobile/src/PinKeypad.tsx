import React, { useEffect, useRef, useState } from 'react';
import { Image, Modal, Pressable, StyleSheet, useColorScheme, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppIcon as Ionicons } from './AppIcon';
import { colors } from './theme';
import { AppText as Text } from './Typography';
import { friendlyErrorMessage } from './errorHandling';

type PinMode = 'setup' | 'verify' | 'change';
type PinStage = 'current' | 'new' | 'confirm';

type PinKeypadProps = {
  mode: PinMode;
  title: string;
  description?: string;
  pinLength?: 4 | 6;
  confirmNewPin?: boolean;
  variant?: 'screen' | 'modal';
  visible?: boolean;
  onVerify: (pin: string) => Promise<boolean>;
  onSet: (pin: string, currentPin?: string) => Promise<void>;
  onComplete: () => void;
  onCancel?: () => void;
  onForgot?: () => void;
};

export function PinKeypad({
  mode,
  title,
  description,
  pinLength = 6,
  confirmNewPin = true,
  variant = 'screen',
  visible = true,
  onVerify,
  onSet,
  onComplete,
  onCancel,
  onForgot,
}: PinKeypadProps) {
  const isDark = useColorScheme() === 'dark';
  const pinBrandSource = isDark
    ? require('../assets/stallo-brand-wide.png')
    : require('../assets/stallo-pin-light-wide.png');
  const [stage, setStage] = useState<PinStage>(mode === 'setup' ? 'new' : 'current');
  const [digits, setDigits] = useState('');
  const [firstPin, setFirstPin] = useState('');
  const [currentPin, setCurrentPin] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const active = useRef(true);
  const submissionInProgress = useRef(false);

  useEffect(() => {
    active.current = true;
    submissionInProgress.current = false;
    setStage(mode === 'setup' ? 'new' : 'current');
    setDigits('');
    setFirstPin('');
    setCurrentPin('');
    setError('');
    setSubmitting(false);
    return () => { active.current = false; };
  }, [confirmNewPin, mode, pinLength, visible]);

  const stageTitle = stage === 'current'
    ? mode === 'verify' ? title : 'Enter current PIN'
    : stage === 'confirm' ? 'Confirm new PIN' : mode === 'setup' ? title : 'Create new PIN';
  const stageDescription = stage === 'current'
    ? description
    : stage === 'confirm'
      ? `Enter the same ${pinLength} digits again.`
      : `Choose a ${pinLength}-digit PIN you can remember.`;

  const submitDigits = async (value: string) => {
    if (value.length !== pinLength || submissionInProgress.current) return;
    submissionInProgress.current = true;
    setSubmitting(true);
    setError('');
    try {
      if (stage === 'current') {
        const valid = await onVerify(value);
        if (!active.current) return;
        if (!valid) {
          setDigits('');
          setError('That PIN is incorrect. Try again.');
          return;
        }
        setCurrentPin(value);
        if (mode === 'change') {
          setStage('new');
          setDigits('');
        } else {
          onComplete();
        }
        return;
      }

      if (stage === 'new') {
        if (!confirmNewPin) {
          await onSet(value, currentPin || undefined);
          if (active.current) onComplete();
          return;
        }
        setFirstPin(value);
        setStage('confirm');
        setDigits('');
        return;
      }

      if (value !== firstPin) {
        setDigits('');
        setFirstPin('');
        setStage('new');
        setError('PINs did not match. Choose your new PIN again.');
        return;
      }
      await onSet(value, currentPin || undefined);
      if (active.current) onComplete();
    } catch (caught) {
      if (active.current) {
        setDigits('');
        const message = caught instanceof Error ? caught.message : '';
        setError(message === 'invalid_transaction_pin'
          ? 'That transaction PIN is incorrect or temporarily locked.'
          : friendlyErrorMessage(caught, 'Could not save your PIN. Try again.'));
      }
    } finally {
      if (active.current) {
        submissionInProgress.current = false;
        setSubmitting(false);
      }
    }
  };

  const pressDigit = (digit: string) => {
    if (submitting || digits.length >= pinLength) return;
    const next = digits + digit;
    setDigits(next);
    setError('');
    if (next.length === pinLength) void submitDigits(next);
  };

  const content = (
    <View style={[styles.panel, variant === 'screen' && styles.screenPanel]}>
      {variant === 'screen' ? (
        <View style={styles.screenBrand}>
          <Image source={pinBrandSource} style={styles.pinBrandLogo} resizeMode="contain" />
        </View>
      ) : (
        <View style={styles.modalBrand}>
          <Image source={pinBrandSource} style={styles.pinBrandLogo} resizeMode="contain" />
        </View>
      )}
      <View style={styles.heading}>
        {variant === 'modal' && onCancel ? (
          <Pressable onPress={onCancel} accessibilityRole="button" accessibilityLabel="Close PIN keypad" style={styles.close}>
            <Ionicons name="close" size={22} color={colors.muted} />
          </Pressable>
        ) : null}
        <Text style={styles.title}>{stageTitle}</Text>
        <Text style={styles.description}>{stageDescription ?? `Enter your ${pinLength}-digit PIN.`}</Text>
      </View>
      <View accessibilityLabel={`${digits.length} of ${pinLength} digits entered`} style={styles.dots}>
        {Array.from({ length: pinLength }, (_, index) => (
          <View key={index} style={[styles.dot, index < digits.length && styles.dotFilled]} />
        ))}
      </View>
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : <View style={styles.errorSpace} />}
      <View style={styles.keypad}>
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'delete'].map((key, index) => (
          key ? (
            <Pressable
              key={key}
              accessibilityRole="button"
              accessibilityLabel={key === 'delete' ? 'Delete last digit' : key}
              disabled={submitting}
              onPress={() => key === 'delete' ? setDigits((value) => value.slice(0, -1)) : pressDigit(key)}
              style={[styles.key, submitting && styles.keyDisabled]}
            >
              {key === 'delete' ? <Ionicons name="backspace-outline" size={23} color={colors.text} /> : <Text style={styles.keyText}>{key}</Text>}
            </Pressable>
          ) : <View key={`empty-${index}`} style={styles.key} />
        ))}
      </View>
      {submitting ? <Text style={styles.saving}>Securing PIN…</Text> : null}
      {onForgot ? (
        <Pressable onPress={onForgot} style={styles.forgot}>
          <Text style={styles.forgotText}>Forgot PIN? Sign out to reset it.</Text>
        </Pressable>
      ) : null}
    </View>
  );

  if (variant === 'modal') {
    return (
      <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
        <View style={styles.backdrop}>{content}</View>
      </Modal>
    );
  }
  return <SafeAreaView style={styles.screen}>{content}</SafeAreaView>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background, justifyContent: 'center', padding: 22 },
  screenPanel: { width: '100%', maxWidth: 420, alignSelf: 'center', borderRadius: 28, borderColor: colors.primaryTint, padding: 24 },
  screenBrand: { alignItems: 'center', justifyContent: 'center', marginBottom: 18 },
  modalBrand: { alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  pinBrandLogo: { width: 220, height: 82 },
  backdrop: { flex: 1, justifyContent: 'center', padding: 20, backgroundColor: colors.veil },
  panel: { backgroundColor: colors.card, borderRadius: 24, borderWidth: 1, borderColor: colors.border, padding: 22 },
  heading: { alignItems: 'center', marginBottom: 24 },
  close: { position: 'absolute', right: 0, top: -4, width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  title: { color: colors.text, fontSize: 20, fontWeight: '700', textAlign: 'center' },
  description: { color: colors.muted, fontSize: 13, lineHeight: 19, textAlign: 'center', marginTop: 7 },
  dots: { flexDirection: 'row', justifyContent: 'center', gap: 14, marginBottom: 14 },
  dot: { width: 13, height: 13, borderRadius: 7, borderWidth: 1.5, borderColor: colors.border },
  dotFilled: { backgroundColor: colors.primary, borderColor: colors.primary },
  error: { color: colors.danger, textAlign: 'center', minHeight: 34, fontSize: 12, paddingTop: 8 },
  errorSpace: { height: 34 },
  keypad: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', alignSelf: 'center', width: '100%', maxWidth: 324, columnGap: 5, rowGap: 5 },
  key: { width: '30%', height: 58, alignItems: 'center', justifyContent: 'center', borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.backgroundSecondary },
  keyDisabled: { opacity: 0.6 },
  keyText: { color: colors.text, fontSize: 25, fontWeight: '500' },
  saving: { textAlign: 'center', color: colors.muted, fontSize: 12, marginTop: 10 },
  forgot: { alignItems: 'center', paddingTop: 18 },
  forgotText: { color: colors.primaryForeground, fontSize: 12, fontWeight: '600' },
});
