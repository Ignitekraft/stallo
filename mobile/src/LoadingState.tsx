import React, { useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, useColorScheme, View, type StyleProp, type ViewStyle } from 'react-native';
import { colors } from './theme';

type LoadingVariant = 'list' | 'dashboard' | 'wallet' | 'catalog' | 'settings';
type LoadingItemType = 'customer' | 'order' | 'product' | 'workspace' | 'line';

function ShimmerBlock({ style, progress }: { style: StyleProp<ViewStyle>; progress: Animated.Value }) {
  const [width, setWidth] = useState(0);
  const translateX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [-72, width],
  });

  return (
    <View
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={[styles.shimmerBlock, style]}
    >
      <Animated.View style={[styles.shimmerBand, { transform: [{ translateX }] }]} />
    </View>
  );
}

function ListSkeletonItem({ itemType, progress }: { itemType: LoadingItemType; progress: Animated.Value }) {
  if (itemType === 'product') {
    return (
      <View style={styles.productRow}>
        <View style={styles.skeletonContent}>
          <ShimmerBlock style={styles.productTitle} progress={progress} />
          <ShimmerBlock style={styles.productSubtitle} progress={progress} />
        </View>
        <View style={styles.productActions}>
          <ShimmerBlock style={styles.productPrice} progress={progress} />
          <ShimmerBlock style={styles.productButton} progress={progress} />
        </View>
      </View>
    );
  }

  if (itemType === 'line') {
    return (
      <View style={styles.lineRow}>
        <View style={styles.skeletonContent}>
          <ShimmerBlock style={styles.productTitle} progress={progress} />
          <ShimmerBlock style={styles.productSubtitle} progress={progress} />
        </View>
        <ShimmerBlock style={styles.skeletonValue} progress={progress} />
      </View>
    );
  }

  return (
    <View style={styles.skeletonRow}>
      <ShimmerBlock
        style={[
          styles.skeletonAvatar,
          itemType === 'customer' && styles.customerAvatar,
          (itemType === 'order') && styles.orderIcon,
        ]}
        progress={progress}
      />
      <View style={styles.skeletonContent}>
        <ShimmerBlock style={styles.skeletonTitle} progress={progress} />
        <ShimmerBlock style={styles.skeletonSubtitle} progress={progress} />
        {itemType === 'order' && <ShimmerBlock style={styles.statusPill} progress={progress} />}
      </View>
      <ShimmerBlock style={styles.skeletonValue} progress={progress} />
    </View>
  );
}

