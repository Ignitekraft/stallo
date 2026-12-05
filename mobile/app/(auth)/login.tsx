import React, { useEffect, useRef, useState } from 'react';
import { Alert, Animated, Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, useColorScheme, View, type GestureResponderEvent } from 'react-native';
import { AppBackButton, AppIcon as Ionicons } from '../../src/AppIcon';
import { AppText as Text, AppTextInput as TextInput } from '../../src/Typography';
import { Link } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import Svg, { Defs, LinearGradient as SvgLinearGradient, Rect, Stop } from 'react-native-svg';
import { useAuth } from '../../src/auth';
import { supabase } from '../../src/supabase';
import { colors, useIconTileColors } from '../../src/theme';
import { friendlyErrorMessage } from '../../src/errorHandling';

const welcomeSlides = [
  {
    kicker: 'SELL WITH EASE',
    title: 'Every sale, right on track.',
    body: 'Move through checkout quickly and see how your sales are adding up.',
  },
  {
    kicker: 'STOCK WITHOUT GUESSWORK',
    title: 'Know what’s on your shelves.',
    body: 'Keep products and stock levels in view, so you can restock with confidence.',
  },
  {
    kicker: 'MONEY, MADE CLEAR',
    title: 'See your money at a glance.',
    body: 'Follow wallet activity and business spending from one clear view.',
  },
  {
    kicker: 'BUILT TO MOVE WITH YOU',
    title: 'Your business. One clear view.',
    body: 'Bring sales, stock, and day-to-day operations together in one simple app.',
  },
];

const welcomeTheme = {
  dark: {
    canvas: '#030D0B',
    glowOne: '#0B3C34',
    glowTwo: '#07564A',
    orbit: '#195148',
    surface: '#0C1A18',
    surfaceBorder: '#24473F',
    surfaceSoft: '#10332E',
    modeSurface: '#10332E',
    warningSurface: '#382B16',
    text: '#F4F8F7',
    heading: '#DDE8E5',
    secondary: '#8EA29D',
    tertiary: '#A1B2AE',
    rowBorder: '#1C3732',
    highlight: '#00FEE0',
    progressTrack: 'rgba(255,255,255,0.26)',
    progressFill: '#F5F7FA',
    kicker: '#00FEE0',
    subtitle: '#B5C4C0',
    loginBorder: 'rgba(255,255,255,0.15)',
    loginSurface: 'rgba(255,255,255,0.05)',
    loginText: '#F4F8F7',
    trust: '#91A39E',
    logoSurface: '#00FEE0',
    logoTint: '#F5F7FA',
    chartBar: '#17453D',
    chartBarActive: '#00FEE0',
    fade: [0.04, 0.15, 0.88, 1] as const,
  },
  light: {
    canvas: '#F3F9F7',
    glowOne: '#E6FFF9',
    glowTwo: '#E6FFF9',
    orbit: '#BFFFF5',
    surface: '#FFFFFF',
    surfaceBorder: '#D0FFF6',
    surfaceSoft: '#E6FFF9',
    modeSurface: '#F2F6F5',
    warningSurface: '#FFF3DD',
    text: '#17342D',
    heading: '#24433B',
    secondary: '#647A73',
    tertiary: '#71867F',
    rowBorder: '#D0FFF6',
    highlight: '#00FEE0',
    progressTrack: 'rgba(19,66,57,0.16)',
    progressFill: '#00FEE0',
    kicker: '#00FEE0',
    subtitle: '#536A63',
    loginBorder: '#C8DAD5',
    loginSurface: 'rgba(255,255,255,0.82)',
    loginText: '#17342D',
    trust: '#627A72',
    logoSurface: '#E6FFF9',
    logoTint: '#00FEE0',
    chartBar: '#D0FFF6',
    chartBarActive: '#00FEE0',
    fade: [0.02, 0.05, 0.68, 0.98] as const,
  },
};

