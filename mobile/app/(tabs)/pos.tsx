import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Animated, FlatList, Image, Modal, PanResponder, Pressable, ScrollView, StyleSheet, View, useColorScheme, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Crypto from 'expo-crypto';
import { AppIcon as Ionicons } from '../../src/AppIcon';
import { supabase } from '../../src/supabase';
import { useAuth } from '../../src/auth';
import { getNativeWorkspace, type PosDiscountMode } from '../../src/workspace';
import { colors, useIconTileColors } from '../../src/theme';
import { LoadingState } from '../../src/LoadingState';
import { AppText as Text, AppTextInput as TextInput } from '../../src/Typography';
import { friendlyErrorMessage } from '../../src/errorHandling';
import { TransactionSuccessModal, type TransactionReceipt } from '../../src/TransactionSuccessModal';

type Product = { id:string; name:string; sku:string|null; barcode:string|null; image_url?:string|null; base_price:number; inventory?:{current_stock:number;branch_name:string}[] };
type Service = { id:string; name:string; description:string|null; duration_minutes:number; price:number; service_categories:{name:string|null}|{name:string|null}[]|null };
type Line = { product:Product; quantity:number };
type Customer = { id:string; name:string; email:string|null; phone:string|null; phone_whatsapp:string|null };
type ParkedOrder = {
  id:string;
  reference_id:string|null;
  subtotal:number;
  tax:number;
  discount:number;
  total_amount:number;
  created_at:string;
  payment_method:string|null;
  source_channel:string|null;
  customer:Customer|Customer[]|null;
};
type PaymentMethod='CASH'|'CARD'|'TRANSFER'|'POS'|'CREDIT';
type ServicePaymentMethod=Exclude<PaymentMethod,'POS'>;
type CommerceSource='POS'|'ONLINE'|'WHATSAPP'|'FACEBOOK'|'INSTAGRAM'|'TIKTOK';
type CheckoutDraft = {
  cart:Line[];
  selectedCustomer:Customer|null;
  paymentMethod:PaymentMethod;
  sourceChannel:CommerceSource;
  discountInput:string;
  discountMode?:PosDiscountMode;
  dueDate:string;
};
type SelectionPicker='payment'|'source'|null;

const scannerStyles=StyleSheet.create({
  header:{height:78,paddingHorizontal:20,justifyContent:'space-between'},
  headerContent:{flex:1,flexDirection:'row',alignItems:'center',gap:12},
  headerIcon:{width:40,height:40,borderRadius:13,backgroundColor:colors.brandSurfaceSecondary,alignItems:'center',justifyContent:'center'},
  subtitle:{fontSize:11,color:colors.brandText,opacity:0.76,marginTop:3},
  closeButton:{width:44,height:44,borderRadius:14,backgroundColor:'rgba(0,0,0,0.18)',alignItems:'center',justifyContent:'center'},
  cameraStage:{flex:1,backgroundColor:'#000000',overflow:'hidden'},
  guide:{...StyleSheet.absoluteFillObject,alignItems:'center',justifyContent:'center',paddingBottom:36,gap:16},
  frame:{width:'82%',height:156,borderWidth:1,borderColor:'rgba(255,255,255,0.3)',borderRadius:20,alignItems:'center',justifyContent:'center'},
  corner:{position:'absolute',width:24,height:24,borderColor:'#00FEE0'},
  cornerTopLeft:{top:-1,left:-1,borderTopWidth:3,borderLeftWidth:3,borderTopLeftRadius:11},
  cornerTopRight:{top:-1,right:-1,borderTopWidth:3,borderRightWidth:3,borderTopRightRadius:11},
  cornerBottomLeft:{bottom:-1,left:-1,borderBottomWidth:3,borderLeftWidth:3,borderBottomLeftRadius:11},
  cornerBottomRight:{bottom:-1,right:-1,borderBottomWidth:3,borderRightWidth:3,borderBottomRightRadius:11},
  scanLine:{width:'82%',height:2,borderRadius:1,backgroundColor:'#00FEE0',opacity:0.8},
  hint:{maxWidth:300,paddingHorizontal:20,textAlign:'center',fontSize:14,fontWeight:'600',color:colors.brandText},
  footer:{position:'absolute',left:0,right:0,bottom:24,alignItems:'center'},
  footerText:{fontSize:12,color:colors.brandText,opacity:0.7},
});

const paymentOptions:{value:PaymentMethod;label:string}[]=[
  {value:'CASH',label:'Cash'},
  {value:'CARD',label:'Card'},
  {value:'TRANSFER',label:'Bank transfer'},
  {value:'POS',label:'POS terminal'},
  {value:'CREDIT',label:'Credit / on account'},
];
const servicePaymentOptions:{value:ServicePaymentMethod;label:string}[]=[
  {value:'CASH',label:'Cash'},
  {value:'CARD',label:'Card'},
  {value:'TRANSFER',label:'Bank transfer'},
  {value:'CREDIT',label:'Credit / on account'},
];
const sourceOptions:{value:CommerceSource;label:string}[]=[
  {value:'POS',label:'Offline Store'},
  {value:'ONLINE',label:'Online Store (Website)'},
  {value:'WHATSAPP',label:'WhatsApp'},
  {value:'FACEBOOK',label:'Facebook'},
  {value:'INSTAGRAM',label:'Instagram'},
  {value:'TIKTOK',label:'TikTok'},
];

function isValidDate(value:string) {
  const match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if(!match)return false;
  const date=new Date(Date.UTC(Number(match[1]),Number(match[2])-1,Number(match[3])));
  return date.getUTCFullYear()===Number(match[1])&&date.getUTCMonth()===Number(match[2])-1&&date.getUTCDate()===Number(match[3]);
}

function isCheckoutDraft(value:unknown):value is CheckoutDraft {
  if(!value||typeof value!=='object')return false;
  const draft=value as Partial<CheckoutDraft>;
  const validCustomer=(customer:unknown):customer is Customer|null=>{
    if(customer===null)return true;
    if(!customer||typeof customer!=='object')return false;
    const item=customer as Partial<Customer>;
    return typeof item.id==='string'&&typeof item.name==='string'&&
      (typeof item.email==='string'||item.email===null)&&
      (typeof item.phone==='string'||item.phone===null)&&
      (typeof item.phone_whatsapp==='string'||item.phone_whatsapp===null);
  };
  const validLines=Array.isArray(draft.cart)&&draft.cart.every((line)=>{
    if(!line||typeof line!=='object'||!('product' in line))return false;
    const item=line as Line;
    return Number.isInteger(item.quantity)&&item.quantity>0&&
      typeof item.product?.id==='string'&&typeof item.product.name==='string'&&
      typeof item.product.base_price==='number'&&
      (item.product.inventory===undefined||Array.isArray(item.product.inventory));
  });
  return validLines&&validCustomer(draft.selectedCustomer)&&
    (draft.paymentMethod==='CASH'||draft.paymentMethod==='CARD'||draft.paymentMethod==='TRANSFER'||draft.paymentMethod==='POS'||draft.paymentMethod==='CREDIT')&&
    (draft.sourceChannel===undefined||sourceOptions.some(option=>option.value===draft.sourceChannel))&&
    (draft.discountMode===undefined||draft.discountMode==='AMOUNT'||draft.discountMode==='PERCENT')&&
    typeof draft.discountInput==='string'&&typeof draft.dueDate==='string';
}

function discountAmountFromInput(value:string,mode:PosDiscountMode,subtotal:number) {
  const amount=Number(value);
  if(!Number.isFinite(amount))return amount;
  return mode==='PERCENT'?Number((subtotal*amount/100).toFixed(2)):amount;
}

function discountInputFromAmount(amount:number,mode:PosDiscountMode,subtotal:number) {
  if(!Number.isFinite(amount))return '0';
  if(mode==='AMOUNT'||subtotal<=0)return String(amount);
  return String(Number((amount/subtotal*100).toFixed(6)));
}

function parkedCustomerName(order:ParkedOrder) {
  return Array.isArray(order.customer)?order.customer[0]?.name:order.customer?.name;
}

