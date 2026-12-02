import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { IMPORT_CUSTOMER_ID, buildImportNotes, jobInvoiceAddressId } from '../shared/order-import-model.js';
import { verifyImportInvoiceAddress } from './orderImportBilling.js';
import { importTotals, importAmount } from '../shared/order-import-pricing.js';
import { finalizeImportedOrderState } from './orderImportState.js';
import { findWirePaymentModule } from './orderImportPayment.js';
import { getImportFailure } from './orderImportErrors.js';
import { checkImportedAmounts } from '../shared/order-import-check.js';
import { reconcileImportedAmounts } from './orderImportReconcile.js';
import { xmlText } from '../shared/prestashop-xml.js';
import { repairImportedOrderMetadata } from './orderImportRepair.js';

const text=xmlText;
const array=v=>v==null?[]:Array.isArray(v)?v:[v];
const id=v=>/^[1-9]\d*$/.test(String(v||''));
const hash=v=>createHash('sha256').update(v).digest('hex');
const fail=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode});
const cleanScalar=xmlText;
const html=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');

function businessDraft(d) {
  return {externalReference:d.externalReference,customerId:d.customerId,invoiceAddressId:d.invoiceAddressId,invoiceAddress:d.invoiceAddress,orderMessage:d.orderMessage,rounding:d.rounding||null,delivery:d.delivery,currencyId:d.currencyId,languageId:d.languageId,carrierMode:d.carrierMode,carrierId:d.carrierId,orderStateId:d.orderStateId,initialStateId:d.shopDefaults?.webserviceOrderStateId,payment:d.payment,paymentModule:d.paymentModule||'bankwire',notes:d.notes,submissionDate:d.submissionDate,shippingIncl:d.shippingIncl,items:d.items.map(r=>({productId:r.productId,productAttributeId:r.productAttributeId,quantity:r.quantity,priceIncl:r.priceIncl,priceExcl:r.priceExcl,taxRate:r.taxRate}))};
}
function publicJob(job) {
  return {id:job.id,status:job.status,stage:job.stage,externalReference:job.draft.externalReference,orderId:job.ids.orderId||'',orderIds:job.orderIds||[],reference:job.reference||'',cartId:job.ids.cartId||'',addressId:job.ids.addressId||'',currentStateId:job.stateChange?.currentStateId||'',targetStateId:job.draft.orderStateId,total:importTotals(job.draft)?.total,totals:job.verifiedTotals||importTotals(job.draft),amountCheck:job.amountCheck||null,fiscalVerification:job.fiscalVerification||null,reconciliation:job.reconciliation?{productPricesChanged:Boolean(job.reconciliation.productPricesChanged),payment:job.reconciliation.payment||null,completedAt:job.reconciliation.completedAt||null}:null,canReconcile:true,sourceAmounts:job.draft.sourceAmounts||null,sourceTotal:job.draft.sourceTotal||'',sourceRounded:job.draft.sourceRounded||'',removedAt:job.removedAt||'',currencyId:job.draft.currencyId,carrierId:job.actualCarrierId||'',message:job.message||'',warnings:job.warnings||[],lastFailure:job.lastFailure||null,updatedAt:job.updatedAt,canResume:job.status!=='complete'};
}