function WelcomeIllustration({ slideIndex, isDark }: { slideIndex: number; isDark: boolean }) {
  const iconTileColors = useIconTileColors();
  const palette = isDark ? welcomeTheme.dark : welcomeTheme.light;
  return (
    <View style={[styles.artworkBackground, { backgroundColor: palette.canvas }]} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View style={[styles.artGlowOne, { backgroundColor: palette.glowOne }]} />
      <View style={[styles.artGlowTwo, { backgroundColor: palette.glowTwo }]} />
      <View style={[styles.artOrbit, { borderColor: palette.orbit }]} />
      {slideIndex === 0 && (
        <>
          <View style={[styles.scenePanel, styles.salesPanel, { backgroundColor: palette.surface, borderColor: palette.surfaceBorder }]}>
            <View style={styles.sceneHeading}>
              <View style={[styles.sceneIcon, { backgroundColor: iconTileColors.background(colors.primary) }]}><Ionicons name="bar-chart" size={18} color={iconTileColors.foreground('#062A26')} /></View>
              <View style={styles.sceneHeadingCopy}><Text style={[styles.sceneEyebrow, { color: palette.heading }]}>TODAY’S SALES</Text><Text style={[styles.sceneSubcopy, { color: palette.secondary }]}>Your business at a glance</Text></View>
              <View style={styles.sceneLiveDot} />
            </View>
            <Text style={[styles.sceneAmount, { color: palette.text }]}>₦248,500</Text>
            <View style={styles.sceneChart}>{[24,38,31,53,40,67,48,88,60,100,72,86].map((height,index)=><View key={index} style={[styles.sceneBar,{height:`${height}%`,backgroundColor:index===9?palette.chartBarActive:palette.chartBar}]}/>)}</View>
            <View style={styles.sceneChartLabels}><Text style={[styles.sceneTiny, { color: palette.secondary }]}>MON</Text><Text style={[styles.sceneTiny, { color: palette.secondary }]}>TUE</Text><Text style={[styles.sceneTiny, { color: palette.secondary }]}>WED</Text><Text style={[styles.sceneTiny, { color: palette.secondary }]}>THU</Text><Text style={[styles.sceneTiny, { color: palette.secondary }]}>FRI</Text><Text style={[styles.sceneTiny, { color: palette.secondary }]}>SAT</Text><Text style={[styles.sceneTiny, { color: palette.secondary }]}>SUN</Text></View>
          </View>
          <View style={[styles.floatBadge,styles.salesBadge, { backgroundColor: palette.surface, borderColor: palette.surfaceBorder }]}><View style={[styles.floatIcon, { backgroundColor: iconTileColors.background(colors.primary) }]}><Ionicons name="checkmark" size={13} color={iconTileColors.foreground('#062A26')}/></View><View><Text style={[styles.floatEyebrow, { color: palette.secondary }]}>SALE COMPLETE</Text><Text style={[styles.floatValue, { color: palette.text }]}>₦12,500</Text></View></View>
        </>
      )}
      {slideIndex === 1 && (
        <>
          <View style={[styles.scenePanel,styles.inventoryPanel, { backgroundColor: palette.surface, borderColor: palette.surfaceBorder }]}>
            <View style={styles.sceneHeading}><View style={[styles.sceneIcon,styles.sceneIconSoft, { backgroundColor: iconTileColors.background(palette.surfaceSoft) }]}><Ionicons name="cube-outline" size={18} color={iconTileColors.foreground(palette.highlight)}/></View><View style={styles.sceneHeadingCopy}><Text style={[styles.sceneEyebrow, { color: palette.heading }]}>INVENTORY</Text><Text style={[styles.sceneSubcopy, { color: palette.secondary }]}>Your products, in sync</Text></View><Text style={[styles.inventoryCount, { color: palette.highlight }]}>128</Text></View>
            <View style={styles.inventoryRows}>
              {[
                {name:'Everyday essentials',stock:'24 in stock',icon:'bag-outline' as const},
                {name:'Fresh arrivals',stock:'18 in stock',icon:'cube-outline' as const},
                {name:'Restock reminder',stock:'Low stock',icon:'time-outline' as const},
              ].map((item,index)=><View key={item.name} style={[styles.inventoryRow, { borderTopColor: palette.rowBorder }]}><View style={[styles.inventoryItemIcon,index===2&&styles.inventoryWarningIcon, { backgroundColor: index===2 ? palette.warningSurface : iconTileColors.background(palette.surfaceSoft) }]}><Ionicons name={item.icon} size={15} color={index===2?'#C88720':iconTileColors.foreground(palette.highlight)}/></View><View style={styles.inventoryRowCopy}><Text style={[styles.inventoryName, { color: palette.text }]}>{item.name}</Text><Text style={[styles.inventoryMeta, { color: palette.secondary }]}>{item.stock}</Text></View><Ionicons name="chevron-forward" size={14} color={palette.tertiary}/></View>)}
            </View>
          </View>
          <View style={[styles.floatBadge,styles.inventoryBadge, { backgroundColor: palette.surface, borderColor: palette.surfaceBorder }]}><View style={[styles.floatIcon,styles.inventoryFloatIcon, { backgroundColor: iconTileColors.background(colors.primary) }]}><Ionicons name="checkmark" size={13} color={iconTileColors.foreground('#062A26')}/></View><View><Text style={[styles.floatEyebrow, { color: palette.secondary }]}>STOCK STATUS</Text><Text style={[styles.floatValue, { color: palette.text }]}>Looking good</Text></View></View>
        </>
      )}
      {slideIndex === 2 && (
        <>
          <View style={[styles.scenePanel,styles.walletPanel, { backgroundColor: palette.surface, borderColor: palette.surfaceBorder }]}>
            <View style={styles.sceneHeading}><View style={[styles.sceneIcon, { backgroundColor: iconTileColors.background(colors.primary) }]}><Ionicons name="wallet-outline" size={18} color={iconTileColors.foreground('#062A26')}/></View><View style={styles.sceneHeadingCopy}><Text style={[styles.sceneEyebrow, { color: palette.heading }]}>BUSINESS WALLET</Text><Text style={[styles.sceneSubcopy, { color: palette.secondary }]}>Available balance</Text></View><Ionicons name="ellipsis-horizontal" size={19} color={palette.tertiary}/></View>
            <Text style={[styles.walletAmount, { color: palette.text }]}>₦847,200</Text>
            <View style={[styles.walletRule, { backgroundColor: palette.surfaceBorder }]}/>
            <View style={styles.walletActivity}><View style={[styles.walletActivityIcon, { backgroundColor: iconTileColors.background(palette.surfaceSoft) }]}><Ionicons name="arrow-down" size={14} color={iconTileColors.foreground(palette.highlight)}/></View><View style={styles.walletActivityCopy}><Text style={[styles.inventoryName, { color: palette.text }]}>Today’s sales</Text><Text style={[styles.inventoryMeta, { color: palette.secondary }]}>Added to your wallet</Text></View><Text style={[styles.walletCredit, { color: palette.highlight }]}>+₦32,500</Text></View>
          </View>
          <View style={[styles.floatBadge,styles.walletBadge, { backgroundColor: palette.surface, borderColor: palette.surfaceBorder }]}><View style={[styles.floatIcon,styles.walletFloatIcon, { backgroundColor: iconTileColors.background(colors.primary) }]}><Ionicons name="shield-checkmark" size={13} color={iconTileColors.foreground('#062A26')}/></View><View><Text style={[styles.floatEyebrow, { color: palette.secondary }]}>WALLET ACTIVITY</Text><Text style={[styles.floatValue, { color: palette.text }]}>Clear and secure</Text></View></View>
        </>
      )}
      {slideIndex === 3 && (
        <>
          <View style={[styles.scenePanel,styles.overviewPanel, { backgroundColor: palette.surface, borderColor: palette.surfaceBorder }]}>
            <View style={styles.sceneHeading}><View style={[styles.sceneIcon, { backgroundColor: iconTileColors.background(colors.primary) }]}><Ionicons name="analytics-outline" size={18} color={iconTileColors.foreground('#062A26')}/></View><View style={styles.sceneHeadingCopy}><Text style={[styles.sceneEyebrow, { color: palette.heading }]}>BUSINESS OVERVIEW</Text><Text style={[styles.sceneSubcopy, { color: palette.secondary }]}>A clearer way to move forward</Text></View></View>
            <View style={styles.overviewMetrics}><View style={styles.overviewMetric}><Text style={[styles.overviewMetricLabel, { color: palette.secondary }]}>ORDERS</Text><Text style={[styles.overviewMetricValue, { color: palette.text }]}>36</Text><Text style={[styles.overviewMetricChange, { color: palette.highlight }]}>↑ 8 this week</Text></View><View style={[styles.overviewDivider, { backgroundColor: palette.surfaceBorder }]}/><View style={styles.overviewMetric}><Text style={[styles.overviewMetricLabel, { color: palette.secondary }]}>GROSS PROFIT</Text><Text style={[styles.overviewMetricValue, { color: palette.text }]}>₦96k</Text><Text style={[styles.overviewMetricChange, { color: palette.highlight }]}>↑ 12.8%</Text></View></View>
            <View style={styles.overviewFooter}><Ionicons name="checkmark-circle" size={15} color={palette.highlight}/><Text style={[styles.overviewFooterText, { color: palette.secondary }]}>Everything you need, together.</Text></View>
          </View>
          <View style={[styles.floatBadge,styles.overviewBadge, { backgroundColor: palette.surface, borderColor: palette.surfaceBorder }]}><View style={[styles.floatIcon,styles.overviewFloatIcon, { backgroundColor: iconTileColors.background('#D8C39A') }]}><Ionicons name="trending-up" size={13} color={iconTileColors.foreground('#062A26')}/></View><View><Text style={[styles.floatEyebrow, { color: palette.secondary }]}>YOUR NEXT CHAPTER</Text><Text style={[styles.floatValue, { color: palette.text }]}>Starts here</Text></View></View>
        </>
      )}
      <Svg style={StyleSheet.absoluteFillObject} pointerEvents="none">
        <Defs><SvgLinearGradient id="welcomeFade" x1="0" y1="0" x2="0" y2="1"><Stop offset="0" stopColor={palette.canvas} stopOpacity={palette.fade[0]}/><Stop offset="0.42" stopColor={palette.canvas} stopOpacity={palette.fade[1]}/><Stop offset="0.66" stopColor={palette.canvas} stopOpacity={palette.fade[2]}/><Stop offset="1" stopColor={palette.canvas} stopOpacity={palette.fade[3]}/></SvgLinearGradient></Defs>
        <Rect width="100%" height="100%" fill="url(#welcomeFade)"/>
      </Svg>
    </View>
  );
}