export default function POSScreen() {
  const iconTileColors = useIconTileColors();
  const isDark = useColorScheme() === 'dark';
  const { user } = useAuth();
  const { height: windowHeight } = useWindowDimensions();
  const minCartPanelHeight=Math.min(180,windowHeight*0.3);
  const maxScreenCartPanelHeight=Math.min(430,windowHeight*0.62);
  const [cartContentHeight,setCartContentHeight]=useState<number|null>(null);
  const hasMeasuredCartContent=cartContentHeight!==null&&cartContentHeight>minCartPanelHeight;
  const maxCartPanelHeight=hasMeasuredCartContent?Math.min(maxScreenCartPanelHeight,cartContentHeight+33):maxScreenCartPanelHeight;
  const initialCartPanelHeight=Math.min(maxCartPanelHeight,Math.max(minCartPanelHeight,Math.min(380,Math.max(220,windowHeight*0.44))));
  const cartPanelHeight=useRef(new Animated.Value(initialCartPanelHeight)).current;
  const cartPanelHeightRef=useRef(initialCartPanelHeight);
  const cartPanelBounds=useRef({min:minCartPanelHeight,max:maxCartPanelHeight});
  const panelDragStartHeight=useRef(initialCartPanelHeight);
  const [permission, requestPermission] = useCameraPermissions();
  const [organizationId,setOrganizationId]=useState<string|null>(null);
  const [branchName,setBranchName]=useState('__ALL__');
  const [query,setQuery]=useState('');
  const [catalogMode,setCatalogMode]=useState<'products'|'services'>('products');
  const [products,setProducts]=useState<Product[]>([]);
  const [services,setServices]=useState<Service[]>([]);
  const [catalogLoading,setCatalogLoading]=useState(true);
  const [cart,setCart]=useState<Line[]>([]);
  const [scanner,setScanner]=useState(false);
  const barcodeLookupInProgress=useRef(false);
  const [busy,setBusy]=useState(false);
  const [paymentMethod,setPaymentMethod]=useState<PaymentMethod>('CASH');
  const [discountMode,setDiscountMode]=useState<PosDiscountMode>('AMOUNT');
  const discountModeRef=useRef<PosDiscountMode>('AMOUNT');
  const previousDiscountMode=useRef(discountMode);
  const [bookingPaymentMethod,setBookingPaymentMethod]=useState<ServicePaymentMethod>('CASH');
  const [sourceChannel,setSourceChannel]=useState<CommerceSource>('POS');
  const [selectionPicker,setSelectionPicker]=useState<SelectionPicker>(null);
  const [currency,setCurrency]=useState('₦');
  const [businessName,setBusinessName]=useState('Stallo');
  const [configuredTaxRate,setConfiguredTaxRate]=useState(0);
  const [taxLabel,setTaxLabel]=useState('VAT');
  const [discountInput,setDiscountInput]=useState('0');
  const [dueDate,setDueDate]=useState('');
  const [customers,setCustomers]=useState<Customer[]>([]);
  const [selectedCustomer,setSelectedCustomer]=useState<Customer|null>(null);
  const [customerQuery,setCustomerQuery]=useState('');
  const [customerPickerVisible,setCustomerPickerVisible]=useState(false);
  const [customersLoading,setCustomersLoading]=useState(false);
  const [bookingVisible,setBookingVisible]=useState(false);
  const [bookingService,setBookingService]=useState<Service|null>(null);
  const [bookingName,setBookingName]=useState('');
  const [bookingEmail,setBookingEmail]=useState('');
  const [bookingDate,setBookingDate]=useState('');
  const [bookingTime,setBookingTime]=useState('');
  const [bookingSaving,setBookingSaving]=useState(false);
  const [parkedOrders,setParkedOrders]=useState<ParkedOrder[]>([]);
  const [parkedVisible,setParkedVisible]=useState(false);
  const [parkedLoading,setParkedLoading]=useState(false);
  const [receipt,setReceipt]=useState<TransactionReceipt|null>(null);
  const [draftReadyKey,setDraftReadyKey]=useState<string|null>(null);
  const draftSaveWarningShown=useRef(false);
  const draftKey=organizationId&&user?.id?`tapkobo:pos-draft:${user.id}:${organizationId}`:null;

  useEffect(()=>{
    cartPanelBounds.current={min:minCartPanelHeight,max:maxCartPanelHeight};
    const height=Math.min(maxCartPanelHeight,Math.max(minCartPanelHeight,cartPanelHeightRef.current));
    cartPanelHeightRef.current=height;
    cartPanelHeight.setValue(height);
  },[maxCartPanelHeight,minCartPanelHeight]);

  const panelPanResponder=useMemo(()=>PanResponder.create({
    onMoveShouldSetPanResponder:(_,gesture)=>
      Math.abs(gesture.dy)>6&&Math.abs(gesture.dy)>Math.abs(gesture.dx)*1.2,
    onPanResponderGrant:()=>{panelDragStartHeight.current=cartPanelHeightRef.current;},
    onPanResponderMove:(_,gesture)=>{
      const {min,max}=cartPanelBounds.current;
      const height=Math.min(max,Math.max(min,panelDragStartHeight.current-gesture.dy));
      cartPanelHeightRef.current=height;
      cartPanelHeight.setValue(height);
    },
    onPanResponderTerminationRequest:()=>false,
  }),[cartPanelHeight]);

  useFocusEffect(useCallback(()=>{
    if(!user?.id)return;
    let active=true;
    void (async()=>{
      const ws=await getNativeWorkspace(user.id);
      if(!active)return;
      discountModeRef.current=ws.posDiscountMode;
      setOrganizationId(ws.organizationId);
      setBranchName(ws.branchName);
      setCurrency(ws.currency);
      setBusinessName(ws.organizationName);
      setConfiguredTaxRate(ws.taxRate);
      setTaxLabel(ws.taxLabel);
      setDiscountMode(ws.posDiscountMode);
      if(!ws.organizationId)setCatalogLoading(false);
    })().catch((error)=>{
      if(!active)return;
      console.error('Could not load workspace for sale:',error);
      Alert.alert('Workspace unavailable',friendlyErrorMessage(error,'We couldn’t load your workspace. Please try again.'));
      setCatalogLoading(false);
    });
    return()=>{active=false;};
  },[user?.id]));

  useFocusEffect(useCallback(()=>{
    if(!organizationId)return;
    let active=true;
    const refreshDiscountMode=async()=>{
      const {data,error}=await supabase.from('organization_settings').select('pos_discount_mode').eq('organization_id',organizationId).maybeSingle();
      if(error)throw error;
      if(active){
        const mode=data?.pos_discount_mode==='PERCENT'?'PERCENT':'AMOUNT';
        discountModeRef.current=mode;
        setDiscountMode(mode);
      }
    };
    void refreshDiscountMode().catch((error:unknown)=>{
      console.error('Could not refresh POS discount preference:',error);
      if(active)Alert.alert('POS discount setting unavailable',friendlyErrorMessage(error,'We couldn’t load the discount preference. Try again.'));
    });
    return()=>{active=false;};
  },[organizationId]));

  useEffect(()=>{
    if(!draftKey){
      setCart([]);
      setSelectedCustomer(null);
      setDraftReadyKey(null);
      return;
    }
    let active=true;
    setCart([]);
    setSelectedCustomer(null);
    setDraftReadyKey(null);
    AsyncStorage.getItem(draftKey).then((raw)=>{
      if(!active||!raw)return;
      const saved:unknown=JSON.parse(raw);
      if(!isCheckoutDraft(saved))throw new Error('The saved sale has an invalid format.');
      const savedSubtotal=saved.cart.reduce((sum,line)=>sum+Number(line.product.base_price||0)*line.quantity,0);
      const savedMode=saved.discountMode??'AMOUNT';
      const savedDiscountAmount=discountAmountFromInput(saved.discountInput,savedMode,savedSubtotal);
      setCart(saved.cart);
      setSelectedCustomer(saved.selectedCustomer);
      setPaymentMethod(saved.paymentMethod);
      setSourceChannel(saved.sourceChannel??'POS');
      const currentMode=discountModeRef.current;
      setDiscountInput(savedMode===currentMode?saved.discountInput:discountInputFromAmount(savedDiscountAmount,currentMode,savedSubtotal));
      setDueDate(saved.dueDate);
    }).catch((error:unknown)=>{
      console.error('Could not restore the saved sale:',error);
      if(active)Alert.alert('Saved sale unavailable',friendlyErrorMessage(error,'We couldn’t restore your saved sale. You can start a new one.'));
    }).finally(()=>{
      if(active)setDraftReadyKey(draftKey);
    });
    return()=>{active=false;};
  },[draftKey]);

  useEffect(()=>{
    if(!draftKey||draftReadyKey!==draftKey||previousDiscountMode.current!==discountMode)return;
    const draft:CheckoutDraft={cart,selectedCustomer,paymentMethod,sourceChannel,discountInput,discountMode,dueDate};
    AsyncStorage.setItem(draftKey,JSON.stringify(draft)).catch((error:unknown)=>{
      console.error('Could not save the sale draft:',error);
      if(!draftSaveWarningShown.current){
        draftSaveWarningShown.current=true;
        Alert.alert('Draft not saved','This sale is only stored in memory and may be lost if you leave the app.');
      }
    });
  },[cart,discountInput,discountMode,draftKey,draftReadyKey,dueDate,paymentMethod,selectedCustomer,sourceChannel]);

  const catalogRequest=useRef(0);
  const searchCatalog=useCallback(async(value:string)=>{
    const requestId=++catalogRequest.current;
    if(!organizationId)return;
    setCatalogLoading(true);
    setProducts([]);
    try {
      let request=supabase.from('products').select('id,name,sku,barcode,image_url,base_price,inventory(current_stock,branch_name)').eq('organization_id',organizationId).order('name').limit(40);
      if(value.trim())request=request.or(`name.ilike.%${value.trim()}%,sku.ilike.%${value.trim()}%,barcode.ilike.%${value.trim()}%`);
      const {data,error}=await request;
      if(error)throw error;
      if(requestId!==catalogRequest.current)return;
      setProducts((data??[]) as Product[]);
    } catch(error) {
      if(requestId!==catalogRequest.current)return;
      console.error('Could not load sale catalogue:',error);
      Alert.alert('Could not load products',friendlyErrorMessage(error,'We couldn’t load products. Pull down to try again.'));
    } finally {if(requestId===catalogRequest.current)setCatalogLoading(false);}
  },[organizationId]);

  useFocusEffect(useCallback(()=>{
    if(!organizationId||catalogMode!=='products')return;
    const timer=setTimeout(()=>{void searchCatalog(query);},query?180:0);
    return()=>{
      clearTimeout(timer);
      catalogRequest.current+=1;
    };
  },[query,organizationId,catalogMode,searchCatalog]));

  useFocusEffect(useCallback(()=>{
    if(!organizationId||catalogMode!=='services')return;
    let active=true;
    setCatalogLoading(true);
    void (async()=>{
      try{
        const {data,error}=await supabase.from('services')
          .select('id,name,description,duration_minutes,price,service_categories(name)')
          .eq('organization_id',organizationId)
          .eq('active',true)
          .order('name')
          .limit(200);
        if(error)throw error;
        if(active)setServices((data??[]) as Service[]);
      }catch(error){
        console.error('Could not load service catalogue:',error);
        if(active)Alert.alert('Could not load services',friendlyErrorMessage(error,'We couldn’t load services. Please try again.'));
      }finally{if(active)setCatalogLoading(false);}
    })();
    return()=>{active=false;};
  },[organizationId,catalogMode]));

  const stockOf=(p:Product)=>{
    const rows=p.inventory??[];
    if(branchName==='__ALL__')return rows.reduce((n,r)=>n+Number(r.current_stock||0),0);
    return Number(rows.find(r=>r.branch_name===branchName)?.current_stock||0);
  };
  const add=(p:Product)=>{
    const stock=stockOf(p);
    if(stock<=0){Alert.alert('Out of stock',`${p.name} has no stock in this branch.`);return;}
    setCart(prev=>{const found=prev.find(l=>l.product.id===p.id);if(found){if(found.quantity>=stock){Alert.alert('Stock limit',`Only ${stock} unit(s) available.`);return prev;}return prev.map(l=>l.product.id===p.id?{...l,quantity:l.quantity+1}:l);}return [...prev,{product:p,quantity:1}]});
  };
  const increaseQuantity=(item:Line)=>{
    const stock=stockOf(item.product);
    if(item.quantity>=stock){Alert.alert('Stock limit',`Only ${stock} unit(s) available for ${item.product.name}.`);return;}
    setCart(prev=>prev.map(line=>line.product.id===item.product.id?{...line,quantity:line.quantity+1}:line));
  };
  const subtotal=useMemo(()=>cart.reduce((n,l)=>n+Number(l.product.base_price||0)*l.quantity,0),[cart]);
  const taxRate=configuredTaxRate;
  const tax=useMemo(()=>Number((subtotal*(Number.isFinite(taxRate)?taxRate:0)/100).toFixed(2)),[subtotal,taxRate]);
  useEffect(()=>{
    if(previousDiscountMode.current===discountMode)return;
    const currentDiscountAmount=discountAmountFromInput(discountInput,previousDiscountMode.current,subtotal);
    setDiscountInput(discountInputFromAmount(currentDiscountAmount,discountMode,subtotal));
    previousDiscountMode.current=discountMode;
  },[discountInput,discountMode,subtotal]);
  const discountValue=discountInput.trim()===''?0:Number(discountInput);
  const discount=discountMode==='PERCENT'?discountAmountFromInput(String(discountValue),discountMode,subtotal):discountValue;
  const displayDiscount=Number.isFinite(discount)?discount:0;
  const total=Math.max(0,Number((subtotal+tax-displayDiscount).toFixed(2)));
  const discountLimit=discountMode==='PERCENT'?100:subtotal;
  const invalidDiscount=!Number.isFinite(discountValue)||discountValue<0||discountValue>discountLimit;
  const discountValidationMessage=discountMode==='PERCENT'
    ?'Enter a discount percentage between 0 and 100.'
    :'Enter a discount no greater than the sale subtotal.';
  const formatAmount=(value:number)=>`${currency}${Number(value||0).toLocaleString(undefined,{maximumFractionDigits:2})}`;

  const refreshCartBeforeCheckout=async()=>{
    if(!organizationId)throw new Error('No workspace is available.');
    const {data,error}=await supabase.from('products')
      .select('id,name,sku,barcode,image_url,base_price,inventory(current_stock,branch_name)')
      .eq('organization_id',organizationId)
      .in('id',cart.map(line=>line.product.id));
    if(error)throw error;

    const currentProducts=new Map((data??[]).map(product=>[product.id,product as Product]));
    const unavailable:string[]=[];
    const insufficientStock:string[]=[];
    const changedPrices:string[]=[];
    const refreshedCart=cart.map(line=>{
      const current=currentProducts.get(line.product.id);
      if(!current){unavailable.push(line.product.name);return line;}
      const stock=stockOf(current);
      if(stock<line.quantity)insufficientStock.push(`${current.name}: ${stock} available, ${line.quantity} in sale`);
      if(Math.round(Number(current.base_price)*100)!==Math.round(Number(line.product.base_price)*100)){
        changedPrices.push(current.name);
      }
      return {...line,product:current};
    });
    setCart(refreshedCart);

    if(unavailable.length||insufficientStock.length||changedPrices.length){
      const reasons=[
        unavailable.length?`No longer available: ${unavailable.join(', ')}`:'',
        insufficientStock.length?`Not enough stock: ${insufficientStock.join('; ')}`:'',
        changedPrices.length?`Price changed for: ${changedPrices.join(', ')}. Review the updated total.`:'',
      ].filter(Boolean);
      Alert.alert('Review the sale',reasons.join('\n'));
      return false;
    }
    return true;
  };

  const loadCustomers=async()=>{
    if(!organizationId)return;
    setCustomersLoading(true);
    try{
      const {data,error}=await supabase.from('customers').select('id,name,email,phone,phone_whatsapp').eq('organization_id',organizationId).order('name').limit(300);
      if(error)throw error;
      setCustomers((data??[]) as Customer[]);
    }catch(error){
      console.error('Could not load customers for checkout:',error);
      Alert.alert('Customers unavailable',friendlyErrorMessage(error,'We couldn’t load your customers. Please try again.'));
    }finally{setCustomersLoading(false);}
  };
  const filteredCustomers=useMemo(()=>{
    const term=customerQuery.trim().toLowerCase();
    return customers.filter(customer=>!term||`${customer.name} ${customer.email??''} ${customer.phone??''}`.toLowerCase().includes(term));
  },[customers,customerQuery]);

  const openServiceBooking=(service:Service)=>{
    const now=new Date();
    setBookingService(service);
    setBookingName('');
    setBookingEmail('');
    setBookingDate(`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`);
    setBookingTime(now.toTimeString().slice(0,5));
    setBookingVisible(true);
  };

  const createServiceBooking=async()=>{
    if(!organizationId||!user||!bookingService)return;
    if(!bookingName.trim()){
      Alert.alert('Customer name required','Enter the customer’s name to create this booking.');
      return;
    }
    if(bookingEmail.trim()&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(bookingEmail.trim())){
      Alert.alert('Check customer email','Enter a valid email address or leave it blank.');
      return;
    }
    const scheduledDate=new Date(`${bookingDate}T${bookingTime}:00`);
    if(!Number.isFinite(scheduledDate.getTime())){
      Alert.alert('Invalid date or time','Enter a valid booking date and time.');
      return;
    }
    const source=sourceChannel==='POS'?'PHYSICAL_OFFICE':sourceChannel==='ONLINE'?'ONLINE_BOOKING':sourceChannel;
    const bookingId=Crypto.randomUUID();
    setBookingSaving(true);
    try{
      const {data,error}=await supabase.rpc('sync_offline_service_booking',{
        _booking_id:bookingId,
        _invoice_id:Crypto.randomUUID(),
        _job_id:Crypto.randomUUID(),
        _organization_id:organizationId,
        _service_id:bookingService.id,
        _customer_name:bookingName.trim(),
        _customer_email:bookingEmail.trim()||null,
        _scheduled_at:scheduledDate.toISOString(),
        _created_at:new Date().toISOString(),
        _expected_service_name:bookingService.name,
        _expected_service_price:Number(bookingService.price),
        _expected_duration_minutes:Number(bookingService.duration_minutes),
        _source_channel:source,
        _expected_payment_method:bookingPaymentMethod,
      });
      if(error){
        if(error.code==='PGRST202'&&/sync_offline_service_booking/i.test(error.message)){
          throw new Error('Booking creation is unavailable. Update the app database migrations and try again.');
        }
        throw error;
      }
      const result=data&&typeof data==='object'&&!Array.isArray(data)?data as {created?:boolean}:null;
      setBookingVisible(false);
      setBookingService(null);
      Alert.alert(result?.created?'Booking created':'Booking already existed','The booking and its service invoice are available in your workspace.');
    }catch(error){
      console.error('Could not create service booking from Sell:',error);
      Alert.alert('Could not create booking',friendlyErrorMessage(error,'The booking could not be saved. Check your connection and try again.'));
    }finally{setBookingSaving(false);}
  };

  const createOrder=async(isParked:boolean)=>{
    if(!organizationId)throw new Error('No workspace is available.');
    const orderId=Crypto.randomUUID();
    const {data:order,error}=await supabase.from('orders').insert({id:orderId,customer_id:selectedCustomer?.id??null,subtotal,tax,discount,total_amount:total,status:'PENDING',payment_method:paymentMethod,is_parked:isParked,branch_name:branchName==='__ALL__'?null:branchName,organization_id:organizationId,created_by:user?.id??null,sales_channel:'POS',source_channel:sourceChannel}).select().single();
    if(error||!order)throw error??new Error('Could not create order.');
    const {error:itemError}=await supabase.from('order_items').insert(cart.map(l=>({order_id:order.id,product_id:l.product.id,quantity:l.quantity,unit_price:l.product.base_price,subtotal:Number(l.product.base_price)*l.quantity,organization_id:organizationId})));
    if(itemError){
      const {error:cleanupError}=await supabase.from('orders').delete().eq('organization_id',organizationId).eq('id',order.id);
      if(cleanupError){
        console.error('Could not clean up incomplete sale:',cleanupError);
        await notifyPendingOrderFailure(order.id);
      }
      throw itemError;
    }
    return order.id as string;
  };

  const notifyPendingOrderFailure=async(orderId:string)=>{
    try{
      const {error}=await supabase.rpc('notify_pos_order_pending_failure',{_order_id:orderId});
      if(error)console.error('Could not notify about the incomplete sale:',error);
    }catch(error){
      console.error('Could not notify about the incomplete sale:',error);
    }
  };

  const loadParked=async()=>{
    if(!organizationId)return;
    setParkedLoading(true);
    try{
      let request=supabase.from('orders').select('id,reference_id,subtotal,tax,discount,total_amount,created_at,payment_method,source_channel,customer:customers!orders_customer_id_fkey(id,name,email,phone,phone_whatsapp)').eq('organization_id',organizationId).eq('is_parked',true).order('created_at',{ascending:false}).limit(30);
      if(branchName!=='__ALL__')request=request.eq('branch_name',branchName);
      const {data,error}=await request;
      if(error)throw error;
      setParkedOrders((data??[]) as ParkedOrder[]);
    }catch(error){
      console.error('Could not load parked sales:',error);
      Alert.alert('Parked sales unavailable',friendlyErrorMessage(error,'We couldn’t load parked sales. Please try again.'));
    }finally{setParkedLoading(false);}
  };

  const restoreParked=async(order:ParkedOrder)=>{
    if(!organizationId)return;
    if(cart.length){
      Alert.alert('Sale already in progress','Park or complete the current sale before restoring another one.');
      return;
    }
    setBusy(true);
    try{
      const {data,error}=await supabase.from('order_items').select('quantity,unit_price,product:products(id,name,sku,barcode,image_url,base_price,inventory(current_stock,branch_name))').eq('organization_id',organizationId).eq('order_id',order.id);
      if(error)throw error;
      const lines=(data??[]).flatMap((item)=>{
        const product=Array.isArray(item.product)?item.product[0]:item.product;
        if(!product)return [];
        return [{product:{...product,base_price:Number(item.unit_price)} as Product,quantity:Number(item.quantity)}];
      });
      if(!lines.length)throw new Error('This parked sale has no available products.');
      const {data:deleted,error:deleteError}=await supabase.from('orders').delete().eq('organization_id',organizationId).eq('id',order.id).eq('is_parked',true).select('id');
      if(deleteError)throw deleteError;
      if(!deleted?.length)throw new Error('This parked sale could not be claimed. Refresh the list and try again.');
      setCart(lines);
      setDiscountInput(discountInputFromAmount(Number(order.discount)||0,discountMode,Number(order.subtotal)||0));
      setPaymentMethod(paymentOptions.some(option=>option.value===order.payment_method)?order.payment_method as PaymentMethod:'CASH');
      setSourceChannel(sourceOptions.some(option=>option.value===order.source_channel)?order.source_channel as CommerceSource:'POS');
      const customer=Array.isArray(order.customer)?order.customer[0]??null:order.customer;
      setSelectedCustomer(customer);
      setParkedOrders(current=>current.filter(item=>item.id!==order.id));
      setParkedVisible(false);
    }catch(error){
      console.error('Could not restore parked sale:',error);
      Alert.alert('Could not restore sale',friendlyErrorMessage(error,'We couldn’t restore this sale. Refresh the parked list and try again.'));
    }finally{setBusy(false);}
  };

  const parkSale=async()=>{
    if(!cart.length)return;
    if(!Number.isFinite(taxRate)||taxRate<0||taxRate>100||invalidDiscount){
      Alert.alert('Check sale details',!Number.isFinite(taxRate)||taxRate<0||taxRate>100?'Enter a valid tax rate between 0 and 100 percent.':discountValidationMessage);
      return;
    }
    setBusy(true);
    try{
      await createOrder(true);
      setCart([]);setDiscountInput('0');setSelectedCustomer(null);setDueDate('');
      Alert.alert('Sale parked','You can restore this sale from Parked sales.');
    }catch(error){
      console.error('Could not park sale:',error);
      Alert.alert('Could not park sale',friendlyErrorMessage(error,'We couldn’t save this sale. Please try again.'));
    }finally{setBusy(false);}
  };

  const checkout=async()=>{
    if(!organizationId||cart.length===0)return;
    if(!Number.isFinite(taxRate)||taxRate<0||taxRate>100){
      Alert.alert('Check the tax rate','Enter a tax rate between 0 and 100 percent.');
      return;
    }
    if(invalidDiscount){
      Alert.alert('Check the discount',discountValidationMessage);
      return;
    }
    if(paymentMethod==='CREDIT'&&!selectedCustomer){
      Alert.alert('Customer required','Choose a customer before completing a credit sale.');
      return;
    }
    if(dueDate&&!isValidDate(dueDate)){
      Alert.alert('Check the due date','Enter a valid date in YYYY-MM-DD format, or leave it blank.');
      return;
    }
    if(paymentMethod==='TRANSFER'){
      const transferReceived=await new Promise<boolean>(resolve=>{
        let settled=false;
        const finish=(value:boolean)=>{
          if(settled)return;
          settled=true;
          resolve(value);
        };
        Alert.alert(
          'Confirm bank transfer received',
          'Check your bank account and confirm that the full amount has arrived before recording this sale as paid.',
          [
            {text:'Not received',style:'cancel',onPress:()=>finish(false)},
            {text:'Yes, received',onPress:()=>finish(true)},
          ],
          {cancelable:true,onDismiss:()=>finish(false)},
        );
      });
      if(!transferReceived)return;
    }
    if(paymentMethod==='POS'||paymentMethod==='CARD'){
      const terminalPaymentReceived=await new Promise<boolean>(resolve=>{
        let settled=false;
        const finish=(value:boolean)=>{
          if(settled)return;
          settled=true;
          resolve(value);
        };
        Alert.alert(
          paymentMethod==='CARD'?'Confirm card terminal payment':'Confirm POS terminal payment',
          `Complete the payment on your external ${paymentMethod==='CARD'?'card':'POS'} terminal. Continue only after it shows the payment was approved.`,
          [
            {text:'Not approved',style:'cancel',onPress:()=>finish(false)},
            {text:'Payment approved',onPress:()=>finish(true)},
          ],
          {cancelable:true,onDismiss:()=>finish(false)},
        );
      });
      if(!terminalPaymentReceived)return;
    }
    setBusy(true);
    let orderId:string|null=null;
    try{
      if(!await refreshCartBeforeCheckout())return;
      orderId=await createOrder(false);
      if(paymentMethod==='CASH'){
        const {error:checkoutError}=await supabase.rpc('checkout_order',{_order_id:orderId,_payment_method:'CASH'});
        if(checkoutError)throw checkoutError;
      }else if(paymentMethod==='TRANSFER'){
        const {error:checkoutError}=await supabase.rpc('confirm_manual_bank_transfer',{_order_id:orderId});
        if(checkoutError){
          const {data:confirmedOrder,error:verificationError}=await supabase
            .from('orders')
            .select('status')
            .eq('organization_id',organizationId)
            .eq('id',orderId)
            .maybeSingle();
          if(verificationError){
            console.error('Could not verify bank transfer confirmation:',verificationError);
            throw checkoutError;
          }
          if(confirmedOrder?.status!=='PAID')throw checkoutError;
          console.warn('Bank transfer confirmation response was interrupted, but the order is confirmed paid.',checkoutError);
        }
      }else if(paymentMethod==='POS'||paymentMethod==='CARD'){
        const {error:checkoutError}=await supabase.rpc('confirm_manual_pos_payment',{_order_id:orderId});
        if(checkoutError){
          const {data:confirmedOrder,error:verificationError}=await supabase
            .from('orders')
            .select('status')
            .eq('organization_id',organizationId)
            .eq('id',orderId)
            .maybeSingle();
          if(verificationError){
            console.error('Could not verify terminal payment confirmation:',verificationError);
            throw checkoutError;
          }
          if(confirmedOrder?.status!=='PAID')throw checkoutError;
          console.warn('Terminal payment confirmation response was interrupted, but the order is confirmed paid.',checkoutError);
        }
      }else if(paymentMethod==='CREDIT'){
        const {error:debtError}=await supabase.rpc('create_debt_for_order',{_order_id:orderId,_due_date:dueDate||null,_notes:null});
        if(debtError)throw debtError;
      }
      const completedAt=new Date();
      const receiptDetails=cart.map(line=>`${line.quantity} × ${line.product.name} — ${formatAmount(Number(line.product.base_price)*line.quantity)}`).join('\n');
      const receiptReference=orderId.slice(0,8).toUpperCase();
      const customerEmail=selectedCustomer?.email?.trim();
      setReceipt({
        businessName,
        kind:'purchase',
        title:'Products',
        amount:formatAmount(total),
        reference:receiptReference,
        date:completedAt.toLocaleString(),
        status:paymentMethod==='CREDIT'?'DEBT':'SUCCEEDED',
        recipient:selectedCustomer?.name??'Walk-in customer',
        details:`${receiptDetails} · Subtotal: ${formatAmount(subtotal)} · ${taxLabel} amount: ${formatAmount(tax)} · Discount: ${formatAmount(discount)}`,
        paymentMethod:paymentOptions.find(option=>option.value===paymentMethod)?.label??'Cash',
        source:sourceOptions.find(option=>option.value===sourceChannel)?.label??sourceChannel,
        emailNotice:customerEmail?'Sending receipt email…':undefined,
      });
      if(customerEmail){
        void (async()=>{
          try{
            const {data,error}=await supabase.functions.invoke('send-receipt-email',{
              body:{organizationId,orderId,recipientEmail:customerEmail},
            });
            if(error)throw error;
            const result=data as {ok?:boolean;skipped?:string;deduped?:boolean;error?:string}|null;
            if(result?.error)throw new Error(result.error);
            if(!result||result.ok!==true)throw new Error('The email service did not confirm receipt delivery.');
            const emailNotice=result.skipped==='auto_send_disabled'
              ?'Automatic receipt emails are turned off in Settings.'
              :result.deduped
                ?`Receipt was already emailed to ${customerEmail}.`
                :`Receipt emailed to ${customerEmail}.`;
            setReceipt(current=>current?.reference===receiptReference?{...current,emailNotice}:current);
          }catch(error){
            console.error('Could not email the customer receipt:',error);
            const message=friendlyErrorMessage(error,'Check the email receipt settings and try again.');
            setReceipt(current=>current?.reference===receiptReference?{...current,emailNotice:`Email could not be sent: ${message}`}:current);
          }
        })();
      }
      setCart([]);setDiscountInput('0');setSelectedCustomer(null);setDueDate('');
    }catch(error){
      console.error('Could not complete sale:',error);
      if(orderId)await notifyPendingOrderFailure(orderId);
      Alert.alert('Checkout failed',friendlyErrorMessage(error,'We couldn’t confirm the sale. Check Sales before trying again.'));
    }
    finally{setBusy(false);}
  };

  const openScanner=async()=>{
    if(!permission?.granted){const next=await requestPermission();if(!next.granted){Alert.alert('Camera permission','Camera access is required to scan barcodes.');return;}}
    setScanner(true);
  };

  const handleBarcodeScanned=async(barcode:string)=>{
    if(barcodeLookupInProgress.current)return;
    barcodeLookupInProgress.current=true;
    setScanner(false);
    setQuery(barcode);
    try{
      if(!organizationId)throw new Error('Your workspace is not ready. Try scanning again in a moment.');
      const lookup=async(column:'barcode'|'sku')=>{
        const {data,error}=await supabase.from('products')
          .select('id,name,sku,barcode,image_url,base_price,inventory(current_stock,branch_name)')
          .eq('organization_id',organizationId)
          .eq(column,barcode)
          .limit(2);
        if(error)throw error;
        return (data??[]) as Product[];
      };
      let matches=await lookup('barcode');
      if(matches.length===0)matches=await lookup('sku');
      if(matches.length===1){
        add(matches[0]);
      }else if(matches.length>1){
        Alert.alert('Multiple products found',`More than one product matches “${barcode}”. Choose the correct product from the search results.`);
      }else{
        Alert.alert('Product not found',`No product matches barcode “${barcode}”. The scanned value is in the search field.`);
      }
    }catch(error){
      console.error('Could not look up scanned product:',error);
      Alert.alert('Scan lookup failed',friendlyErrorMessage(error,'We couldn’t look up that barcode. Check your connection and try again.'));
    }finally{
      barcodeLookupInProgress.current=false;
    }
  };

  return <SafeAreaView edges={['top']} style={styles.safe}>
    <View style={styles.header}><Text style={styles.title}>Sell</Text><View style={{flexDirection:'row',gap:8}}><Pressable accessibilityRole="button" accessibilityLabel="Show parked sales" onPress={()=>{setParkedVisible(true);void loadParked();}} style={[styles.scanButton, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="time-outline" size={20} color={iconTileColors.foreground(colors.primaryForeground)}/></Pressable>{catalogMode==='products'&&<Pressable accessibilityRole="button" accessibilityLabel="Scan product barcode" onPress={openScanner} style={[styles.scanButton, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="scan" size={20} color={iconTileColors.foreground(colors.primaryForeground)}/></Pressable>}</View></View>
    <View style={styles.searchWrap}><Ionicons name="search" size={18} color={colors.muted}/><TextInput value={query} onChangeText={setQuery} placeholder={catalogMode==='products'?'Search name, SKU or barcode':'Search services'} style={styles.search}/></View>
    <View style={{flexDirection:'row',marginHorizontal:12,marginBottom:8,padding:4,borderRadius:13,backgroundColor:colors.backgroundSecondary}}>
      {(['products','services'] as const).map(mode=><Pressable key={mode} accessibilityRole="button" accessibilityState={{selected:catalogMode===mode}} onPress={()=>{setCatalogMode(mode);setQuery('');}} style={{flex:1,height:38,borderRadius:10,alignItems:'center',justifyContent:'center',backgroundColor:catalogMode===mode?colors.card:'transparent'}}>
        <Text style={{fontSize:13,fontWeight:'600',color:catalogMode===mode?colors.primaryForeground:colors.muted}}>{mode==='products'?'Products':'Services'}</Text>
      </Pressable>)}
    </View>
    <View style={styles.body}>
      {catalogMode==='products'?<FlatList style={{flex:1}} data={products} keyExtractor={p=>p.id} contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled" ListEmptyComponent={catalogLoading?<LoadingState label="Loading product catalogue" variant="list" itemType="product" count={5}/>:<Text style={styles.cartEmpty}>No products match this search.</Text>} renderItem={({item})=><View style={styles.product}><View style={{flex:1}}><Text style={styles.productName}>{item.name}</Text><Text style={styles.productMeta}>{item.sku||'No SKU'} · {stockOf(item)} in stock</Text></View><Text style={styles.price}>{formatAmount(Number(item.base_price||0))}</Text><Pressable accessibilityRole="button" accessibilityLabel={`Add ${item.name} to sale`} hitSlop={6} onPress={()=>add(item)} style={[styles.addButton,{backgroundColor:iconTileColors.background(colors.primary)}]}><Ionicons name="add" size={20} color={iconTileColors.foreground(colors.onPrimary)}/></Pressable></View>}/>
      :<FlatList style={{flex:1}} data={services.filter(service=>`${service.name} ${service.description??''}`.toLowerCase().includes(query.trim().toLowerCase()))} keyExtractor={service=>service.id} contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled" ListEmptyComponent={catalogLoading?<LoadingState label="Loading services" variant="list" itemType="product" count={5}/>:<Text style={styles.cartEmpty}>{services.length?'No services match this search.':'No active services yet. Add services in the Service catalog.'}</Text>} renderItem={({item})=>{
        const category=Array.isArray(item.service_categories)?item.service_categories[0]?.name:item.service_categories?.name;
        return <View style={styles.product}>
          <View style={{flex:1}}><Text style={styles.productName}>{item.name}</Text><Text style={styles.productMeta}>{category?`${category} · `:''}{item.duration_minutes} min{item.description?` · ${item.description}`:''}</Text></View>
          <Text style={styles.price}>{formatAmount(Number(item.price||0))}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={`Book ${item.name}`} hitSlop={6} onPress={()=>openServiceBooking(item)} style={[styles.addButton,{backgroundColor:iconTileColors.background(colors.primary)}]}><Ionicons name="calendar" size={18} color={iconTileColors.foreground(colors.onPrimary)}/></Pressable>
        </View>;
      }}/>}
      {catalogMode==='products'&&
      <Animated.View style={[styles.cart,{height:cartPanelHeight}]}>
        <View {...panelPanResponder.panHandlers} accessibilityLabel="Drag to resize sale panel" accessibilityHint="Drag down to show more products or up to show more of the sale." style={{height:18,alignItems:'center',justifyContent:'center',marginTop:-7,marginBottom:0}}>
          <View style={{width:42,height:5,borderRadius:3,backgroundColor:colors.muted,opacity:0.6,transform:[{translateY:-4}]}}/>
        </View>
        <ScrollView style={{flex:1}} onContentSizeChange={(_,height)=>{if(height>minCartPanelHeight)setCartContentHeight(current=>current===height?current:height);}} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <View style={{flexDirection:'row',gap:8,marginBottom:10}}>
          <Pressable accessibilityRole="button" accessibilityLabel={`Payment method: ${paymentOptions.find(option=>option.value===paymentMethod)?.label}`} onPress={()=>setSelectionPicker('payment')} style={{flex:1,minWidth:0,minHeight:52,paddingHorizontal:10,paddingVertical:7,borderWidth:1,borderColor:colors.border,borderRadius:12,backgroundColor:colors.card,justifyContent:'center'}}>
            <Text style={{fontSize:10,color:colors.muted}}>Payment method</Text>
            <View style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:4,marginTop:3}}><Text numberOfLines={1} style={{flex:1,fontSize:12,fontWeight:'600',color:colors.text}}>{paymentOptions.find(option=>option.value===paymentMethod)?.label}</Text><Ionicons name="chevron-down" size={15} color={colors.muted}/></View>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={`Sale source: ${sourceOptions.find(option=>option.value===sourceChannel)?.label}`} onPress={()=>setSelectionPicker('source')} style={{flex:1,minWidth:0,minHeight:52,paddingHorizontal:10,paddingVertical:7,borderWidth:1,borderColor:colors.border,borderRadius:12,backgroundColor:colors.card,justifyContent:'center'}}>
            <Text style={{fontSize:10,color:colors.muted}}>Sale source</Text>
            <View style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:4,marginTop:3}}><Text numberOfLines={1} style={{flex:1,fontSize:12,fontWeight:'600',color:colors.text}}>{sourceOptions.find(option=>option.value===sourceChannel)?.label}</Text><Ionicons name="chevron-down" size={15} color={colors.muted}/></View>
          </Pressable>
        </View>
        <View style={styles.customerRow}><View style={{flex:1}}><Text style={styles.cartTitle}>{selectedCustomer?.name??'Walk-in customer'}</Text><Text style={styles.customerMeta}>{selectedCustomer?.phone??selectedCustomer?.email??'Choose a customer for credit or a receipt'}</Text></View><Pressable onPress={()=>{setCustomerQuery('');setCustomerPickerVisible(true);void loadCustomers();}} style={styles.customerButton}><Text style={styles.customerButtonText}>{selectedCustomer?'Change':'Add customer'}</Text></Pressable></View>
        {paymentMethod==='CREDIT'&&<TextInput value={dueDate} onChangeText={setDueDate} placeholder="Due date (YYYY-MM-DD, optional)" style={styles.discountInput} autoCapitalize="none"/>}
        <View style={[styles.cartHeader,{marginBottom:2}]}><Text style={styles.cartTitle}>Current sale</Text><Text style={styles.cartCount}>{cart.reduce((n,l)=>n+l.quantity,0)} items</Text></View>
        {cart.length===0?<Text style={styles.cartEmpty}>Tap + to add products to this sale</Text>:cart.map(item=>(
          <View key={item.product.id} style={[styles.line,{width:'100%',gap:8}]}>
            <View style={[styles.cartProductThumbnail,{width:32,height:32,backgroundColor:iconTileColors.background(colors.primarySoft)}]}>
              {item.product.image_url
                ? <Image source={{uri:item.product.image_url}} style={styles.cartProductImage} resizeMode="cover"/>
                : <Ionicons name="cube-outline" size={16} color={iconTileColors.foreground(colors.primaryForeground)}/>}
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel={`Decrease ${item.product.name} quantity`} onPress={()=>setCart(prev=>item.quantity===1?prev.filter(l=>l.product.id!==item.product.id):prev.map(l=>l.product.id===item.product.id?{...l,quantity:l.quantity-1}:l))} style={[styles.qty,{width:26,height:26,borderRadius:8,backgroundColor:iconTileColors.background(colors.backgroundSecondary)}]}><Ionicons name="remove" size={13} color={iconTileColors.foreground(colors.primaryForeground)}/></Pressable>
            <View style={{flex:1,minWidth:0}}>
              <Text style={{fontSize:13,fontWeight:'500',color:colors.text}} numberOfLines={1}>{item.product.name}</Text>
              <Text style={[styles.productMeta,{color:colors.primaryForeground}]} numberOfLines={1}>{item.quantity} × {formatAmount(Number(item.product.base_price))} each</Text>
            </View>
            <Text style={{fontSize:12,fontWeight:'600',color:colors.text}} numberOfLines={1}>{formatAmount(Number(item.product.base_price)*item.quantity)}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={`Increase ${item.product.name} quantity`} onPress={()=>increaseQuantity(item)} style={[styles.qty,{width:26,height:26,borderRadius:8,backgroundColor:iconTileColors.background(colors.backgroundSecondary)}]}><Ionicons name="add" size={13} color={iconTileColors.foreground(colors.primaryForeground)}/></Pressable>
            <Pressable accessibilityLabel={`Remove ${item.product.name} from sale`} onPress={()=>setCart(prev=>prev.filter(l=>l.product.id!==item.product.id))} style={[styles.deleteButton,{width:26,height:26,borderRadius:8,backgroundColor:iconTileColors.background(colors.dangerSoft)}]}><Ionicons name="trash-outline" size={13} color={iconTileColors.foreground(colors.danger)}/></Pressable>
          </View>
        ))}
        <View style={summaryStyles.container}>
          <View style={summaryStyles.discount}>
            <Text style={summaryStyles.label} numberOfLines={1}>{discountMode==='PERCENT'?'Discount %':'Discount'}</Text>
            <TextInput value={discountInput} onChangeText={setDiscountInput} keyboardType="decimal-pad" placeholder="0" style={[styles.discountInput,summaryStyles.discountInput]}/>
          </View>
          <View style={summaryStyles.item}>
            <Text style={summaryStyles.label} numberOfLines={1}>Subtotal</Text>
            <Text style={styles.adjustmentValue} numberOfLines={1}>{formatAmount(subtotal)}</Text>
          </View>
          <View style={summaryStyles.item}>
            <Text style={summaryStyles.label} numberOfLines={1}>{taxLabel} amount</Text>
            <Text style={styles.adjustmentValue} numberOfLines={1}>{formatAmount(tax)}</Text>
          </View>
        </View>
        <View style={styles.totalRow}><Text style={styles.totalLabel}>Total</Text><Text style={styles.total}>{formatAmount(total)}</Text></View>
        <View style={{flexDirection:'row',gap:8,marginTop:10}}><Pressable disabled={busy||cart.length===0} onPress={parkSale} style={{height:48,paddingHorizontal:16,borderRadius:14,backgroundColor:isDark?colors.primarySoft:'#000000',alignItems:'center',justifyContent:'center',opacity:(busy||cart.length===0)?0.45:1}}><Text style={{color:isDark?colors.primaryForeground:colors.primary,fontSize:13,fontWeight:'600'}}>Park</Text></Pressable><Pressable disabled={busy||cart.length===0} onPress={checkout} style={[styles.checkout,{flex:1,marginTop:0},busy||cart.length===0?styles.disabled:null]}><Text style={styles.checkoutText}>{busy?'Completing…':`Complete ${paymentMethod.toLowerCase()} sale`}</Text></Pressable></View>
        </ScrollView>
      </Animated.View>}
    </View>
    <Modal visible={bookingVisible} transparent animationType="slide" onRequestClose={()=>{if(!bookingSaving)setBookingVisible(false);}}><View style={styles.overlay}><Pressable accessibilityRole="button" accessibilityLabel="Dismiss service booking" disabled={bookingSaving} onPress={()=>setBookingVisible(false)} style={StyleSheet.absoluteFill}/><View style={styles.picker}><View style={styles.pickerHeader}><View style={{flex:1}}><Text style={styles.pickerTitle}>Book a service</Text><Text style={styles.productMeta}>{bookingService?.name} · {bookingService?formatAmount(Number(bookingService.price)):''}</Text></View><Pressable accessibilityRole="button" accessibilityLabel="Close booking form" disabled={bookingSaving} onPress={()=>setBookingVisible(false)}><Ionicons name="close" size={22} color={colors.muted}/></Pressable></View><ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{gap:10,paddingBottom:8}}>
      <TextInput value={bookingName} onChangeText={setBookingName} placeholder="Customer name" autoCapitalize="words" style={styles.discountInput}/>
      <TextInput value={bookingEmail} onChangeText={setBookingEmail} placeholder="Email (optional)" keyboardType="email-address" autoCapitalize="none" style={styles.discountInput}/>
      <Text style={styles.productMeta}>Requested appointment date and time</Text>
      <View style={{flexDirection:'row',gap:8}}><TextInput value={bookingDate} onChangeText={setBookingDate} placeholder="YYYY-MM-DD" autoCapitalize="none" style={[styles.discountInput,{flex:1}]}/><TextInput value={bookingTime} onChangeText={setBookingTime} placeholder="HH:MM" autoCapitalize="none" style={[styles.discountInput,{width:96}]}/></View>
      <Text style={styles.productMeta}>Payment is recorded on the service invoice after the appointment is confirmed.</Text>
      <View style={{flexDirection:'row',gap:8}}><Pressable onPress={()=>setSelectionPicker('payment')} style={[styles.customerButton,{flex:1,alignItems:'center'}]}><Text style={styles.customerButtonText}>Payment: {servicePaymentOptions.find(option=>option.value===bookingPaymentMethod)?.label}</Text></Pressable><Pressable onPress={()=>setSelectionPicker('source')} style={[styles.customerButton,{flex:1,alignItems:'center'}]}><Text style={styles.customerButtonText}>Source: {sourceOptions.find(option=>option.value===sourceChannel)?.label}</Text></Pressable></View>
      <Pressable accessibilityRole="button" disabled={bookingSaving} onPress={()=>void createServiceBooking()} style={[styles.checkout,bookingSaving&&styles.disabled]}><Text style={styles.checkoutText}>{bookingSaving?'Creating booking…':'Create booking'}</Text></Pressable>
    </ScrollView></View></View></Modal>
    <Modal visible={parkedVisible} transparent animationType="slide" onRequestClose={()=>setParkedVisible(false)}><View style={styles.overlay}><Pressable accessibilityRole="button" accessibilityLabel="Dismiss parked sales" onPress={()=>setParkedVisible(false)} style={StyleSheet.absoluteFill}/><View style={styles.picker}><View style={styles.pickerHeader}><Text style={styles.pickerTitle}>Parked sales</Text><Pressable onPress={()=>setParkedVisible(false)}><Ionicons name="close" size={22} color={colors.muted}/></Pressable></View><FlatList data={parkedOrders} keyExtractor={item=>item.id} refreshing={parkedLoading} onRefresh={()=>void loadParked()} ListEmptyComponent={parkedLoading?<LoadingState label="Loading parked sales" variant="list" itemType="order" count={3}/>:<Text style={styles.cartEmpty}>No parked sales. Park a current sale to save it for later.</Text>} renderItem={({item})=><Pressable style={styles.customerOption} onPress={()=>void restoreParked(item)}><View style={{flexDirection:'row',justifyContent:'space-between',gap:12}}><Text style={styles.productName}>{item.reference_id||`Sale ${item.id.slice(0,8)}`}</Text><Text style={styles.price}>{formatAmount(Number(item.total_amount))}</Text></View><Text style={styles.productMeta}>{parkedCustomerName(item)||'Walk-in customer'} · {new Date(item.created_at).toLocaleString()}</Text></Pressable>}/></View></View></Modal>
    <TransactionSuccessModal receipt={receipt} onClose={()=>setReceipt(null)}/>
    <Modal visible={customerPickerVisible} transparent animationType="slide" onRequestClose={()=>setCustomerPickerVisible(false)}><View style={styles.overlay}><Pressable accessibilityRole="button" accessibilityLabel="Dismiss customer picker" onPress={()=>setCustomerPickerVisible(false)} style={StyleSheet.absoluteFill}/><View style={styles.picker}><View style={styles.pickerHeader}><Text style={styles.pickerTitle}>Choose customer</Text><Pressable onPress={()=>setCustomerPickerVisible(false)}><Ionicons name="close" size={22} color={colors.muted}/></Pressable></View><TextInput value={customerQuery} onChangeText={setCustomerQuery} placeholder="Search customers" style={styles.search}/><FlatList data={filteredCustomers} keyExtractor={item=>item.id} keyboardShouldPersistTaps="handled" ListEmptyComponent={customersLoading?<LoadingState label="Loading customers" variant="list" itemType="customer" count={4}/>:<Text style={styles.cartEmpty}>No customers found.</Text>} renderItem={({item})=><Pressable style={styles.customerOption} onPress={()=>{setSelectedCustomer(item);setCustomerPickerVisible(false);}}><Text style={styles.productName}>{item.name}</Text><Text style={styles.productMeta}>{item.phone??item.email??'No contact details'}</Text></Pressable>}/><Pressable style={styles.clearCustomer} onPress={()=>{setSelectedCustomer(null);setCustomerPickerVisible(false);}}><Text style={styles.customerButtonText}>Continue as walk-in</Text></Pressable></View></View></Modal>
    <Modal visible={selectionPicker!==null} transparent animationType="slide" onRequestClose={()=>setSelectionPicker(null)}><View style={styles.overlay}><Pressable accessibilityRole="button" accessibilityLabel="Dismiss selector" onPress={()=>setSelectionPicker(null)} style={StyleSheet.absoluteFill}/><View style={styles.picker}><View style={styles.pickerHeader}><Text style={styles.pickerTitle}>{selectionPicker==='payment'?'Payment method':'Sale source'}</Text><Pressable onPress={()=>setSelectionPicker(null)}><Ionicons name="close" size={22} color={colors.muted}/></Pressable></View>{selectionPicker==='payment'?(bookingVisible?servicePaymentOptions:paymentOptions).map(option=><Pressable key={option.value} accessibilityRole="button" accessibilityState={{selected:(bookingVisible?bookingPaymentMethod:paymentMethod)===option.value}} style={styles.customerOption} onPress={()=>{if(bookingVisible){if(option.value!=='POS')setBookingPaymentMethod(option.value);}else{setPaymentMethod(option.value);}setSelectionPicker(null);}}><View style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between'}}><Text style={styles.productName}>{option.label}</Text>{(bookingVisible?bookingPaymentMethod:paymentMethod)===option.value&&<Ionicons name="checkmark" size={20} color={colors.primaryForeground}/>}</View></Pressable>):sourceOptions.map(option=><Pressable key={option.value} accessibilityRole="button" accessibilityState={{selected:sourceChannel===option.value}} style={styles.customerOption} onPress={()=>{setSourceChannel(option.value);setSelectionPicker(null);}}><View style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between'}}><Text style={styles.productName}>{option.label}</Text>{sourceChannel===option.value&&<Ionicons name="checkmark" size={20} color={colors.primaryForeground}/>}</View></Pressable>)}</View></View></Modal>
    <Modal visible={scanner} animationType="slide" onRequestClose={()=>setScanner(false)}><SafeAreaView edges={['top','bottom']} style={{flex:1,backgroundColor:colors.brandSurface}}><View style={[styles.cameraHeader,scannerStyles.header]}><View style={scannerStyles.headerContent}><View style={scannerStyles.headerIcon}><Ionicons name="scan" size={20} color="#00FEE0"/></View><View style={{flex:1}}><Text style={styles.cameraTitle}>Scan barcode</Text><Text style={scannerStyles.subtitle}>Point the camera at a product barcode</Text></View></View><Pressable accessibilityRole="button" accessibilityLabel="Close barcode scanner" onPress={()=>setScanner(false)} style={[scannerStyles.closeButton,{backgroundColor:iconTileColors.background('rgba(0,0,0,0.18)') }]}><Ionicons name="close" size={24} color={iconTileColors.foreground(colors.brandText)}/></Pressable></View><View style={scannerStyles.cameraStage}><CameraView style={StyleSheet.absoluteFillObject} barcodeScannerSettings={{barcodeTypes:['ean13','ean8','code128','code39','qr','upc_a','upc_e']}} onBarcodeScanned={({data})=>{void handleBarcodeScanned(data);}}/><View pointerEvents="none" style={scannerStyles.guide}><View style={scannerStyles.frame}><View style={[scannerStyles.corner,scannerStyles.cornerTopLeft]}/><View style={[scannerStyles.corner,scannerStyles.cornerTopRight]}/><View style={[scannerStyles.corner,scannerStyles.cornerBottomLeft]}/><View style={[scannerStyles.corner,scannerStyles.cornerBottomRight]}/><View style={scannerStyles.scanLine}/></View><Text style={scannerStyles.hint}>Center the barcode inside the frame</Text></View><View pointerEvents="none" style={scannerStyles.footer}><Text style={scannerStyles.footerText}>UPC · EAN · Code 128 · QR</Text></View></View></SafeAreaView></Modal>
  </SafeAreaView>;
}

