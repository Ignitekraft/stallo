import React, { useEffect, useRef, useState } from 'react';
import { Alert, Animated, Modal, Pressable, StyleSheet, View } from 'react-native';
import { AppIcon as Ionicons } from './AppIcon';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import ViewShot from 'react-native-view-shot';
import { colors, useIconTileColors } from './theme';
import { AppText as Text } from './Typography';
import { friendlyErrorMessage } from './errorHandling';

export type TransactionReceiptStatus = 'SUCCEEDED' | 'PROCESSING' | 'PENDING' | 'FAILED' | 'DEBT';

export type TransactionReceipt = {
  businessName: string;
  title: string;
  amount: string;
  reference: string;
  date: string;
  kind?: 'purchase';
  status?: TransactionReceiptStatus;
  recipient?: string;
  network?: string;
  details?: string;
  paymentMethod?: string;
  source?: string;
  emailNotice?: string;
};

type Props = {
  receipt: TransactionReceipt | null;
  onClose: () => void;
};

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character] ?? character);
}

function statusLabel(status: TransactionReceiptStatus) {
  if (status === 'SUCCEEDED') return 'TRANSACTION SUCCESSFUL';
  if (status === 'FAILED') return 'TRANSACTION FAILED';
  if (status === 'PENDING') return 'TRANSACTION PENDING';
  if (status === 'DEBT') return 'CREDIT SALE · OUTSTANDING';
  return 'TRANSACTION PROCESSING';
}

function statusHeading(status: TransactionReceiptStatus) {
  if (status === 'SUCCEEDED') return 'Transaction successful';
  if (status === 'FAILED') return 'Transaction failed';
  if (status === 'PENDING') return 'Transaction pending';
  if (status === 'DEBT') return 'Credit sale recorded';
  return 'Transaction processing';
}

function statusHexColor(status: TransactionReceiptStatus) {
  if (status === 'SUCCEEDED') return '#00FEE0';
  if (status === 'FAILED') return '#DC4545';
  return '#B7791F';
}

function statusIcon(status: TransactionReceiptStatus) {
  if (status === 'SUCCEEDED') return 'checkmark';
  if (status === 'FAILED') return 'close';
  return 'time-outline';
}

function receiptHtml(receipt: TransactionReceipt) {
  const status = receipt.status ?? 'SUCCEEDED';
  const thankYou = receipt.kind === 'purchase' ? 'Thank you for your purchase' : 'Thank you for your transaction';
  const rows = [
    [receipt.kind === 'purchase' ? 'Purchase' : 'Service', receipt.title],
    ...(receipt.network ? [['Network', receipt.network]] : []),
    ...(receipt.recipient ? [['Recipient', receipt.recipient]] : []),
    ...(receipt.details ? [['Details', receipt.details]] : []),
    ...(receipt.paymentMethod ? [['Payment method', receipt.paymentMethod]] : []),
    ...(receipt.source ? [['Sale source', receipt.source]] : []),
    ['Reference', receipt.reference],
    ['Date', receipt.date],
  ];
  return `<!doctype html>
    <html><head><meta charset="utf-8"><style>
      @page { margin: 28px; }
      * { box-sizing: border-box; }
      body { margin: 0; padding: 18px; color: #101010; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
      .receipt { overflow: hidden; border: 1px solid #E4E9EF; border-radius: 20px; }
      .brand { display: flex; align-items: center; gap: 12px; padding: 22px; color: #062A26; background: #00FEE0; border-bottom: 3px solid #062A26; }
      .mark { width: 38px; height: 38px; border: 1px solid #062A26; border-radius: 12px; text-align: center; line-height: 38px; color: #00FEE0; background: #062A26; font-size: 19px; font-weight: 700; }
      .brand-name { font-size: 19px; font-weight: 700; }
      .brand-label { margin-top: 3px; color: #062A26; font-size: 9px; font-weight: 700; letter-spacing: 1.5px; }
      .body { padding: 24px; }
      .status { display: inline-block; color: #00FEE0; font-size: 11px; font-weight: 700; letter-spacing: 1px; }
      .amount { margin: 8px 0 20px; color: #101010; font-size: 32px; font-weight: 700; }
      .row { display: flex; justify-content: space-between; gap: 20px; padding: 11px 0; border-top: 1px solid #E4E9EF; font-size: 12px; }
      .label { color: #758397; }
      .value { max-width: 62%; text-align: right; font-weight: 600; overflow-wrap: anywhere; }
      .footer { margin-top: 18px; color: #758397; font-size: 10px; text-align: center; }
      .from { margin-top: 5px; color: #758397; font-size: 10px; font-weight: 600; text-align: center; }
    </style></head><body>
      <div class="receipt">
        <div class="brand"><div class="mark">D</div><div><div class="brand-name">Stallo</div><div class="brand-label">PAYMENT RECEIPT</div></div></div>
        <div class="body">
          <div class="status" style="color:${statusHexColor(status)}">${statusLabel(status)}</div>
          <div class="amount">${escapeHtml(receipt.amount)}</div>
          ${rows.map(([label, value]) => `<div class="row"><span class="label">${escapeHtml(label)}</span><span class="value">${escapeHtml(value)}</span></div>`).join('')}
          <div class="footer">${escapeHtml(thankYou)}</div>
          <div class="from">From ${escapeHtml(receipt.businessName)}</div>
        </div>
      </div>
    </body></html>`;
}