export function LoadingState({
  label = 'Loading your workspace',
  variant = 'list',
  itemType = 'workspace',
  count = 5,
}: {
  label?: string;
  variant?: LoadingVariant;
  itemType?: LoadingItemType;
  count?: number;
}) {
  const progress = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const animation = Animated.loop(
      Animated.timing(progress, { toValue: 1, duration: 1100, useNativeDriver: true }),
    );
    animation.start();
    return () => animation.stop();
  }, [progress]);

  return (
    <View
      style={styles.inline}
      accessibilityRole="progressbar"
      accessibilityLabel={label}
    >
      {variant === 'dashboard' ? (
        <View style={styles.variantContent}>
          <View style={styles.dashboardHero}>
            <ShimmerBlock style={styles.dashboardLabel} progress={progress} />
            <ShimmerBlock style={styles.dashboardValue} progress={progress} />
            <ShimmerBlock style={styles.dashboardFooter} progress={progress} />
          </View>
          <View style={styles.metricRow}>
            {[0, 1, 2].map((item) => (
              <View key={item} style={[styles.metricCard, item === 1 && styles.metricEmphasized]}>
                <ShimmerBlock style={styles.metricIcon} progress={progress} />
                <ShimmerBlock style={styles.metricLabel} progress={progress} />
                <ShimmerBlock style={styles.metricValue} progress={progress} />
              </View>
            ))}
          </View>
          <View style={styles.sectionHeading}>
            <ShimmerBlock style={styles.sectionTitle} progress={progress} />
            <ShimmerBlock style={styles.sectionCaption} progress={progress} />
          </View>
          <View style={styles.chartCard}>
            <ShimmerBlock style={styles.chartLine} progress={progress} />
            <ShimmerBlock style={styles.chartLineShort} progress={progress} />
          </View>
          <View style={styles.skeletonRow}>
            <ShimmerBlock style={styles.orderIcon} progress={progress} />
            <View style={styles.skeletonContent}>
              <ShimmerBlock style={styles.skeletonTitle} progress={progress} />
              <ShimmerBlock style={styles.skeletonSubtitle} progress={progress} />
            </View>
            <ShimmerBlock style={styles.skeletonValue} progress={progress} />
          </View>
        </View>
      ) : variant === 'wallet' ? (
        <View style={styles.variantContent}>
          <View style={styles.walletBalance}>
            <ShimmerBlock style={styles.walletLabel} progress={progress} />
            <View style={styles.walletBalanceRow}>
              <ShimmerBlock style={styles.walletValue} progress={progress} />
              <ShimmerBlock style={styles.walletAction} progress={progress} />
            </View>
            <ShimmerBlock style={styles.walletFootnote} progress={progress} />
          </View>
          <View style={styles.sectionHeading}>
            <ShimmerBlock style={styles.sectionTitle} progress={progress} />
            <ShimmerBlock style={styles.sectionCaption} progress={progress} />
          </View>
          <View style={styles.serviceRow}>
            {[0, 1, 2, 3].map((item) => (
              <View key={item} style={styles.serviceCard}>
                <ShimmerBlock style={styles.metricIcon} progress={progress} />
                <ShimmerBlock style={styles.serviceLabel} progress={progress} />
              </View>
            ))}
          </View>
          <View style={styles.formCard}>
            <ShimmerBlock style={styles.sectionTitle} progress={progress} />
            <ShimmerBlock style={styles.sectionCaption} progress={progress} />
            <ShimmerBlock style={styles.inputField} progress={progress} />
            <ShimmerBlock style={styles.inputField} progress={progress} />
            <ShimmerBlock style={styles.buttonField} progress={progress} />
          </View>
          <View style={styles.sectionHeading}>
            <ShimmerBlock style={styles.sectionTitle} progress={progress} />
            <ShimmerBlock style={styles.sectionCaption} progress={progress} />
          </View>
          {Array.from({ length: count }, (_, item) => (
            <ListSkeletonItem key={item} itemType="order" progress={progress} />
          ))}
        </View>
      ) : variant === 'catalog' ? (
        <View style={styles.catalog}>
          <View style={styles.validityRow}>
            {[0, 1, 2].map((item) => (
              <ShimmerBlock key={item} style={styles.validityPill} progress={progress} />
            ))}
          </View>
          <ShimmerBlock style={styles.inputField} progress={progress} />
          {Array.from({ length: count }, (_, index) => (
            <ListSkeletonItem key={index} itemType="line" progress={progress} />
          ))}
        </View>
      ) : variant === 'settings' ? (
        <View style={styles.variantContent}>
          <View style={styles.formCard}>
            {[0, 1, 2].map((item) => (
              <View key={item} style={styles.formField}>
                <ShimmerBlock style={styles.formLabel} progress={progress} />
                <ShimmerBlock style={styles.inputField} progress={progress} />
              </View>
            ))}
            <ShimmerBlock style={styles.buttonField} progress={progress} />
          </View>
          {[0, 1].map((item) => (
            <View key={item} style={styles.formCard}>
              <ShimmerBlock style={styles.sectionTitle} progress={progress} />
              <ShimmerBlock style={styles.sectionCaption} progress={progress} />
              <ShimmerBlock style={styles.inputField} progress={progress} />
            </View>
          ))}
        </View>
      ) : (
        <View style={styles.variantContent}>
          {Array.from({ length: count }, (_, index) => (
            <ListSkeletonItem key={index} itemType={itemType} progress={progress} />
          ))}
        </View>
      )}
    </View>
  );
}