const styles=StyleSheet.create({safe:{flex:1,backgroundColor:colors.background},header:{height:65,backgroundColor:colors.card,borderBottomWidth:1,borderBottomColor:colors.border,paddingHorizontal:20,alignItems:'center',flexDirection:'row',justifyContent:'space-between'},title:{fontSize:22,fontWeight:'600',color:colors.text},scanButton:{width:44,height:44,borderRadius:14,backgroundColor:colors.primarySoft,alignItems:'center',justifyContent:'center'},searchWrap:{height:52,margin:12,marginBottom:8,borderRadius:14,borderWidth:1,borderColor:colors.border,backgroundColor:colors.card,flexDirection:'row',alignItems:'center',paddingHorizontal:12,gap:8},search:{flex:1,fontSize:15,color:colors.text},body:{flex:1},list:{paddingHorizontal:12,paddingBottom:8,gap:8},product:{minHeight:70,borderRadius:16,borderWidth:1,borderColor:colors.border,backgroundColor:colors.card,padding:12,flexDirection:'row',alignItems:'center'},productName:{fontSize:14,fontWeight:'600',color:colors.text},productMeta:{fontSize:12,color:colors.muted,marginTop:4},price:{fontSize:14,fontWeight:'600',color:colors.primaryForeground,marginLeft:12},addButton: {width:34,height:34,borderRadius:17,backgroundColor:colors.primary,alignItems:'center',justifyContent:'center',marginLeft:10},cart:{backgroundColor:colors.card,borderTopWidth:1,borderTopColor:colors.border,padding:14,paddingBottom:0},paymentMethods:{flexDirection:'row',gap:8,marginBottom:10},method:{flex:1,height:40,borderRadius:12,backgroundColor:colors.backgroundSecondary,alignItems:'center',justifyContent:'center'},methodActive: {backgroundColor:colors.primary},methodText:{fontSize:13,fontWeight:'600',color:colors.muted},methodTextActive:{color:colors.onPrimary},cartHeader:{flexDirection:'row',justifyContent:'space-between',alignItems:'center'},cartTitle:{fontSize:16,fontWeight:'600',color:colors.text},cartCount:{fontSize:12,color:colors.muted},cartEmpty:{paddingVertical:18,textAlign:'center',color:colors.muted},cartProductThumbnail:{width:38,height:38,borderRadius:10,backgroundColor:colors.primarySoft,alignItems:'center',justifyContent:'center',overflow:'hidden'},cartProductImage:{width:'100%',height:'100%'},line:{minHeight:42,flexDirection:'row',alignItems:'center',gap:8},qty:{width:32,height:32,borderRadius:10,backgroundColor:colors.backgroundSecondary,alignItems:'center',justifyContent:'center'},lineName:{flex:1,fontSize:13,fontWeight:'500',color:colors.text},deleteButton:{width:32,height:32,borderRadius:10,backgroundColor:colors.dangerSoft,alignItems:'center',justifyContent:'center'},totalRow:{flexDirection:'row',justifyContent:'space-between',alignItems:'center',marginTop:8},totalLabel:{fontSize:14,fontWeight:'500',color:colors.text},total:{fontSize:21,fontWeight:'600',color:colors.text},checkout: {height:52,borderRadius:14,backgroundColor:colors.primary,alignItems:'center',justifyContent:'center',marginTop:10},disabled:{opacity:.45},checkoutText:{color:colors.onPrimary,fontSize:15,fontWeight:'600'},customerRow:{flexDirection:'row',alignItems:'center',gap:10,marginBottom:10},customerMeta:{fontSize:11,color:colors.muted,marginTop:3},customerButton:{paddingHorizontal:11,paddingVertical:9,borderRadius:11,backgroundColor:colors.primarySoft},customerButtonText:{fontSize:11,fontWeight:'600',color:colors.primaryForeground},discountRow:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',marginTop:5},discountInput:{minWidth:120,height:42,borderRadius:12,borderWidth:1,borderColor:colors.border,backgroundColor:colors.card,paddingHorizontal:12,fontSize:13,color:colors.text},adjustments:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',marginTop:5},adjustmentValue:{fontSize:13,color:colors.text},overlay:{flex:1,justifyContent:'flex-end',backgroundColor:colors.veil},picker:{maxHeight:'82%',paddingHorizontal:18,paddingTop:18,paddingBottom:28,backgroundColor:colors.surfaceElevated,borderTopLeftRadius:24,borderTopRightRadius:24},pickerHeader:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',marginBottom:12},pickerTitle:{fontSize:20,fontWeight:'700',color:colors.text},customerOption:{padding:14,borderBottomWidth:StyleSheet.hairlineWidth,borderBottomColor:colors.border},clearCustomer:{height:46,alignItems:'center',justifyContent:'center',marginTop:8,borderRadius:12,backgroundColor:colors.primarySoft},cameraHeader:{height:70,paddingHorizontal:20,flexDirection:'row',alignItems:'center',justifyContent:'space-between'},cameraTitle:{color:colors.brandText,fontSize:18,fontWeight:'600'}});
const summaryStyles=StyleSheet.create({container:{flexDirection:'row',alignItems:'center',gap:10,marginTop:5,padding:9,borderRadius:12,backgroundColor:colors.backgroundTertiary},discount:{width:62,gap:5},item:{flex:1,minWidth:0,gap:5},label:{fontSize:11,color:colors.muted},discountInput:{width:58,minWidth:58,height:32,paddingHorizontal:5,fontSize:12},});
