import React, { useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, Pressable, StyleSheet, View } from 'react-native';
import { AppText as Text, AppTextInput as TextInput } from '../../src/Typography';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { supabase } from '../../src/supabase';
import { colors } from '../../src/theme';
import { friendlyErrorMessage } from '../../src/errorHandling';

export default function ForgotPasswordScreen() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!email.trim()) return Alert.alert('Email required', 'Enter your work email.');
    setBusy(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim());
      if (error) {
        Alert.alert('Could not send reset email', friendlyErrorMessage(error, 'We couldn’t send the reset link. Please try again.'));
      } else {
        Alert.alert('Check your email', 'A password reset link has been sent.', [{ text: 'OK', onPress: () => router.back() }]);
      }
    } catch (error) {
      Alert.alert('Could not send reset email', friendlyErrorMessage(error, 'We couldn’t send the reset link. Please try again.'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <SafeAreaView style={styles.safe}><KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.container}>
      <View style={styles.card}><Text style={styles.title}>Reset password</Text><Text style={styles.subtitle}>We’ll email you a secure reset link.</Text>
      <Text style={styles.label}>Work email</Text><TextInput value={email} onChangeText={setEmail} style={styles.input} autoCapitalize="none" keyboardType="email-address" placeholder="you@business.com" placeholderTextColor={colors.muted} />
      <Pressable onPress={submit} disabled={busy} style={styles.button}><Text style={styles.buttonText}>{busy ? 'Sending…' : 'Send reset link'}</Text></Pressable>
      <Pressable onPress={() => router.back()} style={styles.link}><Text style={styles.linkText}>Back to sign in</Text></Pressable></View>
    </KeyboardAvoidingView></SafeAreaView>
  );
}
const styles = StyleSheet.create({safe:{flex:1,backgroundColor:colors.background},container:{flex:1,justifyContent:'center',padding:24},card:{backgroundColor:colors.card,borderRadius:24,padding:20,borderWidth:1,borderColor:colors.border},title:{fontSize:25,fontWeight:'600',color:colors.text},subtitle:{fontSize:14,color:colors.muted,marginTop:6,marginBottom:18},label:{fontSize:13,fontWeight:'500',color:colors.text,marginBottom:8},input:{height:54,borderRadius:14,borderWidth:1,borderColor:colors.border,backgroundColor:colors.card,paddingHorizontal:14,fontSize:16,color:colors.text},button: {height:54,borderRadius:14,backgroundColor:colors.primary,alignItems:'center',justifyContent:'center',marginTop:18},buttonText:{color:colors.onPrimary,fontSize:16,fontWeight:'600'},link:{alignItems:'center',padding:14},linkText:{color:colors.primaryForeground,fontWeight:'500'}});
