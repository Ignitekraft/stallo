import React, { createContext, useContext } from 'react';
import {
  StyleSheet,
  Text as NativeText,
  TextInput as NativeTextInput,
  type StyleProp,
  type TextInputProps,
  type TextProps,
  type TextStyle,
} from 'react-native';

const TypographyContext = createContext({ loaded: false, ready: false });

export function TypographyProvider({
  loaded,
  ready,
  children,
}: {
  loaded: boolean;
  ready: boolean;
  children: React.ReactNode;
}) {
  return <TypographyContext.Provider value={{ loaded, ready }}>{children}</TypographyContext.Provider>;
}

export function useTypographyReady() {
  return useContext(TypographyContext).ready;
}

function fontFamily(style: StyleProp<TextStyle>) {
  const weight = StyleSheet.flatten(style)?.fontWeight;
  if (weight === '700' || weight === 'bold' || weight === '800' || weight === '900') return 'Inter_700Bold';
  if (weight === '600' || weight === 'semibold') return 'Inter_600SemiBold';
  if (weight === '500' || weight === 'medium') return 'Inter_500Medium';
  return 'Inter_400Regular';
}

export function AppText({ style, ...props }: TextProps) {
  const { loaded } = useContext(TypographyContext);
  return (
    <NativeText
      {...props}
      style={loaded ? [style, { fontFamily: fontFamily(style) }] : style}
    />
  );
}

export function AppTextInput({ style, ...props }: TextInputProps) {
  const { loaded } = useContext(TypographyContext);
  return (
    <NativeTextInput
      {...props}
      style={loaded ? [style, { fontFamily: fontFamily(style) }] : style}
    />
  );
}
