import React from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BadgeCheck,
  BarChart3,
  Bell,
  Building2,
  CalendarDays,
  ChartNoAxesColumn,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CloudOff,
  Clock3,
  Copy,
  Delete,
  Ellipsis,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  House,
  Image,
  LogOut,
  Mail,
  Megaphone,
  Minus,
  Newspaper,
  Package,
  PanelsTopLeft,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  ScanLine,
  Search,
  Settings,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Store,
  Trash2,
  Truck,
  TrendingUp,
  Tv,
  UserRoundPlus,
  UsersRound,
  Wallet,
  WalletCards,
  Wifi,
  Wrench,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react-native';
import { Pressable, type ColorValue, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { AppText } from './Typography';
import { colors, useIconTileColors } from './theme';

const iconMap = {
  home: House,
  notifications: Bell,
  scan: ScanLine,
  wallet: WalletCards,
  receipt: FileText,
  'ellipsis-horizontal': Ellipsis,
  cube: Package,
  people: UsersRound,
  settings: Settings,
  'person-add': UserRoundPlus,
  calculator: BarChart3,
  construct: Wrench,
  calendar: CalendarDays,
  today: CalendarDays,
  refresh: RefreshCw,
  'document-text': FileText,
  'document-text-outline': FileText,
  'log-out-outline': LogOut,
  'bar-chart': BarChart3,
  'call-outline': Phone,
  'wifi-outline': Wifi,
  'tv-outline': Tv,
  'flash-outline': Zap,
  checkmark: Check,
  'time-outline': Clock3,
  'wallet-outline': Wallet,
  'eye-outline': Eye,
  'eye-off-outline': EyeOff,
  add: Plus,
  'shield-checkmark': ShieldCheck,
  'chevron-down': ChevronDown,
  'chevron-back': ChevronLeft,
  'chevron-forward': ChevronRight,
  'arrow-forward': ArrowRight,
  'arrow-down': ArrowDown,
  'download-outline': ArrowDown,
  'arrow-up': ArrowUp,
  'open-outline': ExternalLink,
  close: X,
  'cloud-offline-outline': CloudOff,
  'trending-up': TrendingUp,
  'analytics-outline': ChartNoAxesColumn,
  'receipt-outline': FileText,
  'cube-outline': Package,
  search: Search,
  remove: Minus,
  'trash-outline': Trash2,
  'create-outline': Pencil,
  'people-outline': UsersRound,
  'business-outline': Building2,
  'backspace-outline': Delete,
  'image-outline': Image,
  'document-outline': FileText,
  'mail-outline': Mail,
  'copy-outline': Copy,
  'bag-outline': ShoppingBag,
  'checkmark-circle': BadgeCheck,
  'store-outline': Store,
  'truck-outline': Truck,
  'newspaper-outline': Newspaper,
  'panels-outline': PanelsTopLeft,
  'sparkles-outline': Sparkles,
  'megaphone-outline': Megaphone,
} satisfies Record<string, LucideIcon>;

export type AppIconName = keyof typeof iconMap;

export function AppIcon({
  name,
  size = 20,
  color,
  strokeWidth = 1.8,
}: {
  name: AppIconName;
  size?: number;
  color?: ColorValue;
  strokeWidth?: number;
}) {
  const Icon = iconMap[name];
  return <Icon size={size} color={color} strokeWidth={strokeWidth} />;
}

export function AppBackButton({
  onPress,
  style,
  accessibilityLabel = 'Go back',
  disabled,
  hitSlop,
  iconSize = 22,
  label,
  labelStyle,
}: {
  onPress: () => void;
  style: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
  disabled?: boolean;
  hitSlop?: number;
  iconSize?: number;
  label?: string;
  labelStyle?: StyleProp<TextStyle>;
}) {
  const iconTileColors = useIconTileColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      hitSlop={hitSlop}
      onPress={onPress}
      style={[style, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}
    >
      <AppIcon name="chevron-back" size={iconSize} color={iconTileColors.foreground(colors.text)} />
      {label ? <AppText style={[labelStyle, { color: iconTileColors.foreground(colors.text) }]}>{label}</AppText> : null}
    </Pressable>
  );
}