export function LoadingOverlay({ label = 'Preparing your workspace' }: { label?: string }) {
  const [breath] = useState(() => new Animated.Value(0.96));
  const isDark = useColorScheme() === 'dark';

  useEffect(() => {
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(breath, { toValue: 1.04, duration: 900, useNativeDriver: true }),
        Animated.timing(breath, { toValue: 0.96, duration: 900, useNativeDriver: true }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [breath]);

  return (
    <View
      style={styles.overlay}
      pointerEvents="auto"
      onStartShouldSetResponder={() => true}
      accessibilityRole="progressbar"
      accessibilityLabel={label}
    >
      <View style={styles.preloaderPosition} pointerEvents="none">
        <Animated.Image
          source={isDark ? require('../assets/stallo-teal-mark.png') : require('../assets/stallo.png')}
          resizeMode="contain"
          style={[
            isDark ? styles.preloaderGlyphDark : styles.preloaderGlyph,
            { transform: [{ scale: breath }] },
          ]}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  inline: { width: '100%', paddingVertical: 8 },
  variantContent: { width: '100%', gap: 10 },
  shimmerBlock: { overflow: 'hidden', backgroundColor: colors.primarySoft },
  shimmerBand: { position: 'absolute', top: -12, bottom: -12, width: 58, backgroundColor: colors.shimmerHighlight },
  skeletonRow: {
    minHeight: 76,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 16,
    backgroundColor: colors.card,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  skeletonAvatar: { width: 42, height: 42, borderRadius: 14 },
  customerAvatar: { borderRadius: 21 },
  orderIcon: { width: 40, height: 40, borderRadius: 13 },
  skeletonContent: { flex: 1, gap: 8 },
  skeletonTitle: { width: '72%', height: 12, borderRadius: 6 },
  skeletonSubtitle: { width: '48%', height: 9, borderRadius: 5 },
  skeletonValue: { width: 58, height: 15, borderRadius: 7 },
  statusPill: { width: 54, height: 12, borderRadius: 6 },
  productRow: {
    minHeight: 70,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 16,
    backgroundColor: colors.card,
    padding: 12,
  },
  productTitle: { width: '68%', height: 13, borderRadius: 6 },
  productSubtitle: { width: '45%', height: 10, borderRadius: 5 },
  productActions: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  productPrice: { width: 52, height: 14, borderRadius: 6 },
  productButton: { width: 34, height: 34, borderRadius: 17 },
  lineRow: {
    minHeight: 58,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  dashboardHero: { minHeight: 170, justifyContent: 'space-between', borderRadius: 22, backgroundColor: colors.brandSurface, padding: 20 },
  dashboardLabel: { width: '38%', height: 13, borderRadius: 6, backgroundColor: colors.shimmerHighlight },
  dashboardValue: { width: '55%', height: 34, borderRadius: 8, backgroundColor: colors.shimmerHighlight },
  dashboardFooter: { width: '100%', height: 1, backgroundColor: colors.shimmerHighlight },
  metricRow: { flexDirection: 'row', gap: 8 },
  metricCard: { flex: 1, minHeight: 102, borderWidth: 1, borderColor: colors.border, borderRadius: 16, backgroundColor: colors.card, padding: 10, gap: 9 },
  metricEmphasized: { flex: 1.24 },
  metricIcon: { width: 28, height: 28, borderRadius: 9 },
  metricLabel: { width: '75%', height: 10, borderRadius: 5 },
  metricValue: { width: '52%', height: 16, borderRadius: 6 },
  sectionHeading: { gap: 7, paddingVertical: 2 },
  sectionTitle: { width: '42%', height: 16, borderRadius: 7 },
  sectionCaption: { width: '62%', height: 11, borderRadius: 5 },
  chartCard: { minHeight: 156, justifyContent: 'center', gap: 22, borderWidth: 1, borderColor: colors.border, borderRadius: 18, backgroundColor: colors.card, padding: 18 },
  chartLine: { width: '94%', height: 2, borderRadius: 1 },
  chartLineShort: { width: '64%', height: 2, borderRadius: 1, alignSelf: 'flex-end' },
  walletBalance: { minHeight: 130, justifyContent: 'space-between', borderRadius: 22, backgroundColor: colors.brandSurface, padding: 18 },
  walletLabel: { width: '42%', height: 13, borderRadius: 6, backgroundColor: colors.shimmerHighlight },
  walletBalanceRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  walletValue: { width: '46%', height: 34, borderRadius: 8, backgroundColor: colors.shimmerHighlight },
  walletAction: { width: 116, height: 42, borderRadius: 13, backgroundColor: colors.brandText },
  walletFootnote: { width: '86%', height: 10, borderRadius: 5, alignSelf: 'center', backgroundColor: colors.shimmerHighlight },
  serviceRow: { flexDirection: 'row', gap: 6 },
  serviceCard: { flex: 1, minHeight: 78, alignItems: 'center', justifyContent: 'center', gap: 8, borderWidth: 1, borderColor: colors.border, borderRadius: 15, backgroundColor: colors.card },
  serviceLabel: { width: '72%', height: 9, borderRadius: 5 },
  formCard: { gap: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 18, backgroundColor: colors.card, padding: 15 },
  formField: { gap: 7 },
  formLabel: { width: '30%', height: 10, borderRadius: 5 },
  inputField: { width: '100%', height: 46, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.background },
  buttonField: { width: '100%', height: 46, borderRadius: 13, backgroundColor: colors.primary },
  catalog: { width: '100%', gap: 10 },
  validityRow: { flexDirection: 'row', gap: 8 },
  validityPill: { width: 74, height: 34, borderRadius: 11 },
  overlay: { ...StyleSheet.absoluteFillObject, zIndex: 80 },
  preloaderPosition: {
    position: 'absolute',
    top: '50%',
    left: 0,
    right: 0,
    height: 177.12,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: -78.56,
  },
  preloaderGlyph: { width: 185.98, height: 185.98 },
  preloaderGlyphDark: { width: 51.92, height: 60.34 },
});