export function createOrderImportWorkflow({dataRoot,getClient,resolveDraft,validateDraft,inspectPermissions,appendLog=async()=>{}}) {
  const directory=path.join(dataRoot,'order-import-jobs');
  const shopKey=client=>hash(String(client.baseUrl||'').replace(/\/+$/,''));
  const jobKey=(client,draft)=>hash(`${shopKey(client)}:${IMPORT_CUSTOMER_ID}:${String(draft.externalReference).trim()}`);
  const file=key=>path.join(directory,key);
  async function read(name) {try{return JSON.parse(await fs.readFile(file(name),'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}}
  async function write(name,value) {
    await fs.mkdir(directory,{recursive:true});
    const temporary=file(`${name}.${randomUUID()}.tmp`);
    await fs.writeFile(temporary,JSON.stringify(value,null,2),{encoding:'utf8',mode:0o600});
    await fs.rename(temporary,file(name));
  }
  async function list(client,resource,singular,params={}) {
    const data=await client.request(resource,{method:'GET',params:{display:'full',limit:'0,101',...params}});
    const root=resource==='order_slip'?'order_slips':resource;
    if(!data?.prestashop||!Object.hasOwn(data.prestashop,root))throw fail(`Risposta ${resource} non verificabile.`,409);
    const rows=array(data.prestashop[root]?.[singular]);
    if(rows.length>100)throw fail(`Troppi risultati per ${resource}: verifica manuale richiesta.`,409);
    return rows;
  }
  async function locked(key,action) {
    await fs.mkdir(directory,{recursive:true});
    const lockPath=file(`${key}.lock`);let handle;
    try {handle=await fs.open(lockPath,'wx');}
    catch(e){
      if(e.code!=='EEXIST')throw e;
      const owner=await read(`${key}.lock`);let alive=true;
      if(Number.isInteger(owner?.pid)){try{process.kill(owner.pid,0);}catch(error){if(error.code==='ESRCH')alive=false;}}
      if(alive)throw fail('Importazione già in corso: attendi l’esito e aggiorna il registro importazioni.',409);
      await fs.unlink(lockPath);handle=await fs.open(lockPath,'wx');
    }
    try {await handle.writeFile(JSON.stringify({pid:process.pid,startedAt:new Date().toISOString()}));return await action();}
    finally{await handle.close();await fs.unlink(lockPath).catch(()=>{});}
  }
  async function check(input,client) {
    const initial=validateDraft(input);
    if(initial.errors.length)return {...initial,draft:input,canCreate:false};
    const draft=await resolveDraft(input,client);
    const validation=validateDraft(draft);
    const errors=[...validation.errors,...draft.lookupIssues];
    const permissions=await inspectPermissions(client);
    if(permissions.missing.length)errors.push(`Permessi Webservice mancanti: ${permissions.missing.join(' · ')}.`);
    if(!String(draft.externalReference||'').trim())errors.push('Il riferimento interno CSV è necessario per impedire importazioni duplicate.');
    for(const row of draft.items)if(row.taxRate==null)errors.push(`Aliquota del prodotto ${row.productId} non verificata.`);
    const grouped=new Map();
    for(const row of draft.items){const key=`${row.productId}:${row.productAttributeId}`;if(grouped.has(key)&&importAmount(grouped.get(key).priceIncl)!==importAmount(row.priceIncl))errors.push(`Il prodotto ${row.productId} compare con prezzi diversi: separa gli ordini.`);grouped.set(key,row);}
    const paymentModule=String(draft.paymentModule||draft.shopDefaults?.paymentModule||'');
    if(!/^[a-zA-Z0-9_]+$/.test(paymentModule))errors.push('Nome modulo di pagamento non valido.');
    draft.paymentModule=paymentModule;
    const customer=await client.get('customers',IMPORT_CUSTOMER_ID);
    if(!customer||text(customer.active)!=='1'||text(customer.deleted)==='1'||!text(customer.secure_key))errors.push('Cliente importazione non disponibile o chiave cliente assente.');
    draft.shopId=String(client.shopId||text(customer?.id_shop)||'1');
    for(const [resource,singular,key]of [['currencies','currency','currencyId'],['languages','language','languageId'],['order_states','order_state','orderStateId'],['countries','country',null]]) {
      const selected=key?draft[key]:draft.delivery.countryId;
      if(!id(selected))continue;
      const entity=(await client.request(`${resource}/${selected}`,{method:'GET'})).prestashop?.[singular];
      if(!entity||text(entity.id)!==String(selected)||text(entity.deleted)==='1'||(resource!=='order_states'&&text(entity.active)!=='1'))errors.push(`Selezione ${resource} non disponibile.`);
      if(resource==='order_states'&&text(entity?.invoice)==='1')errors.push('Per questa prima importazione scegli uno stato finale che non emetta fattura.');
      if(resource==='countries'&&text(entity?.contains_states)==='1'&&!id(draft.delivery.stateId))errors.push('Seleziona provincia / regione di consegna.');
      if(resource==='currencies'&&text(entity?.iso_code)!=='EUR')errors.push('Il flusso di creazione attuale richiede Euro.');
    }
    if(draft.delivery.stateId){const state=await client.get('states',draft.delivery.stateId);if(!state||text(state.id_country)!==String(draft.delivery.countryId)||text(state.active)!=='1')errors.push('Provincia / regione incompatibile con il paese.');}
    const globalState=draft.shopDefaults?.webserviceOrderStateId;
    if(!id(globalState))errors.push('Stato globale Webservice non verificato.');
    else {const state=await client.get('order_states',globalState);if(!state||text(state.id)!==String(globalState)||text(state.invoice)==='1')errors.push('Lo stato globale non è disponibile o emette fattura: importazione bloccata prima della creazione.');}
    for(const row of draft.items){
      const product=await client.get('products',row.productId);
      if(!product||text(product.active)!=='1')errors.push(`Prodotto ${row.productId} non disponibile.`);
      const combos=array(product?.associations?.combinations?.combination).map(c=>text(c.id));
      if((combos.length&&!combos.includes(String(row.productAttributeId)))||(!combos.length&&String(row.productAttributeId)!=='0'))errors.push(`Combinazione del prodotto ${row.productId} non valida.`);
      if(Number(text(product?.customizable))>0)errors.push(`Prodotto ${row.productId} personalizzabile: servono dati di personalizzazione non presenti nel CSV.`);
      if(text(product?.is_virtual)==='1')errors.push(`Prodotto ${row.productId} virtuale: questo flusso gestisce ordini con spedizione fisica.`);
    }
    if(/^[a-zA-Z0-9_]+$/.test(paymentModule)){
      const examples=await list(client,'orders','order',{display:'[id,module]','filter[module]':`[${paymentModule}]`,limit:'0,1'});
      if(!examples.length)errors.push(`Modulo ${paymentModule} non verificabile da ordini esistenti: controlla il suo nome tecnico.`);
    }
    if(permissions.resources?.find(r=>r.resource==='contacts')?.granted.GET){
      const contacts=await list(client,'contacts','contact',{display:'[id]',limit:'0,1'});
      draft.noteContactId=text(contacts[0]?.id);if(!id(draft.noteContactId))errors.push('Nessun contatto PrestaShop disponibile per la nota privata.');
    }
    const names=draft.delivery;
    if(names.firstName.length>32||names.lastName.length>32)errors.push('Nome o cognome supera i 32 caratteri consentiti dall’indirizzo PrestaShop.');
    const warnings=[...validation.warnings.filter(w=>!w.includes('ancora da completare')),'La creazione può inviare le notifiche iniziali e registrare il pagamento. Lo stato finale sarà applicato senza richiedere un’altra email.','PrestaShop ricalcola inizialmente la spedizione: il flusso riconcilia poi importi e stato. Le eventuali notifiche iniziali possono precedere la riconciliazione.'];
    return {...validation,draft,errors:[...new Set(errors.filter(Boolean))],warnings,permissions,canCreate:errors.length===0};
  }
  async function preflight(input) {
    const client=await getClient();const result=await check(input,client);
    if(!result.canCreate)return result;
    const key=jobKey(client,result.draft);const existing=await read(`${key}.json`);
    if(existing)return {...result,canCreate:false,existingJob:publicJob(existing),errors:[existing.status==='complete'?`Riferimento già importato: ordine ${existing.ids.orderId}.`:'Esiste un’importazione da recuperare. Usa il recupero sullo stesso ordine.']};
    try {await checkDeletedReference(client,key);}catch(error){if(error.statusCode===409)return {...result,canCreate:false,errors:[error.message]};throw error;}
    const preflightId=randomUUID();const expiresAt=new Date(Date.now()+15*60*1000).toISOString();
    const reset=await read(`reset-${key}.json`);
    await write(`check-${preflightId}.json`,{draft:result.draft,fingerprint:hash(JSON.stringify(businessDraft(result.draft))),shopKey:shopKey(client),jobId:key,generation:reset?.generation||'',expiresAt});
    return {...result,preflightId,jobId:key,expiresAt};
  }
  async function writableEntity(client,resource,singular,original,patch,omit=[]) {
    const schema=(await client.request(resource,{method:'GET',params:{schema:'synopsis'}})).prestashop?.[singular];
    if(!schema)throw fail(`Schema ${resource} non disponibile.`,409);
    const result={id:text(original.id)};
    for(const [key,value]of Object.entries(original)){
      if(key==='associations'||key.startsWith('@_')||omit.includes(key)||!(key in schema))continue;
      if(String(schema[key]?.['@_read_only'])==='true'||String(schema[key]?.['@_readOnly'])==='true')continue;
      result[key]=cleanScalar(value);
    }
    const body={...result,...patch};
    if(resource==='orders'){
      body.reference=text(patch.reference??original.reference);
      // In 1.7.6.5 omitting current_state clears it. setWsCurrentState(0)
      // calls setCurrentState(0), which returns without changing state/history.
      // Sending the real state would invoke addWithemail even if unchanged.
      body.current_state='0';
      body.shipping_number=text(patch.shipping_number??original.shipping_number);
    }
    return body;
  }
  async function run(client,job) {
    const save=async()=>{job.updatedAt=new Date().toISOString();await write(`${job.id}.json`,job);};
    const checkpoint=async(stage)=>{job.stage=stage;job.status='running';job.message='';await save();};
    async function ensure(key,resource,singular,body,reconcile) {
      if(id(job.ids[key]))return job.ids[key];
      const prior=await reconcile();
      if(prior.length>1)throw fail(`Più risorse ${resource} corrispondono all’importazione. Non viene eseguito un altro POST.`,409);
      if(prior.length===1){job.ids[key]=text(prior[0].id);delete job.pending[key];await save();return job.ids[key];}
      if(job.pending[key])throw fail(`Esito precedente di ${resource} non confermato. Nessun altro POST viene inviato: ricontrollare la risorsa su PrestaShop.`,409);
      job.pending[key]={at:new Date().toISOString(),resource};await save();
      try {
        const result=await client.post(resource,singular,body);
        const entity=result?.prestashop?.[singular];
        if(id(text(entity?.id))){job.ids[key]=text(entity.id);delete job.pending[key];await save();return job.ids[key];}
      }catch(error){
        job.lastFailure=getImportFailure(error,client,resource);
        job.pending[key].failure=job.lastFailure;
        await save();
      }
      const found=await reconcile();
      if(found.length!==1||!id(text(found[0].id)))throw fail(`Creazione ${resource} non confermata.${job.lastFailure?.resource===resource?` PrestaShop${job.lastFailure.httpStatus?` HTTP ${job.lastFailure.httpStatus}`:''}: ${job.lastFailure.message}`:''} Interrompo senza duplicare la richiesta.`,409);
      job.ids[key]=text(found[0].id);delete job.pending[key];await save();return job.ids[key];
    }
    try {
      const d=job.draft;const resourceKey=job.resourceKey||job.id;const marker=`OrderConsole:${resourceKey.slice(0,32)}`;const alias=`Import ${resourceKey.slice(0,24)}`;
      await checkpoint('address');
      if(job.ids.invoiceAddressId)await verifyImportInvoiceAddress(client);
      const addressBody={id_customer:IMPORT_CUSTOMER_ID,id_country:d.delivery.countryId,id_state:d.delivery.stateId||'0',alias,firstname:d.delivery.firstName,lastname:d.delivery.lastName,address1:d.delivery.address1,address2:d.delivery.address2||'',postcode:d.delivery.postcode,city:d.delivery.city,phone_mobile:d.delivery.phone||''};
      // Older attempts must keep their saved mobile-only address contract.
      if(job.addressPhoneField==='phone') {
        addressBody.phone=d.delivery.phone||'';
        addressBody.phone_mobile='';
      }
      const verifyAddress=row=>{for(const field of Object.keys(addressBody))if(text(row?.[field])!==String(addressBody[field]))throw fail('L’indirizzo di recupero non corrisponde alla bozza.',409);};
      const addressId=await ensure('addressId','addresses','address',addressBody,async()=>{
        const rows=await list(client,'addresses','address',{'filter[id_customer]':`[${IMPORT_CUSTOMER_ID}]`,'filter[alias]':`[${alias}]`});
        for(const row of rows)verifyAddress(row);
        return rows;
      });
      const invoiceAddressId=jobInvoiceAddressId(job);
      const customer=await client.get('customers',IMPORT_CUSTOMER_ID);
      if(!customer||text(customer.active)!=='1'||!text(customer.secure_key))throw fail('Cliente non disponibile: importazione interrotta.',409);
      await checkpoint('cart');
      // Older attempts used gift_message as their recovery marker. Preserve
      // that contract when resuming an existing or uncertain cart creation.
      // New carts are identified by their unique import address instead.
      if (job.cartMessage === undefined) {
        job.cartMessage = job.ids.cartId || job.pending.cartId ? marker : String(d.orderMessage ?? '');
        await save();
      }
      const cartMessage=job.cartMessage;
      const rows=new Map();for(const item of d.items){const key=`${item.productId}:${item.productAttributeId}`;const old=rows.get(key);rows.set(key,{...item,quantity:String(Number(old?.quantity||0)+Number(item.quantity))});}
      const cartId=await ensure('cartId','carts','cart',{id_customer:IMPORT_CUSTOMER_ID,id_address_delivery:addressId,id_address_invoice:invoiceAddressId,id_currency:d.currencyId,id_lang:d.languageId,id_shop:d.shopId,secure_key:text(customer.secure_key),id_carrier:d.carrierMode==='manual'?d.carrierId:'0',gift:'0',gift_message:cartMessage,associations:{cart_rows:{cart_row:[...rows.values()].map(item=>({id_product:item.productId,id_product_attribute:item.productAttributeId,id_address_delivery:addressId,id_customization:'0',quantity:item.quantity}))}}},async()=>{
        const found=await list(client,'carts','cart',{'filter[id_customer]':`[${IMPORT_CUSTOMER_ID}]`,'filter[id_address_delivery]':`[${addressId}]`});
        for(const cart of found){if(text(cart.id_customer)!==IMPORT_CUSTOMER_ID||text(cart.id_address_delivery)!==addressId||text(cart.id_address_invoice)!==invoiceAddressId||text(cart.id_currency)!==String(d.currencyId)||text(cart.gift_message)!==cartMessage)throw fail('Il carrello di recupero non corrisponde alla bozza.',409);}
        return found;
      });
      await checkpoint('specific_prices');
      for(const item of rows.values()){
        const key=`price-${item.productId}-${item.productAttributeId}`;
        await ensure(key,'specific_prices','specific_price',{id_shop:d.shopId,id_shop_group:'0',id_cart:cartId,id_product:item.productId,id_product_attribute:item.productAttributeId,id_currency:d.currencyId,id_country:d.delivery.countryId,id_group:'0',id_customer:IMPORT_CUSTOMER_ID,id_specific_price_rule:'0',price:item.priceExcl,from_quantity:'1',reduction:'0',reduction_tax:'0',reduction_type:'amount',from:'0000-00-00 00:00:00',to:'0000-00-00 00:00:00'},async()=>{
          const found=await list(client,'specific_prices','specific_price',{'filter[id_cart]':`[${cartId}]`,'filter[id_product]':`[${item.productId}]`,'filter[id_product_attribute]':`[${item.productAttributeId}]`});
          for(const row of found)if(Math.abs(Number(text(row.price))-Number(item.priceExcl))>0.000002||Number(text(row.reduction))!==0||text(row.id_customer)!==IMPORT_CUSTOMER_ID)throw fail('Prezzo specifico esistente diverso dalla bozza.',409);
          return found;
        });
      }
      const currentCart=await client.get('carts',cartId);
      verifyAddress(await client.get('addresses',addressId));
      if(job.ids.invoiceAddressId)await verifyImportInvoiceAddress(client);
      const currentRows=array(currentCart?.associations?.cart_rows?.cart_row);
      if(!currentCart||text(currentCart.id_customer)!==IMPORT_CUSTOMER_ID||text(currentCart.id_address_delivery)!==addressId||text(currentCart.id_address_invoice)!==invoiceAddressId||text(currentCart.id_currency)!==String(d.currencyId)||text(currentCart.id_lang)!==String(d.languageId)||text(currentCart.gift_message)!==cartMessage||currentRows.length!==rows.size)throw fail('Il carrello è cambiato: creazione ordine interrotta.',409);
      for(const row of currentRows){const expected=rows.get(`${text(row.id_product)}:${text(row.id_product_attribute)||'0'}`);if(!expected||text(row.quantity)!==expected.quantity)throw fail('Le righe del carrello sono cambiate: creazione ordine interrotta.',409);}
      await checkpoint('order');
      const totals=importTotals(d);
      const orderId=await ensure('orderId','orders','order',{id_address_delivery:addressId,id_address_invoice:invoiceAddressId,id_cart:cartId,id_currency:d.currencyId,id_lang:d.languageId,id_customer:IMPORT_CUSTOMER_ID,id_carrier:d.carrierMode==='manual'?d.carrierId:'0',module:d.paymentModule,payment:d.payment,total_paid:totals.total.toFixed(2),total_paid_real:totals.total.toFixed(2),total_products:totals.productsExcl.toFixed(6),total_products_wt:totals.productsIncl.toFixed(2),conversion_rate:'1',id_shop:d.shopId},()=>list(client,'orders','order',{'filter[id_cart]':`[${cartId}]`}));
      const created=await list(client,'orders','order',{'filter[id_cart]':`[${cartId}]`});
      job.orderIds=created.map(o=>text(o.id));await save();
      if(created.length!==1||text(created[0].id)!==orderId)throw fail('Il carrello ha generato più ordini: verifica manuale richiesta. Nessun ordine viene ricreato.',409);
      let order=await client.get('orders',orderId);
      order=await repairImportedOrderMetadata({client,job,order,list,writableEntity,save});
      if(job.reference&&job.reference!==text(order.reference))throw fail('Il riferimento ordine è stato modificato: verifica manuale richiesta.',409);
      job.reference=text(order.reference);job.actualInitialStateId??=text(order.current_state);
      if(text(order.id_customer)!==IMPORT_CUSTOMER_ID||text(order.id_cart)!==cartId)throw fail('Ordine creato non coerente con cliente e carrello.',409);
      if(Number(text(order.invoice_number))>0)throw fail('L’ordine ha già una fattura: riconciliazione automatica interrotta.',409);
      await reconcileImportedAmounts({client,job,draft:d,rows,list,writableEntity,resolveDraft,inspectPermissions,save,checkpoint,validateOnly:true});
      await checkpoint('final_state');
      const state=await finalizeImportedOrderState(client,{orderId,cartId,customerId:IMPORT_CUSTOMER_ID,reference:job.reference},d.orderStateId,async value=>{job.stateChange=value;await save();});
      if(state.status!=='complete')throw fail(state.message||'Cambio stato da recuperare.',409);
      await reconcileImportedAmounts({client,job,draft:d,rows,list,writableEntity,resolveDraft,inspectPermissions,save,checkpoint});
      await checkpoint('private_note');
      // customer_thread.token is VARCHAR(12) in PrestaShop 1.7.6.5.
      const threadToken=resourceKey.slice(0,12);
      const threadId=await ensure('threadId','customer_threads','customer_thread',{id_lang:d.languageId,id_shop:d.shopId,id_customer:IMPORT_CUSTOMER_ID,id_order:orderId,id_contact:d.noteContactId,email:text(customer.email),token:threadToken,status:'closed'},async()=>{
        const found=await list(client,'customer_threads','customer_thread',{'filter[token]':`[${threadToken}]`});
        for(const row of found)if(text(row.id_order)!==orderId||text(row.id_customer)!==IMPORT_CUSTOMER_ID)throw fail('Discussione di recupero non coerente con l’ordine.',409);
        return found;
      });
      const note=html(`${marker}\n${buildImportNotes(d)}\nData origine CSV: ${d.submissionDate||'non indicata'}`);
      await ensure('messageId','customer_messages','customer_message',{id_customer_thread:threadId,id_employee:'0',message:note,private:'1',read:'1'},async()=>{
        const messages=await list(client,'customer_messages','customer_message',{'filter[id_customer_thread]':`[${threadId}]`});
        return messages.filter(m=>text(m.message)===note&&text(m.private)==='1');
      });
      job.status='complete';job.stage='complete';job.message=job.fiscalVerification==='not_recalculated'?`Ordine ${job.reference} creato; importi e pagamento allineati. Ricalcolo fiscale interno non eseguito dal Webservice.`:`Ordine ${job.reference} creato e verificato.`;
      if(job.actualInitialStateId!==String(d.shopDefaults.webserviceOrderStateId))job.warnings.push(`PrestaShop ha assegnato inizialmente lo stato ${job.actualInitialStateId}; lo stato finale verificato è ${d.orderStateId}.`);
      await save();
      try {await appendLog({at:new Date().toISOString(),operation:'order-import',simulate:false,status:'ok',orderId,reference:job.reference,externalReference:d.externalReference,jobId:job.id});}
      catch {job.warnings.push('Ordine completato; scrittura nel registro attività non riuscita. Il registro importazione è salvato.');await save();}
      return publicJob(job);
    }catch(error){
      job.status='needs_recovery';job.message=error.statusCode?error.message:`Operazione ${job.stage} non completata. Verifica e recupera l’importazione senza ricreare l’ordine.`;
      await save();
      await appendLog({at:new Date().toISOString(),operation:'order-import',simulate:false,status:'error',orderId:job.ids.orderId||'',jobId:job.id,message:job.message,lastFailure:job.lastFailure||null}).catch(()=>{});
      return describeJob(job,client);
    }
  }
  async function create(preflightId,confirmed) {
    if(confirmed!==true||!/^[a-f0-9-]{36}$/.test(String(preflightId||'')))throw fail('Conferma esplicita e verifica preliminare richieste.');
    const prepared=await read(`check-${preflightId}.json`);
    if(!prepared||Date.parse(prepared.expiresAt)<Date.now())throw fail('Verifica scaduta: verifica nuovamente la bozza.',409);
    const client=await getClient();
    if(shopKey(client)!==prepared.shopKey)throw fail('Il negozio configurato è cambiato: ripeti la verifica.',409);
    return locked(prepared.jobId,async()=>{
      const reset=await read(`reset-${prepared.jobId}.json`);
      if((prepared.generation||'')!==(reset?.generation||''))throw fail('Il riferimento è stato sbloccato: ripeti la verifica prima di creare un nuovo ordine.',409);
      const existing=await read(`${prepared.jobId}.json`);
      if(existing){
        if(hash(JSON.stringify(businessDraft(existing.draft)))!==prepared.fingerprint)throw fail('Esiste già un’importazione dello stesso riferimento con dati diversi. Apri il registro importazioni.',409);
        if(existing.ids.orderId){const described=await describeJob(existing,client);if(existing.status==='complete'||described.orderPresence?.status!=='present')return described;}
        return run(client,existing);
      }
      await checkDeletedReference(client,prepared.jobId);
      const checked=await check(prepared.draft,client);
      if(!checked.canCreate)throw fail(checked.errors.join(' '),409);
      if(hash(JSON.stringify(businessDraft(checked.draft)))!==prepared.fingerprint)throw fail('Dati o imposte cambiati: ripeti la verifica prima di creare l’ordine.',409);
      const job={id:prepared.jobId,resourceKey:hash(`${prepared.jobId}:${preflightId}`),shopKey:prepared.shopKey,draft:checked.draft,addressPhoneField:'phone',ids:{invoiceAddressId:checked.draft.invoiceAddressId},pending:{},status:'running',stage:'starting',warnings:[],createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
      await write(`${job.id}.json`,job);return run(client,job);
    });
  }
  async function recover(key,confirmed) {
    if(confirmed!==true||!/^[a-f0-9]{64}$/.test(String(key)))throw fail('Conferma e ID importazione validi richiesti.');
    const client=await getClient();return locked(key,async()=>{
      const job=await read(`${key}.json`);if(!job)throw fail('Importazione non trovata.',404);
      if(job.shopKey!==shopKey(client))throw fail('Il negozio configurato è diverso da quello dell’importazione.',409);
      if(job.ids.orderId){const described=await describeJob(job,client);if(job.status==='complete'||described.orderPresence?.status!=='present')return described;}
      const permissions=await inspectPermissions(client);if(permissions.missing.length)throw fail(`Permessi mancanti: ${permissions.missing.join(' · ')}.`,409);
      return run(client,job);
    });
  }
  async function inspectOrderPresence(job,client) {
    const base={status:'unknown',canReset:false,checkedAt:new Date().toISOString()};
    try {
      if(job.shopKey!==shopKey(client)||!id(job.ids.orderId)||!id(job.ids.cartId))return base;
      const knownIds=[...new Set([job.ids.orderId,...(job.orderIds||[])].map(String))];
      if(knownIds.length>100||knownIds.some(value=>!id(value)))return base;
      const known=await Promise.all(knownIds.map(async orderId=>{
        try {const order=await client.get('orders',orderId);return text(order?.id)===orderId?order:null;}
        catch(error){if(Number(error.status)===404)return false;throw error;}
      }));
      const response=await client.request('orders',{method:'GET',params:{display:'[id,id_cart,id_customer]','filter[id_cart]':`[${job.ids.cartId}]`,limit:'0,101'}});
      if(!response?.prestashop||!Object.hasOwn(response.prestashop,'orders'))return base;
      const linked=array(response.prestashop.orders?.order);
      if(linked.some(order=>!id(text(order.id))||text(order.id_cart)!==String(job.ids.cartId)))return base;
      const current=known.find(order=>order&&text(order.id)===String(job.ids.orderId)&&text(order.id_cart)===String(job.ids.cartId)&&text(order.id_customer)===IMPORT_CUSTOMER_ID);
      if(current){
        const presence={...base,status:'present'};
        try {const details=await list(client,'order_details','order_detail',{'filter[id_order]':`[${job.ids.orderId}]`});presence.amountCheck=checkImportedAmounts(job.draft,current,details);}catch{}
        return presence;
      }
      if(linked.length||known.some(Boolean))return {...base,status:'conflict'};
      if(known.some(order=>order!==false))return base;
      try {const cart=await client.get('carts',job.ids.cartId);if(text(cart?.id)!==String(job.ids.cartId)||text(cart?.id_customer)!==IMPORT_CUSTOMER_ID)return base;}
      catch(error){if(Number(error.status)!==404)throw error;}
      return {...base,status:'missing',canReset:Boolean(job.removedAt)&&job.status!=='running'};
    }catch{return base;}
  }
  async function describeJob(job,client) {
    const result=publicJob(job);
    result.sourceCsv=job.draft.sourceCsv||null;
    result.fileName=job.draft.fileName||'';
    result.summary={recipient:job.draft.delivery?.fullName||'',customerName:job.draft.customerName||'',payment:job.draft.payment||''};
    if(job.ids.orderId&&job.status!=='running'){
      try{client??=await getClient();result.orderPresence=await inspectOrderPresence(job,client);if(result.orderPresence.amountCheck)result.amountCheck=result.orderPresence.amountCheck;}
      catch{result.orderPresence={status:'unknown',canReset:false};}
    }
    if(job.status==='complete'||job.ids.orderId||!job.pending?.orderId||!id(job.ids.cartId))return result;
    result.orderRetry={canRetry:false};
    try {
      client??=await getClient();
      if(job.shopKey!==shopKey(client))return result;
      const orders=await list(client,'orders','order',{'filter[id_cart]':`[${job.ids.cartId}]`});
      if(orders.length)return result;
      const cart=await client.get('carts',job.ids.cartId);
      if(text(cart?.id)!==job.ids.cartId||text(cart?.id_customer)!==IMPORT_CUSTOMER_ID)return result;
      const payment=await findWirePaymentModule(client);
      if(!['bankwire','ps_wirepayment'].includes(job.draft.paymentModule)||!payment.module||payment.module===job.draft.paymentModule)return result;
      if(!(Date.now()-Date.parse(job.pending.orderId.at)>=120000))return result;
      result.orderRetry={canRetry:true,previousModule:job.draft.paymentModule,paymentModule:payment.module,cartId:job.ids.cartId,checkedAt:new Date().toISOString()};
    }catch {result.orderRetry.message='Verifica del carrello non disponibile: riprova ad aggiornare l’importazione.';}
    return result;
  }
  async function retryOrder(key,confirmed,paymentModule) {
    if(confirmed!==true||!/^[a-f0-9]{64}$/.test(String(key)))throw fail('Conferma esplicita e ID importazione validi richiesti.');
    const client=await getClient();
    return locked(key,async()=>{
      const job=await read(`${key}.json`);if(!job)throw fail('Importazione non trovata.',404);
      if(job.shopKey!==shopKey(client))throw fail('Il negozio configurato è diverso da quello dell’importazione.',409);
      if(job.status==='complete')return publicJob(job);
      const diagnosis=await describeJob(job,client);
      if(!diagnosis.orderRetry?.canRetry||diagnosis.orderRetry.paymentModule!==paymentModule)throw fail('Nuovo tentativo non consentito: aggiorna il registro e recupera l’importazione esistente.',409);
      const permissions=await inspectPermissions(client);if(permissions.missing.length)throw fail(`Permessi mancanti: ${permissions.missing.join(' · ')}.`,409);
      job.retryCorrections??=[];
      job.retryCorrections.push({at:new Date().toISOString(),confirmed:true,previousModule:job.draft.paymentModule,paymentModule,previousPending:job.pending.orderId,reason:'Correzione modulo bonifico dopo verifica assenza ordine sul carrello'});
      job.draft.paymentModule=paymentModule;
      delete job.pending.orderId;
      await write(`${job.id}.json`,job);
      return run(client,job);
    });
  }
  async function getJob(key) {if(!/^[a-f0-9]{64}$/.test(String(key)))throw fail('ID importazione non valido.');const job=await read(`${key}.json`);if(!job)throw fail('Importazione non trovata.',404);return describeJob(job);}
  async function setRemoved(key,removed) {
    if(!/^[a-f0-9]{64}$/.test(String(key)))throw fail('ID importazione non valido.');
    const client=await getClient();
    return locked(key,async()=>{
      const job=await read(`${key}.json`);if(!job)throw fail('Importazione non trovata.',404);
      if(job.shopKey!==shopKey(client))throw fail('Il negozio configurato è diverso da quello dell’importazione.',409);
      if(removed)job.removedAt??=new Date().toISOString();else delete job.removedAt;
      await write(`${key}.json`,job);
      return publicJob(job);
    });
  }
  async function resetRemoved(key,confirmed) {
    if(confirmed!==true||!/^[a-f0-9]{64}$/.test(String(key)))throw fail('Conferma esplicita e ID importazione validi richiesti.');
    const client=await getClient();
    return locked(key,async()=>{
      const job=await read(`${key}.json`);if(!job)throw fail('Importazione non trovata.',404);
      const presence=await inspectOrderPresence(job,client);
      if(!presence.canReset||presence.status!=='missing')throw fail('Sblocco non consentito: archivia la voce e verifica che tutti gli ordini collegati siano assenti su PrestaShop.',409);
      const resetAt=new Date().toISOString();
      await fs.mkdir(file('history'),{recursive:true});
      await write(`history/${key}-${randomUUID()}.json`,{...job,resetAt,resetReason:'Ordini non più presenti su PrestaShop; sblocco esplicito del riferimento CSV',orderPresence:presence});
      await write(`reset-${key}.json`,{at:resetAt,generation:randomUUID()});
      await fs.unlink(file(`${key}.json`));
      return {reset:true,externalReference:job.draft.externalReference};
    });
  }
  async function checkDeletedReference(client,key) {
    const guard=await read(`deleted-${key}.json`);if(!guard)return;
    if(guard.shopKey!==shopKey(client))throw fail('Il negozio configurato è diverso da quello del riferimento eliminato.',409);
    if(!guard.orderAttempted)return;
    if(guard.pendingUntil&&!Number.isFinite(Date.parse(guard.pendingUntil)))throw fail('Il precedente invio non è verificabile: controllo manuale richiesto.',409);
    if(Date.parse(guard.pendingUntil)>Date.now())throw fail('Il precedente invio è ancora da verificare. Attendi due minuti prima di controllare nuovamente questo riferimento.',409);
    if(!guard.cartIds?.length||guard.cartIds.length>100||guard.orderIds.length>100)throw fail('Impossibile verificare il riferimento eliminato: controllo manuale richiesto.',409);
    try {
      for(const orderId of guard.orderIds){
        try {
          const order=await client.get('orders',orderId);
          if(!id(text(order?.id)))throw fail('Risposta ordine non verificabile: nuova importazione bloccata.',409);
          throw fail(`Voce eliminata dal registro, ma l’ordine ${text(order.id)} è ancora presente su PrestaShop. Questo riferimento CSV non può essere importato nuovamente.`,409);
        }catch(error){if(Number(error.status)!==404)throw error;}
      }
      for(const cartId of guard.cartIds){
        const response=await client.request('orders',{method:'GET',params:{display:'[id,id_cart]','filter[id_cart]':`[${cartId}]`,limit:'0,101'}});
        if(!response?.prestashop||!Object.hasOwn(response.prestashop,'orders'))throw fail('Elenco ordini non verificabile: nuova importazione bloccata.',409);
        const linked=array(response.prestashop.orders?.order);
        if(linked.length)throw fail(`Voce eliminata dal registro, ma il carrello ${cartId} è collegato a ordini su PrestaShop. Nuova importazione bloccata per evitare duplicati.`,409);
        try {const cart=await client.get('carts',cartId);if(text(cart?.id)!==cartId||text(cart?.id_customer)!==IMPORT_CUSTOMER_ID)throw fail('Il carrello precedente non è verificabile per il cliente importazioni.',409);}
        catch(error){if(Number(error.status)!==404)throw error;}
      }
    }catch(error){if(error.statusCode===409)throw error;throw fail('Impossibile verificare gli ordini su PrestaShop. La voce è eliminata dal registro; una nuova importazione dello stesso riferimento resta bloccata fino alla verifica.',409);}
  }
  async function deleteJob(key,confirmed) {
    if(confirmed!==true||!/^[a-f0-9]{64}$/.test(String(key)))throw fail('Conferma esplicita e ID importazione validi richiesti.');
    const client=await getClient();
    return locked(key,async()=>{
      const job=await read(`${key}.json`);if(!job)throw fail('Importazione non trovata.',404);
      if(job.shopKey!==shopKey(client))throw fail('Il negozio configurato è diverso da quello dell’importazione.',409);
      const previous=await read(`deleted-${key}.json`);
      const cartIds=[...new Set([...(previous?.cartIds||[]),job.ids.cartId].filter(id).map(String))];
      const orderIds=[...new Set([...(previous?.orderIds||[]),job.ids.orderId,...(job.orderIds||[])].filter(id).map(String))];
      const pendingDate=job.pending?.orderId?Date.parse(job.pending.orderId.at)+120000:Date.parse(previous?.pendingUntil||'');
      const pendingUntil=Number.isFinite(pendingDate)?new Date(pendingDate).toISOString():job.pending?.orderId?'unconfirmed':previous?.pendingUntil||'';
      await write(`deleted-${key}.json`,{shopKey:job.shopKey,cartIds,orderIds,orderAttempted:Boolean(previous?.orderAttempted||orderIds.length||job.pending?.orderId||['order','final_state','shipping','private_note','complete'].includes(job.stage)),pendingUntil,deletedAt:new Date().toISOString()});
      await write(`reset-${key}.json`,{at:new Date().toISOString(),generation:randomUUID()});
      await fs.unlink(file(`${key}.json`));
      return {deleted:true,id:key};
    });
  }
  async function jobs({includeRemoved=false}={}) {await fs.mkdir(directory,{recursive:true});const names=(await fs.readdir(directory)).filter(n=>/^[a-f0-9]{64}\.json$/.test(n));const records=await Promise.all(names.map(n=>read(n)));return records.filter(job=>job&&(includeRemoved||!job.removedAt)).map(publicJob).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));}
  return {preflight,create,recover,retryOrder,getJob,jobs,setRemoved,resetRemoved,deleteJob};
}