export default function LoginScreen() {
  const { signInWithPassword } = useAuth();
  const isDark = useColorScheme() === 'dark';
  const palette = isDark ? welcomeTheme.dark : welcomeTheme.light;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [businessName, setBusinessName] = useState('');
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'welcome' | 'signin' | 'signup'>('welcome');
  const [slideIndex, setSlideIndex] = useState(0);
  const [slidePaused, setSlidePaused] = useState(false);
  const [welcomeSize, setWelcomeSize] = useState({ width: 0, height: 0 });
  const slideProgress = useRef(new Animated.Value(0)).current;
  const slideProgressValue = useRef(0);
  const touchStart = useRef<{ x: number; y: number; time: number } | null>(null);

  useEffect(() => {
    const listener = slideProgress.addListener(({ value }) => { slideProgressValue.current = value; });
    return () => slideProgress.removeListener(listener);
  }, [slideProgress]);

  useEffect(() => {
    slideProgressValue.current = 0;
    slideProgress.setValue(0);
  }, [slideIndex, slideProgress]);

  useEffect(() => {
    if (mode !== 'welcome' || slidePaused) return;
    const duration = Math.max(0, 5000 * (1 - slideProgressValue.current));
    const animation = Animated.timing(slideProgress, { toValue: 1, duration, useNativeDriver: false });
    animation.start(({ finished }) => {
      if (finished) setSlideIndex((index) => (index + 1) % welcomeSlides.length);
    });
    return () => animation.stop();
  }, [mode, slideIndex, slidePaused, slideProgress]);

  const beginWelcomeTouch = (event: GestureResponderEvent) => {
    touchStart.current = {
      x: event.nativeEvent.locationX,
      y: event.nativeEvent.locationY,
      time: Date.now(),
    };
    setSlidePaused(true);
  };

  const endWelcomeTouch = (event: GestureResponderEvent) => {
    const start = touchStart.current;
    touchStart.current = null;
    setSlidePaused(false);
    if (!start || Date.now() - start.time > 280) return;
    const { locationX, locationY } = event.nativeEvent;
    if (Math.abs(locationX - start.x) > 24 || Math.abs(locationY - start.y) > 24) return;
    if (start.y < 125 || start.y > welcomeSize.height - 175) return;
    if (start.x <= welcomeSize.width * 0.25) {
      setSlideIndex((index) => (index - 1 + welcomeSlides.length) % welcomeSlides.length);
    } else if (start.x >= welcomeSize.width * 0.75) {
      setSlideIndex((index) => (index + 1) % welcomeSlides.length);
    }
  };

  const cancelWelcomeTouch = () => {
    touchStart.current = null;
    setSlidePaused(false);
  };

  const submit = async () => {
    if (!email.trim() || !password) {
      Alert.alert('Missing details', 'Enter your email and password to continue.');
      return;
    }
    if (mode === 'signup' && !businessName.trim()) {
      Alert.alert('Business name required', 'Add a business name to create your workspace.');
      return;
    }
    if (mode === 'signup' && password.length < 8) {
      Alert.alert('Choose a stronger password', 'Use at least 8 characters for your password.');
      return;
    }
    setBusy(true);
    try {
      if (mode === 'signin') {
        await signInWithPassword({ email: email.trim(), password });
        return;
      }

      const { error } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: { data: { business_name: businessName.trim(), app_name: 'Stallo' } },
      });
      if (error) throw error;
      Alert.alert(
        'Check your email',
        'Your Stallo account is ready to verify. Follow the link in your email to activate it.',
        [{ text: 'OK', onPress: () => setMode('signin') }],
      );
    } catch (error) {
      Alert.alert(
        mode === 'signin' ? 'Sign in failed' : 'Account creation failed',
        friendlyErrorMessage(error, mode === 'signin' ? 'We couldn’t sign you in. Please try again.' : 'We couldn’t create your account. Please try again.'),
      );
    } finally {
      setBusy(false);
    }
  };

  if (mode === 'welcome') {
    const slide = welcomeSlides[slideIndex];
    return (
      <SafeAreaView
        style={[styles.welcomeSafe, { backgroundColor: palette.canvas }]}
        onLayout={({ nativeEvent }) => setWelcomeSize({ width: nativeEvent.layout.width, height: nativeEvent.layout.height })}
        onTouchStart={beginWelcomeTouch}
        onTouchEnd={endWelcomeTouch}
        onTouchCancel={cancelWelcomeTouch}
      >
        <StatusBar style={isDark ? 'light' : 'dark'} />
        <WelcomeIllustration slideIndex={slideIndex} isDark={isDark} />
        <View style={styles.welcomeContent}>
          <View style={styles.welcomeTop}>
            <View style={styles.welcomeHeader}>
              <View style={styles.welcomeBrand}>
                <Image
                  source={isDark ? require('../../assets/stallo-teal-mark.png') : require('../../assets/stallo-dark-mark.png')}
                  style={styles.welcomeLogo}
                  resizeMode="contain"
                />
                <Text style={[styles.welcomeBrandName, { color: palette.text }]}>Stallo</Text>
              </View>
            </View>
            <View style={styles.progressRow}>
              {welcomeSlides.map((item,index)=>(
                <Pressable key={item.kicker} accessibilityRole="button" accessibilityLabel={`Go to onboarding slide ${index+1}`} onPress={()=>setSlideIndex(index)} style={[styles.progressTrack, { backgroundColor: palette.progressTrack }]}>
                  <Animated.View style={[styles.progressFill, { backgroundColor: palette.progressFill }, index===slideIndex?{width:slideProgress.interpolate({inputRange:[0,1],outputRange:['0%','100%']})}:{width:index<slideIndex?'100%':'0%'}]}/>
                </Pressable>
              ))}
            </View>
          </View>
          <View style={styles.welcomeSpacer} />
          <View style={styles.welcomeBottom}>
            <View style={styles.welcomeCopy}>
              <Text style={[styles.welcomeKicker, { color: palette.kicker }]}>{slide.kicker}</Text>
              <Text style={[styles.welcomeTitle, { color: palette.text }]}>{slide.title}</Text>
              <Text style={[styles.welcomeSubtitle, { color: palette.subtitle }]}>{slide.body}</Text>
            </View>
            <View style={styles.welcomeActions}>
              <Pressable accessibilityRole="button" onPress={() => setMode('signup')} style={({ pressed }) => [styles.createAccountButton, pressed && styles.pressed]}>
                <Text style={styles.createAccountText}>Create account</Text>
                <Ionicons name="arrow-forward" size={18} color={colors.onPrimary} />
              </Pressable>
              <Pressable accessibilityRole="button" onPress={() => setMode('signin')} style={({ pressed }) => [styles.loginButton, { borderColor: palette.loginBorder, backgroundColor: palette.loginSurface }, pressed && styles.pressed]}>
                <Text style={[styles.loginButtonText, { color: palette.loginText }]}>Log in</Text>
              </Pressable>
              <View style={styles.welcomeTrust}>
                <Ionicons name="shield-checkmark" size={14} color={palette.highlight} />
                <Text style={[styles.welcomeTrustText, { color: palette.trust }]}>Your business tools, all in one place</Text>
              </View>
            </View>
          </View>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe}>
      <KeyboardAvoidingView style={styles.container} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          <AppBackButton accessibilityLabel="Back to welcome" onPress={() => setMode('welcome')} style={styles.backToWelcome} iconSize={18} label="Back" labelStyle={styles.backToWelcomeText} />
          <View style={styles.brand}>
            <Image
              source={isDark ? require('../../assets/stallo-teal-mark.png') : require('../../assets/stallo-dark-mark.png')}
              style={styles.brandLogo}
              resizeMode="contain"
            />
            <Text style={styles.brandCaption}>Sell. Stock. Pay.</Text>
          </View>
          <View style={styles.card}>
            <View style={[styles.modeSwitch, { backgroundColor: palette.modeSurface }]}>
              <Pressable onPress={() => setMode('signin')} style={[styles.modeTab, mode === 'signin' && [styles.modeTabActive, { backgroundColor: palette.surface }]]}>
                <Text style={[styles.modeText, mode === 'signin' && styles.modeTextActive]}>Sign in</Text>
              </Pressable>
              <Pressable onPress={() => setMode('signup')} style={[styles.modeTab, mode === 'signup' && [styles.modeTabActive, { backgroundColor: palette.surface }]]}>
                <Text style={[styles.modeText, mode === 'signup' && styles.modeTextActive]}>Create account</Text>
              </Pressable>
            </View>
            <Text style={styles.title}>{mode === 'signin' ? 'Welcome back' : 'Start with Stallo'}</Text>
            <Text style={styles.subtitle}>
              {mode === 'signin' ? 'Sign in to your workspace.' : 'Create an account for your business.'}
            </Text>
            {mode === 'signup' && (
              <>
                <Text style={styles.label}>Business name</Text>
                <TextInput value={businessName} onChangeText={setBusinessName} style={styles.input} placeholder="Your business" placeholderTextColor={colors.muted} />
              </>
            )}
            <Text style={styles.label}>Email</Text>
            <TextInput value={email} onChangeText={setEmail} style={styles.input} autoCapitalize="none" keyboardType="email-address" textContentType="emailAddress" placeholder="you@business.com" placeholderTextColor={colors.muted} />
            <Text style={styles.label}>Password</Text>
            <View style={styles.passwordField}>
              <TextInput value={password} onChangeText={setPassword} style={styles.input} secureTextEntry={!passwordVisible} textContentType={mode === 'signin' ? 'password' : 'newPassword'} placeholder={mode === 'signin' ? 'Enter your password' : 'At least 8 characters'} placeholderTextColor={colors.muted} />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={passwordVisible ? 'Hide password' : 'Show password'}
                onPress={() => setPasswordVisible((visible) => !visible)}
                style={styles.passwordToggle}
                hitSlop={8}
              >
                <Ionicons name={passwordVisible ? 'eye-off-outline' : 'eye-outline'} size={19} color={colors.muted} />
              </Pressable>
            </View>
            <Pressable disabled={busy} onPress={submit} style={({ pressed }) => [styles.button, (pressed || busy) && styles.pressed]}>
              <Text style={styles.buttonText}>{busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : 'Create account'}</Text>
            </Pressable>
            {mode === 'signin' ? (
              <Link href="/(auth)/forgot" asChild>
                <Pressable style={styles.link}><Text style={styles.linkText}>Forgot password?</Text></Pressable>
              </Link>
            ) : (
              <Text style={styles.terms}>By creating an account, you agree to your workspace administrator’s policies.</Text>
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:{flex:1,backgroundColor:colors.background},
  welcomeSafe:{flex:1,backgroundColor:'#030D0B'},
  artworkBackground:{...StyleSheet.absoluteFillObject,backgroundColor:'#030D0B',overflow:'hidden'},
  artGlowOne:{position:'absolute',width:490,height:490,borderRadius:245,left:-190,top:'8%',backgroundColor:'#0B3C34',opacity:0.68},
  artGlowTwo:{position:'absolute',width:410,height:410,borderRadius:205,right:-190,bottom:'18%',backgroundColor:'#07564A',opacity:0.58},
  artOrbit:{position:'absolute',width:350,height:350,borderRadius:175,borderWidth:1,borderColor:'#195148',alignSelf:'center',top:'22%',opacity:0.72},
  scenePanel:{position:'absolute',width:'84%',maxWidth:370,alignSelf:'center',top:'27%',padding:17,borderRadius:23,borderWidth:1,borderColor:'#24473F',backgroundColor:'#0C1A18',shadowColor:'#000000',shadowOpacity:0.3,shadowRadius:24,shadowOffset:{width:0,height:15},elevation:8},
  salesPanel:{height:200,transform:[{rotate:'-3deg'}]},
  inventoryPanel:{height:236,transform:[{rotate:'2deg'}]},
  walletPanel:{height:204,transform:[{rotate:'-2deg'}]},
  overviewPanel:{height:210,transform:[{rotate:'2deg'}]},
  sceneHeading:{flexDirection:'row',alignItems:'center',gap:9},
  sceneIcon:{width:35,height:35,borderRadius:11,alignItems:'center',justifyContent:'center',backgroundColor:'#00FEE0'},
  sceneIconSoft:{backgroundColor:'#10332E'},
  sceneHeadingCopy:{flex:1,gap:3},
  sceneEyebrow:{color:'#DDE8E5',fontSize:10,fontWeight:'700',letterSpacing:0.7},
  sceneSubcopy:{color:'#8EA29D',fontSize:9},
  sceneLiveDot:{width:8,height:8,borderRadius:4,backgroundColor:'#00FEE0'},
  sceneAmount:{color:'#F4F8F7',fontSize:25,fontWeight:'700',letterSpacing:-0.6,marginTop:13},
  sceneChart:{height:57,flexDirection:'row',alignItems:'flex-end',gap:5,marginTop:8},
  sceneBar:{flex:1,borderTopLeftRadius:3,borderTopRightRadius:3,backgroundColor:'#17453D'},
  sceneBarActive:{backgroundColor:'#00FEE0'},
  sceneChartLabels:{flexDirection:'row',justifyContent:'space-between',marginTop:5},
  sceneTiny:{color:'#8EA29D',fontSize:7,fontWeight:'600'},
  floatBadge:{position:'absolute',flexDirection:'row',alignItems:'center',gap:8,paddingHorizontal:10,paddingVertical:9,borderRadius:15,borderWidth:1,borderColor:'#24473F',backgroundColor:'#11201E',shadowColor:'#000000',shadowOpacity:0.24,shadowRadius:14,shadowOffset:{width:0,height:7},elevation:6},
  salesBadge:{left:'4%',top:'53%'},
  inventoryBadge:{right:'4%',top:'51%'},
  walletBadge:{left:'4%',top:'53%'},
  overviewBadge:{right:'4%',top:'53%'},
  floatIcon:{width:25,height:25,borderRadius:8,alignItems:'center',justifyContent:'center',backgroundColor:'#00FEE0'},
  inventoryFloatIcon:{backgroundColor:'#00FEE0'},
  walletFloatIcon:{backgroundColor:'#00FEE0'},
  overviewFloatIcon:{backgroundColor:'#D8C39A'},
  floatEyebrow:{color:'#8EA29D',fontSize:7,fontWeight:'700',letterSpacing:0.5},
  floatValue:{color:'#F4F8F7',fontSize:10,fontWeight:'700',marginTop:3},
  inventoryCount:{color:'#00FEE0',fontSize:16,fontWeight:'700'},
  inventoryRows:{marginTop:13},
  inventoryRow:{minHeight:49,flexDirection:'row',alignItems:'center',gap:9,borderTopWidth:1,borderTopColor:'#1C3732'},
  inventoryItemIcon:{width:28,height:28,borderRadius:9,alignItems:'center',justifyContent:'center',backgroundColor:'#10332E'},
  inventoryWarningIcon:{backgroundColor:'#382B16'},
  inventoryRowCopy:{flex:1,gap:3},
  inventoryName:{color:'#E6EFED',fontSize:10,fontWeight:'600'},
  inventoryMeta:{color:'#8EA29D',fontSize:8},
  walletAmount:{color:'#F4F8F7',fontSize:28,fontWeight:'700',letterSpacing:-0.7,marginTop:16},
  walletRule:{height:1,backgroundColor:'#24473F',marginTop:15,marginBottom:10},
  walletActivity:{flexDirection:'row',alignItems:'center',gap:8},
  walletActivityIcon:{width:27,height:27,borderRadius:9,alignItems:'center',justifyContent:'center',backgroundColor:'#10332E'},
  walletActivityCopy:{flex:1,gap:3},
  walletCredit:{color:'#00FEE0',fontSize:10,fontWeight:'700'},
  overviewMetrics:{flexDirection:'row',alignItems:'center',marginTop:20},
  overviewMetric:{flex:1,gap:5},
  overviewMetricLabel:{color:'#8EA29D',fontSize:8,fontWeight:'700',letterSpacing:0.5},
  overviewMetricValue:{color:'#F4F8F7',fontSize:23,fontWeight:'700'},
  overviewMetricChange:{color:'#00FEE0',fontSize:8,fontWeight:'600'},
  overviewDivider:{width:1,height:58,backgroundColor:'#24473F',marginHorizontal:15},
  overviewFooter:{flexDirection:'row',alignItems:'center',gap:6,marginTop:14},
  overviewFooterText:{color:'#A9BAB6',fontSize:9},
  welcomeContent:{flex:1,justifyContent:'space-between',paddingHorizontal:24,paddingTop:10,paddingBottom:12},
  welcomeTop:{},
  welcomeHeader:{height:43,flexDirection:'row',alignItems:'center',justifyContent:'space-between'},
  welcomeBrand:{height:43,flexDirection:'row',alignItems:'center',gap:9},
  welcomeLogo:{width:33.3,height:33.3,borderRadius:10.8},
  welcomeBrandName:{fontSize:19,fontWeight:'700',letterSpacing:-0.4},
  progressRow:{flexDirection:'row',gap:5,marginTop:18},
  progressTrack:{height:4,flex:1,borderRadius:2,overflow:'hidden',backgroundColor:'#FFFFFF42'},
  progressFill:{height:'100%',borderRadius:2,backgroundColor:'#F5F7FA'},
  welcomeSpacer:{flex:1},
  welcomeBottom:{gap:24,paddingBottom:6},
  welcomeCopy:{gap:0},
  welcomeKicker:{fontSize:10,fontWeight:'700',letterSpacing:1.25},
  welcomeTitle:{maxWidth:360,fontSize:34,fontWeight:'700',lineHeight:39,letterSpacing:-1},
  welcomeSubtitle:{maxWidth:360,fontSize:14,lineHeight:21},
  welcomeActions:{gap:10},
  createAccountButton: {height:55,flexDirection:'row',alignItems:'center',justifyContent:'center',gap:9,borderRadius:15,backgroundColor:colors.primary},
  createAccountText:{color:colors.onPrimary,fontSize:15,fontWeight:'700'},
  loginButton:{height:52,alignItems:'center',justifyContent:'center',borderRadius:15,borderWidth:1},
  loginButtonText:{fontSize:14,fontWeight:'600'},
  welcomeTrust:{flexDirection:'row',alignItems:'center',justifyContent:'center',gap:6,marginTop:3},
  welcomeTrustText:{fontSize:10},
  backToWelcome:{flexDirection:'row',alignItems:'center',alignSelf:'flex-start',gap:2,marginBottom:12,borderRadius:12,backgroundColor:colors.primarySoft,paddingHorizontal:9,paddingVertical:7},
  backToWelcomeText:{color:colors.muted,fontSize:12,fontWeight:'500'},
  container:{flex:1},
  scrollContent:{flexGrow:1,justifyContent:'center',paddingHorizontal:24,paddingVertical:30},
  brand:{alignItems:'center',marginBottom:24},
  brandLogo:{width:52.25,height:60.8,marginBottom:10},
  brandCaption:{fontSize:13,lineHeight:18,textAlign:'center',fontWeight:'400',color:colors.muted,marginTop:5,maxWidth:280},
  card:{backgroundColor:colors.card,borderRadius:26,padding:22,borderWidth:1,borderColor:colors.border,shadowColor:colors.primary,shadowOpacity:0.08,shadowRadius:22,shadowOffset:{width:0,height:10},elevation:3},
  modeSwitch:{flexDirection:'row',padding:4,borderRadius:14,marginBottom:24},
  modeTab:{flex:1,minHeight:42,alignItems:'center',justifyContent:'center',borderRadius:11},
  modeTabActive:{shadowColor:colors.brandSurface,shadowOpacity:0.07,shadowRadius:6,shadowOffset:{width:0,height:2},elevation:1},
  modeText:{fontSize:13,fontWeight:'500',color:colors.muted},
  modeTextActive:{fontWeight:'600',color:colors.primaryForeground},
  title:{fontSize:25,fontWeight:'600',letterSpacing:-0.5,color:colors.text},
  subtitle:{fontSize:14,fontWeight:'400',color:colors.muted,marginTop:6,marginBottom:18},
  label:{fontSize:13,fontWeight:'500',color:colors.text,marginBottom:7,marginTop:13},
  input:{height:52,borderRadius:14,borderWidth:1,borderColor:colors.border,paddingHorizontal:14,fontSize:15,fontWeight:'400',color:colors.text,backgroundColor:colors.card},
  passwordField:{position:'relative',justifyContent:'center'},
  passwordToggle:{position:'absolute',right:0,width:48,height:52,alignItems:'center',justifyContent:'center'},
  button: {height:54,borderRadius:15,backgroundColor:colors.primary,alignItems:'center',justifyContent:'center',marginTop:22},
  pressed:{opacity:.82},
  buttonText:{color:colors.onPrimary,fontSize:15,fontWeight:'600'},
  link:{alignItems:'center',paddingVertical:16},
  linkText:{color:colors.primaryForeground,fontSize:14,fontWeight:'500'},
  terms:{color:colors.muted,fontSize:12,lineHeight:18,textAlign:'center',marginTop:15},
});
