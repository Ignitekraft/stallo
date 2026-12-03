import React, { useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as SecureStore from 'expo-secure-store';
import { router, useLocalSearchParams } from 'expo-router';
import { AppIcon as Ionicons } from '../../src/AppIcon';
import { supabase } from '../../src/supabase';
import { useAuth } from '../../src/auth';
import { getNativeWorkspace } from '../../src/workspace';
import { colors } from '../../src/theme';
import { LoadingState } from '../../src/LoadingState';
import { PinKeypad } from '../../src/PinKeypad';
import { AppText as Text, AppTextInput as TextInput } from '../../src/Typography';
import { loginPinStorageKey } from '../../src/security';
import { useThemePreference, type ThemePreference } from '../../src/ThemePreference';
import { friendlyErrorMessage } from '../../src/errorHandling';

const screens: Record<string,{title:string;table:string;select:string;order:string;searchFields:string[]}>={
  customers:{title:'Customers',table:'customers',select:'id,name,email,phone,balance,total_spent',order:'name',searchFields:['name','email','phone']},
  accounting:{title:'Accounting',table:'accounting_journals',select:'id,entry_date,description,source_type,status,branch_name',order:'entry_date',searchFields:['description','source_type','status']},
  team:{title:'Team',table:'organization_members',select:'id,user_id,role,display_name,invited_email',order:'created_at',searchFields:['role','display_name','invited_email']},
  services:{title:'Services',table:'services',select:'id,name,price,description,duration_minutes,active',order:'name',searchFields:['name','description']},
  bookings:{title:'Bookings',table:'bookings',select:'id,scheduled_at,status,customer_name,service_id,duration_minutes,staff_name',order:'scheduled_at',searchFields:['customer_name','staff_name','status']},
  inventory:{title:'Stock take',table:'inventory',select:'id,current_stock,reorder_point,branch_name,products(name,sku)',order:'branch_name',searchFields:['branch_name']},
  budgets:{title:'Budgets',table:'budget_envelopes',select:'id,name,allocation_type,allocation_value,budget_amount,spent_amount,is_active,notes',order:'name',searchFields:['name','allocation_type','notes']},
  audit:{title:'Audit trail',table:'admin_actions',select:'id,action_type,details,created_at',order:'created_at',searchFields:['action_type','details']},
  eod:{title:'End of day',table:'cash_sessions',select:'id,status,opening_balance,closing_balance,opened_at,closed_at',order:'opened_at',searchFields:['status']},
  profit:{title:'Profitability',table:'product_velocity',select:'product_id,name,sku,revenue_30d,units_sold_30d',order:'revenue_30d',searchFields:['name','sku']},
};

export function WorkspaceScreen({ screenOverride }: { screenOverride?: string }){
  const params=useLocalSearchParams<{screen:string}>(); const key=screenOverride ?? String(params.screen||'customers'); const config=screens[key];
  const {user}=useAuth(); const {preference,setPreference}=useThemePreference(); const [org,setOrg]=useState<string|null>(null); const [rows,setRows]=useState<any[]>([]); const [query,setQuery]=useState(''); const [refreshing,setRefreshing]=useState(false); const [loading,setLoading]=useState(true);
  const [businessName,setBusinessName]=useState(''); const [currency,setCurrency]=useState('NGN'); const [taxRate,setTaxRate]=useState('0');
  const [loginPin,setLoginPin]=useState<string|null>(null); const [transactionPinConfigured,setTransactionPinConfigured]=useState(false);
  const [loginPinModalVisible,setLoginPinModalVisible]=useState(false); const [transactionPinModalVisible,setTransactionPinModalVisible]=useState(false);

  const load=async()=>{
    if(!user)return;
    setLoading(true);
    setRows([]);
    try {
      const ws=await getNativeWorkspace(user.id);
      setOrg(ws.organizationId);
      if(key==='settings'){
        const [{data:hasTransactionPin,error:transactionPinError},storedLoginPin]=await Promise.all([
          supabase.rpc('wallet_has_transaction_pin'),
          SecureStore.getItemAsync(loginPinStorageKey(user.id)),
        ]);
        if(transactionPinError)throw transactionPinError;
        setTransactionPinConfigured(hasTransactionPin===true);
        setLoginPin(storedLoginPin);
        if(ws.organizationId){
          const {data,error}=await supabase.from('organization_settings').select('business_name,currency,tax_rate').eq('organization_id',ws.organizationId).maybeSingle();
          if(error)throw error;
          setBusinessName(data?.business_name||ws.organizationName||'');
          setCurrency(data?.currency||'NGN');
          setTaxRate(String(data?.tax_rate??0));
        }else setBusinessName(ws.organizationName||'');
        return;
      }
      if(!ws.organizationId){setRows([]);return;}
      if(!config){setRows([]);return;}
      if(config.table==='product_velocity') {
        const {data:products,error:productError}=await supabase.from('products').select('id').eq('organization_id',ws.organizationId);
        if(productError)throw productError;
        const productIds=(products??[]).map((product)=>product.id);
        if(productIds.length===0){setRows([]);return;}
        const {data,error}=await supabase.from('product_velocity').select(config.select).in('product_id',productIds).order(config.order,{ascending:false}).limit(250);
        if(error)throw error;
        setRows((data??[]) as any[]);
        return;
      }
      const {data,error}=await supabase.from(config.table as any).select(config.select).eq('organization_id',ws.organizationId).order(config.order,{ascending:false}).limit(250);
      if(error)throw error;
      setRows((data??[]) as any[]);
    } catch(error) {
      console.error(`Could not load ${config?.title??key}:`,error);
      Alert.alert('Could not load',friendlyErrorMessage(error,`We couldn’t load ${config?.title.toLowerCase()??'this screen'}. Pull down to try again.`));
    } finally {setLoading(false);setRefreshing(false);}
  };
  useEffect(()=>{void load();},[user?.id,key]);
  const saveSettings=async()=>{if(!org)return;try{const {error}=await supabase.from('organization_settings').upsert({organization_id:org,business_name:businessName.trim(),currency:currency.trim().toUpperCase(),tax_rate:Number(taxRate)||0},{onConflict:'organization_id'});if(error)throw error;Alert.alert('Saved','Workspace settings updated.');}catch(error){console.error('Could not save workspace settings:',error);Alert.alert('Could not save',friendlyErrorMessage(error,'We couldn’t save your workspace settings. Please try again.'));}};
  const verifyWalletPin=async(pin:string)=>{
    if(!org)return false;
    const {data,error}=await supabase.functions.invoke('wallet',{body:{action:'verify-pin',organization_id:org,transaction_pin:pin}});
    if(error){
      if(error.context instanceof Response){
        const detail=await error.context.clone().json().catch(()=>null) as {error?:string}|null;
        throw new Error(detail?.error||`Wallet request failed (${error.context.status})`);
      }
      throw error;
    }
    return data?.valid===true;
  };
  const savePreference=async(value:ThemePreference)=>{
    try{await setPreference(value);}catch(error){Alert.alert('Could not save appearance',friendlyErrorMessage(error,'We couldn’t save your appearance preference. Please try again.'));}
  };
  const filtered=useMemo(()=>{const q=query.trim().toLowerCase();if(!q)return rows;return rows.filter(row=>config?.searchFields.some(field=>String(row[field]??'').toLowerCase().includes(q)));},[rows,query,config]);

  if(key==='settings')return (
    <SafeAreaView edges={['top']} style={styles.safe}>
      <View style={styles.header}>
        <Pressable onPress={()=>router.back()} style={styles.back}><Ionicons name="chevron-back" size={22} color={colors.text}/></Pressable>
        <Text style={styles.title}>Settings</Text>
      </View>
      {loading?<LoadingState label="Loading workspace settings" variant="settings"/>:<ScrollView contentContainerStyle={styles.settingsContent}>
        <View style={styles.settingsHero}>
          <View style={styles.settingsIcon}><Ionicons name="business-outline" size={24} color={colors.brandText}/></View>
          <View style={{flex:1}}><Text style={styles.settingsHeroTitle}>Workspace profile</Text><Text style={styles.settingsHeroMeta}>This information identifies your business across Stallo.</Text></View>
        </View>
        <View style={styles.formCard}>
          <Text style={styles.label}>Business name</Text><TextInput value={businessName} onChangeText={setBusinessName} style={styles.input} placeholder="Business name"/>
          <Text style={styles.label}>Currency</Text><TextInput value={currency} onChangeText={setCurrency} autoCapitalize="characters" style={styles.input} placeholder="NGN"/>
          <Text style={styles.label}>Tax rate (%)</Text><TextInput value={taxRate} onChangeText={setTaxRate} keyboardType="decimal-pad" style={styles.input} placeholder="0"/>
        </View>
        <Pressable onPress={saveSettings} style={styles.primary}><Text style={styles.primaryText}>Save changes</Text></Pressable>
        <View style={styles.formCard}>
          <Text style={styles.sectionTitle}>Appearance</Text>
          <Text style={styles.sectionDescription}>Choose how Stallo looks on this device.</Text>
          <View style={styles.preferenceChoices}>
            {(['light','dark','system'] as const).map((value)=>(
              <Pressable key={value} accessibilityRole="button" accessibilityState={{selected:preference===value}} onPress={()=>void savePreference(value)} style={[styles.preferenceOption,preference===value&&styles.preferenceOptionActive]}>
                <Text style={[styles.preferenceOptionText,preference===value&&styles.preferenceOptionTextActive]}>{value[0].toUpperCase()+value.slice(1)}</Text>
              </Pressable>
            ))}
          </View>
        </View>
        <View style={styles.formCard}>
          <Text style={styles.sectionTitle}>Security</Text>
          <View style={styles.securityRow}>
            <View style={styles.securityCopy}><Text style={styles.securityTitle}>Login PIN</Text><Text style={styles.sectionDescription}>Six-digit device unlock code</Text></View>
            <Pressable onPress={()=>setLoginPinModalVisible(true)} style={styles.securityAction}><Text style={styles.securityActionText}>{loginPin?'Change':'Set up'}</Text></Pressable>
          </View>
          <View style={styles.securityDivider}/>
          <View style={styles.securityRow}>
            <View style={styles.securityCopy}><Text style={styles.securityTitle}>Transaction PIN</Text><Text style={styles.sectionDescription}>Four digits, required to authorize wallet purchases</Text></View>
            <Pressable disabled={!org} onPress={()=>setTransactionPinModalVisible(true)} style={[styles.securityAction,!org&&styles.actionDisabled]}><Text style={styles.securityActionText}>{transactionPinConfigured?'Change':'Set up'}</Text></Pressable>
          </View>
        </View>
      </ScrollView>}
      <PinKeypad
        mode={loginPin?'change':'setup'}
        confirmNewPin={false}
        title={loginPin?'Enter current login PIN':'Create login PIN'}
        description="This PIN unlocks Stallo on this device."
        variant="modal"
        visible={loginPinModalVisible}
        onVerify={async(pin)=>pin===loginPin}
        onSet={async(pin)=>{
          if(!user)throw new Error('You must be signed in to change your login PIN.');
          await SecureStore.setItemAsync(loginPinStorageKey(user.id),pin);
          setLoginPin(pin);
        }}
        onComplete={()=>setLoginPinModalVisible(false)}
        onCancel={()=>setLoginPinModalVisible(false)}
      />
      <PinKeypad
        mode={transactionPinConfigured?'change':'setup'}
        pinLength={4}
        title={transactionPinConfigured?'Enter current transaction PIN':'Create transaction PIN'}
        description="Your four-digit PIN is securely verified for wallet purchases."
        variant="modal"
        visible={transactionPinModalVisible}
        onVerify={verifyWalletPin}
        onSet={async(pin,currentPin)=>{
          const {data:pinSaved,error}=await supabase.rpc('wallet_set_transaction_pin',{_pin:pin,_current_pin:currentPin??null});
          if(error)throw error;
          if(pinSaved!==true)throw new Error('Transaction PIN change was not authorized.');
          setTransactionPinConfigured(true);
        }}
        onComplete={()=>setTransactionPinModalVisible(false)}
        onCancel={()=>setTransactionPinModalVisible(false)}
      />
    </SafeAreaView>
  );
  if(!config)return <SafeAreaView style={styles.safe}><Text style={{padding:20}}>Screen unavailable</Text></SafeAreaView>;

  return <SafeAreaView edges={['top']} style={styles.safe}><View style={styles.header}><Pressable onPress={()=>router.back()} style={styles.back}><Ionicons name="chevron-back" size={22} color={colors.text}/></Pressable><Text style={styles.title}>{config.title}</Text></View><View style={styles.searchWrap}><Ionicons name="search" size={17} color={colors.muted}/><TextInput value={query} onChangeText={setQuery} placeholder={`Search ${config.title.toLowerCase()}`} style={styles.search}/></View><FlatList data={filtered} refreshing={refreshing} onRefresh={()=>{setRefreshing(true);void load();}} keyExtractor={(row,index)=>String(row.id||row.user_id||index)} contentContainerStyle={styles.list} ListEmptyComponent={loading?<LoadingState label={`Loading ${config.title.toLowerCase()}`} variant="list" itemType="workspace" count={5}/>:<View style={styles.empty}><Text style={styles.emptyTitle}>No {config.title.toLowerCase()} found</Text><Text style={styles.emptyHint}>New records will appear here as your workspace grows.</Text></View>} renderItem={({item})=><View style={styles.card}>{key==='customers'?<><View style={{flex:1}}><Text style={styles.cardTitle}>{item.name}</Text><Text style={styles.cardMeta}>{item.email||item.phone||'No contact details'}</Text></View><Text style={styles.cardValue}>₦{Number(item.balance||0).toLocaleString()}</Text></>:key==='team'?<><View style={{flex:1}}><Text style={styles.cardTitle}>{item.display_name||item.invited_email||item.user_id||'Team member'}</Text><Text style={styles.cardMeta}>{item.role}</Text></View></>:key==='inventory'?<><View style={{flex:1}}><Text style={styles.cardTitle}>{item.products?.name||'Inventory item'}</Text><Text style={styles.cardMeta}>{item.products?.sku||item.branch_name}</Text></View><Text style={styles.cardValue}>{item.current_stock}</Text></>:key==='budgets'?<><View style={{flex:1}}><Text style={styles.cardTitle}>{item.name}</Text><Text style={styles.cardMeta}>{`${item.allocation_type} · ${Number(item.allocation_value||0).toLocaleString()}${item.allocation_type==='percentage'?'%':''} allocated`}</Text></View><View style={{alignItems:'flex-end'}}><Text style={styles.cardValue}>₦{Number(item.budget_amount||0).toLocaleString()}</Text><Text style={styles.cardMeta}>₦{Number(item.spent_amount||0).toLocaleString()} spent</Text></View></>:<><View style={{flex:1}}><Text style={styles.cardTitle}>{item.name||item.description||item.action_type||item.status||item.customer_name||item.action||item.entry_date||item.scheduled_at||item.id}</Text><Text style={styles.cardMeta}>{item.branch_name||item.source_type||item.staff_name||item.type||item.entity_type||item.status||item.service_name||''}</Text></View><Text style={styles.cardValue}>{item.amount!=null?`₦${Number(item.amount).toLocaleString()}`:item.revenue_30d!=null?`₦${Number(item.revenue_30d).toLocaleString()}`:item.total_amount!=null?`₦${Number(item.total_amount).toLocaleString()}`:item.price!=null?`₦${Number(item.price).toLocaleString()}`:''}</Text></>}</View>} /></SafeAreaView>;
}

export default WorkspaceScreen;

const styles=StyleSheet.create({safe:{flex:1,backgroundColor:colors.background},header:{height:65,backgroundColor:colors.card,borderBottomWidth:1,borderBottomColor:colors.border,paddingHorizontal:16,flexDirection:'row',alignItems:'center'},back:{width:40,height:40,borderRadius:12,alignItems:'center',justifyContent:'center',marginRight:8},title:{fontSize:22,fontWeight:'600',color:colors.text},searchWrap:{height:48,margin:12,borderRadius:14,borderWidth:1,borderColor:colors.border,backgroundColor:colors.card,paddingHorizontal:12,flexDirection:'row',alignItems:'center',gap:8},search:{flex:1,fontSize:15,color:colors.text},list:{padding:12,gap:8,paddingBottom:40},card:{minHeight:72,backgroundColor:colors.card,borderRadius:16,borderWidth:1,borderColor:colors.border,padding:14,flexDirection:'row',alignItems:'center'},cardTitle:{fontSize:15,fontWeight:'600',color:colors.text},cardMeta:{fontSize:12,color:colors.muted,marginTop:5},cardValue:{fontSize:14,fontWeight:'600',color:colors.primaryForeground,marginLeft:12},empty:{alignItems:'center',padding:40},emptyTitle:{fontSize:15,color:colors.muted},emptyHint:{fontSize:12,color:colors.muted,marginTop:6,textAlign:'center'},settingsContent:{padding:16,gap:14,paddingBottom:40},settingsHero:{minHeight:92,borderRadius:18,backgroundColor:colors.brandSurface,padding:16,flexDirection:'row',alignItems:'center'},settingsIcon:{width:48,height:48,borderRadius:16,backgroundColor:colors.brandSurfaceSecondary,alignItems:'center',justifyContent:'center',marginRight:12},settingsHeroTitle:{fontSize:17,fontWeight:'700',color:colors.brandText},settingsHeroMeta:{fontSize:12,lineHeight:18,color:colors.secondaryText,marginTop:4},formCard:{backgroundColor:colors.card,borderRadius:18,borderWidth:1,borderColor:colors.border,padding:14,gap:4},label:{fontSize:13,fontWeight:'600',color:colors.text,marginTop:8},input:{height:52,borderRadius:14,borderWidth:1,borderColor:colors.border,backgroundColor:colors.backgroundSecondary,paddingHorizontal:14,fontSize:15,color:colors.text},primary:{height:54,borderRadius:14,backgroundColor:colors.primary,alignItems:'center',justifyContent:'center',marginTop:14},primaryText:{color:colors.onPrimary,fontSize:15,fontWeight:'600'},sectionTitle:{fontSize:15,fontWeight:'700',color:colors.text},sectionDescription:{fontSize:11,color:colors.muted,marginTop:3},preferenceChoices:{flexDirection:'row',gap:8,marginTop:10},preferenceOption:{flex:1,height:42,borderRadius:12,borderWidth:1,borderColor:colors.border,backgroundColor:colors.backgroundSecondary,alignItems:'center',justifyContent:'center'},preferenceOptionActive:{borderColor:colors.primary,backgroundColor:colors.primarySoft},preferenceOptionText:{fontSize:12,fontWeight:'600',color:colors.muted},preferenceOptionTextActive:{color:colors.primaryForeground},securityRow:{minHeight:55,flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:12,marginTop:5},securityCopy:{flex:1},securityTitle:{fontSize:13,fontWeight:'600',color:colors.text},securityAction:{minHeight:36,minWidth:74,paddingHorizontal:12,borderRadius:11,backgroundColor:colors.primarySoft,alignItems:'center',justifyContent:'center'},securityActionText:{fontSize:11,fontWeight:'700',color:colors.primaryForeground},securityDivider:{height:StyleSheet.hairlineWidth,backgroundColor:colors.border,marginVertical:6},actionDisabled:{opacity:0.45}});