export function TransactionSuccessModal({ receipt, onClose }: Props) {
  const iconTileColors = useIconTileColors();
  const receiptView = useRef<ViewShot | null>(null);
  const [sharing, setSharing] = useState<'pdf' | 'image' | null>(null);
  const opacity = useRef(new Animated.Value(0)).current;
  const scale = useRef(new Animated.Value(0.94)).current;
  const status = receipt?.status ?? 'SUCCEEDED';
  const statusColor = status === 'SUCCEEDED' ? colors.success : status === 'FAILED' ? colors.danger : colors.warning;

  useEffect(() => {
    if (!receipt) {
      opacity.setValue(0);
      scale.setValue(0.94);
      return;
    }

    const animation = Animated.parallel([
      Animated.timing(opacity, { toValue: 1, duration: 180, useNativeDriver: true }),
      Animated.spring(scale, { toValue: 1, useNativeDriver: true, speed: 18, bounciness: 7 }),
    ]);
    animation.start();
    return () => animation.stop();
  }, [opacity, receipt, scale]);

  const ensureSharingAvailable = async () => {
    if (!await Sharing.isAvailableAsync()) throw new Error('Sharing is not available on this device.');
  };

  const sharePdf = async () => {
    if (!receipt) return;
    setSharing('pdf');
    try {
      await ensureSharingAvailable();
      const { uri } = await Print.printToFileAsync({ html: receiptHtml(receipt) });
      await Sharing.shareAsync(uri, {
        mimeType: 'application/pdf',
        dialogTitle: 'Share transaction receipt',
        UTI: 'com.adobe.pdf',
      });
    } catch (error) {
      console.error('Could not create or share transaction receipt PDF:', error);
      Alert.alert('Could not share PDF', friendlyErrorMessage(error, 'We couldn’t share the receipt. Please try again.'));
    } finally {
      setSharing(null);
    }
  };

  const shareImage = async () => {
    if (!receipt) return;
    setSharing('image');
    try {
      await ensureSharingAvailable();
      const uri = await receiptView.current?.capture?.();
      if (!uri) throw new Error('The receipt image could not be captured.');
      await Sharing.shareAsync(uri, {
        mimeType: 'image/png',
        dialogTitle: 'Share transaction receipt image',
        UTI: 'public.png',
      });
    } catch (error) {
      console.error('Could not capture or share transaction receipt image:', error);
      Alert.alert('Could not share image', friendlyErrorMessage(error, 'We couldn’t share the receipt. Please try again.'));
    } finally {
      setSharing(null);
    }
  };

  return (
    <Modal
      visible={Boolean(receipt)}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <Animated.View style={[styles.backdrop, { opacity }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close transaction receipt"
          onPress={onClose}
          style={StyleSheet.absoluteFill}
        />
        <Animated.View style={[styles.modal, { transform: [{ scale }] }]}>
          <View style={styles.modalHeading}>
            <View style={[styles.successIcon, { backgroundColor: statusColor }]}>
              <Ionicons name={statusIcon(status)} size={20} color={colors.statusForeground} />
            </View>
            <View style={styles.headingCopy}>
              <Text style={styles.heading}>{statusHeading(status)}</Text>
              <Text style={styles.caption}>{receipt?.emailNotice ?? 'Receipt details are ready to share.'}</Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close transaction receipt"
              onPress={onClose}
              hitSlop={8}
              style={[styles.close, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}
            >
              <Ionicons name="close" size={21} color={iconTileColors.foreground(colors.muted)} />
            </Pressable>
          </View>
          {receipt ? (
            <ViewShot ref={receiptView} options={{ format: 'png', quality: 1 }} style={styles.capture}>
              <View style={styles.receipt}>
                <View style={styles.receiptBrand}>
                  <View style={styles.receiptMark}><Ionicons name="wallet" size={21} color={colors.primary} /></View>
                  <View>
                    <Text style={styles.receiptBrandName}>Stallo</Text>
                    <Text style={styles.receiptBrandLabel}>PAYMENT RECEIPT</Text>
                  </View>
                </View>
                <View style={styles.receiptBody}>
                  <Text style={[styles.receiptStatus, { color: statusColor }]}>{statusLabel(status)}</Text>
                  <Text style={styles.receiptAmount}>{receipt.amount}</Text>
                  <ReceiptRow label={receipt.kind === 'purchase' ? 'Purchase' : 'Service'} value={receipt.title} />
                  {receipt.network ? <ReceiptRow label="Network" value={receipt.network} /> : null}
                  {receipt.recipient ? <ReceiptRow label="Recipient" value={receipt.recipient} /> : null}
                  {receipt.details ? <ReceiptRow label="Details" value={receipt.details} /> : null}
                  {receipt.paymentMethod ? <ReceiptRow label="Payment method" value={receipt.paymentMethod} /> : null}
                  {receipt.source ? <ReceiptRow label="Sale source" value={receipt.source} /> : null}
                  <ReceiptRow label="Reference" value={receipt.reference} />
                  <ReceiptRow label="Date" value={receipt.date} />
                  <Text style={styles.receiptFooter}>{receipt.kind === 'purchase' ? 'Thank you for your purchase' : 'Thank you for your transaction'}</Text>
                  <Text style={styles.receiptFrom}>From {receipt.businessName}</Text>
                </View>
              </View>
            </ViewShot>
          ) : null}
          <View style={styles.shareButtons}>
            <Pressable
              accessibilityRole="button"
              disabled={sharing !== null}
              onPress={() => void sharePdf()}
              style={[styles.shareButton, styles.pdfButton, sharing !== null && styles.disabled]}
            >
              <Ionicons name="document-text-outline" size={18} color={colors.brandText} />
              <Text style={styles.pdfButtonText}>{sharing === 'pdf' ? 'Preparing PDF…' : 'Share PDF'}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={sharing !== null}
              onPress={() => void shareImage()}
              style={[styles.shareButton, styles.imageButton, sharing !== null && styles.disabled]}
            >
              <Ionicons name="image-outline" size={18} color={colors.primaryForeground} />
              <Text style={styles.imageButtonText}>{sharing === 'image' ? 'Preparing image…' : 'Share image'}</Text>
            </Pressable>
          </View>
          <Pressable
            accessibilityRole="button"
            disabled={sharing !== null}
            onPress={onClose}
            style={[styles.done, sharing !== null && styles.disabled]}
          >
            <Text style={styles.doneText}>Done</Text>
          </Pressable>
        </Animated.View>
      </Animated.View>
    </Modal>
  );
}

function ReceiptRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.receiptRow}>
      <Text style={styles.receiptLabel}>{label}</Text>
      <Text style={styles.receiptValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 18, backgroundColor: colors.veil },
  modal: { width: '100%', maxWidth: 420, maxHeight: '94%', borderRadius: 24, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, padding: 16 },
  modalHeading: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 14 },
  successIcon: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  headingCopy: { flex: 1 },
  heading: { color: colors.text, fontSize: 16, fontWeight: '700' },
  caption: { color: colors.muted, fontSize: 11, marginTop: 3 },
  close: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center', borderRadius: 10, backgroundColor: colors.primarySoft },
  capture: { width: '100%' },
  receipt: { overflow: 'hidden', borderWidth: 1, borderColor: colors.border, borderRadius: 17, backgroundColor: colors.card },
  receiptBrand: { minHeight: 65, flexDirection: 'row', alignItems: 'center', gap: 10, borderBottomWidth: 3, borderBottomColor: colors.primary, backgroundColor: colors.brandSurface, paddingHorizontal: 15 },
  receiptMark: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 11, backgroundColor: colors.brandSurfaceSecondary },
  receiptBrandName: { color: colors.brandText, fontSize: 16, fontWeight: '700' },
  receiptBrandLabel: { color: colors.brandText, fontSize: 8, fontWeight: '700', letterSpacing: 1.2, marginTop: 2 },
  receiptBody: { padding: 15 },
  receiptStatus: { color: colors.onPrimary, alignSelf: 'flex-start', fontSize: 9, fontWeight: '700', letterSpacing: 0.8 },
  receiptAmount: { color: colors.text, fontSize: 27, fontWeight: '700', marginTop: 5, marginBottom: 9 },
  receiptRow: { minHeight: 30, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  receiptLabel: { color: colors.muted, fontSize: 10 },
  receiptValue: { flex: 1, color: colors.text, fontSize: 10, fontWeight: '600', textAlign: 'right' },
  receiptFooter: { color: colors.muted, fontSize: 8, textAlign: 'center', marginTop: 12 },
  receiptFrom: { color: colors.muted, fontSize: 8, fontWeight: '600', textAlign: 'center', marginTop: 4 },
  shareButtons: { flexDirection: 'row', gap: 8, marginTop: 13 },
  shareButton: { flex: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderRadius: 12, paddingHorizontal: 8 },
  pdfButton: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.brandSurface },
  pdfButtonText: { color: colors.brandText, fontSize: 11, fontWeight: '700' },
  imageButton: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.primarySoft },
  imageButtonText: { color: colors.primaryForeground, fontSize: 11, fontWeight: '700' },
  done: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: 8, borderRadius: 12, backgroundColor: colors.primarySoft },
  doneText: { color: colors.primaryForeground, fontSize: 12, fontWeight: '700' },
  disabled: { opacity: 0.55 },
});
