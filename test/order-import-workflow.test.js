import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createImportShopFixture } from '../scripts/fixtures/order-import-shop.mjs';
import { PrestashopClient } from '../src/prestashopClient.js';
import { createOrderImportWorkflow } from '../src/orderImportWorkflow.js';
import { parseOrderCsv, resolveImportDraft, validateOrderDraft, inspectImportPermissions } from '../src/orderImport.js';
import { getImportFailure } from '../src/orderImportErrors.js';
import { applyCsvRounding } from '../shared/order-import-rounding.js';

const csv=await fs.readFile(new URL('../scripts/fixtures/order-sample-se.csv',import.meta.url),'utf8');
async function setup(t){
  const dataRoot=await fs.mkdtemp(path.join(os.tmpdir(),'renamepresta-workflow-'));
  const shop=createImportShopFixture();
  const server=http.createServer((req,res)=>shop.handler(req,res).catch(e=>{res.statusCode=500;res.end(e.message);}));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await fs.rm(dataRoot,{recursive:true,force:true});});
  const client=new PrestashopClient({baseUrl:`http://127.0.0.1:${server.address().port}`,apiKey:'fixture'});
  const logs=[];
  const workflow=createOrderImportWorkflow({dataRoot,getClient:async()=>client,resolveDraft:resolveImportDraft,validateDraft:validateOrderDraft,inspectPermissions:inspectImportPermissions,appendLog:async row=>logs.push(row)});
  const draft=await resolveImportDraft(parseOrderCsv(csv),client);
  return {dataRoot,shop,workflow,draft,logs,client};
}
const writes=shop=>shop.calls.filter(c=>c.method!=='GET');
const createdCount=(shop,resource)=>shop.calls.filter(c=>c.method==='POST'&&c.resource===resource).length;

test('verifica stock in lettura deduplicata; insufficienza e permessi mancanti restano avvisi',async t=>{
  const {shop,workflow,draft,client}=await setup(t);
  assert.equal(draft.items[0].stockInfo.quantity,6);
  const before=shop.calls.filter(c=>c.resource==='stock_availables'&&c.method==='GET').length;
  const duplicate=await resolveImportDraft({...draft,items:[draft.items[0],{...draft.items[0],quantity:'8'}]},client);
  assert.equal(duplicate.items[0].stockInfo.quantity,6);
  assert.equal(shop.calls.filter(c=>c.resource==='stock_availables'&&c.method==='GET').length-before,1);
  const insufficient=await workflow.preflight(duplicate);
  assert.equal(insufficient.canCreate,true,insufficient.errors.join(' '));assert.ok(insufficient.warnings.some(w=>w.includes('scorte insufficienti')));
  shop.disabled.add('stock_availables:get');
  const denied=await workflow.preflight(draft);
  assert.equal(denied.canCreate,true,denied.errors.join(' '));assert.equal(denied.draft.items[0].stockInfo.quantity,null);
  assert.match(denied.draft.items[0].stockInfo.message,/GET su stock_availables/);
  assert.equal(writes(shop).length,0);
});

test('arrotondamento CSV: prodotti 218, spedizione 18, ordine e pagamento 236 con IVA ricalcolata',async t=>{
  const {shop,workflow,draft}=await setup(t);
  const rounded=applyCsvRounding(draft);
  const prepared=await workflow.preflight(rounded);assert.equal(prepared.canCreate,true,prepared.errors.join(' '));
  const result=await workflow.create(prepared.preflightId,true);assert.equal(result.status,'complete',result.message);
  const order=shop.records.orders.find(o=>o.id===result.orderId);
  assert.equal(Number(order.total_products_wt),218);assert.equal(Number(order.total_shipping_tax_incl),18);
  assert.equal(Number(order.total_paid),236);assert.equal(Number(order.total_paid_tax_excl),188.8);
  assert.equal(shop.records.order_payments[0].amount,'236.00');
  assert.equal(result.sourceRounded,'236.00');assert.equal(result.sourceTotal,'235.77');
  const stale={...rounded,shippingIncl:'20.00'};const invalid=await workflow.preflight(stale);
  assert.equal(invalid.canCreate,false);assert.ok(invalid.errors.some(e=>e.includes('arrotondamento CSV')));
});

test('telefono CSV solo in phone, mobile vuoto anche dopo recupero',async t=>{
  const {shop,workflow,draft}=await setup(t);
  shop.failures.set('PUT:order_carriers',['before']);
  const prepared=await workflow.preflight(draft);const pending=await workflow.create(prepared.preflightId,true);
  assert.equal(pending.status,'needs_recovery',pending.message);
  const address=shop.records.addresses.find(a=>a.id===pending.addressId);
  assert.equal(address.phone,draft.delivery.phone);assert.equal(address.phone_mobile,'');
  const result=await workflow.recover(pending.id,true);
  assert.equal(result.status,'complete',result.message);
  assert.equal(address.phone,draft.delivery.phone);assert.equal(address.phone_mobile,'');
  assert.equal(createdCount(shop,'addresses'),1);assert.equal(createdCount(shop,'orders'),1);
});

test('vecchio tentativo con solo mobile si recupera senza modificare indirizzi o duplicare ordini',async t=>{
  const {shop,workflow,draft,dataRoot}=await setup(t);
  shop.failures.set('PUT:order_carriers',['before']);
  const prepared=await workflow.preflight(draft);const pending=await workflow.create(prepared.preflightId,true);
  assert.equal(pending.status,'needs_recovery',pending.message);
  const file=path.join(dataRoot,'order-import-jobs',`${pending.id}.json`);
  const saved=JSON.parse(await fs.readFile(file,'utf8'));delete saved.addressPhoneField;
  await fs.writeFile(file,JSON.stringify(saved));
  const address=shop.records.addresses.find(a=>a.id===pending.addressId);
  delete address.phone;address.phone_mobile=draft.delivery.phone;
  const result=await workflow.recover(pending.id,true);
  assert.equal(result.status,'complete',result.message);
  assert.equal(address.phone_mobile,draft.delivery.phone);assert.equal(address.phone,undefined);
  assert.equal(createdCount(shop,'addresses'),1);assert.equal(createdCount(shop,'orders'),1);
  assert.equal(shop.calls.filter(c=>c.resource==='addresses'&&c.method==='PUT').length,0);
});

test('fatturazione fissa riutilizzata per ordini diversi; consegne distinte e IVA della destinazione',async t=>{
  const {shop,workflow,draft}=await setup(t);
  const billing=structuredClone(shop.records.addresses.find(a=>a.id==='355199'));
  const first=await workflow.preflight(draft);const a=await workflow.create(first.preflightId,true);
  const second=await workflow.preflight({...draft,externalReference:'ALTRO',delivery:{...draft.delivery,fullName:'MARIE DUPONT',countryId:'8',postcode:'92100',city:'PARIS'}});
  const b=await workflow.create(second.preflightId,true);
  assert.equal(a.status,'complete',a.message);assert.equal(b.status,'complete',b.message);
  const orders=[a,b].map(j=>shop.records.orders.find(o=>o.id===j.orderId));
  for(const order of orders)assert.equal(order.id_address_invoice,'355199');
  assert.notEqual(orders[0].id_address_delivery,orders[1].id_address_delivery);
  assert.equal(Number(orders[0].carrier_tax_rate),25);assert.equal(Number(orders[1].carrier_tax_rate),20);
  assert.equal(createdCount(shop,'addresses'),2);
  assert.deepEqual(shop.records.addresses.find(a=>a.id==='355199'),billing);
  assert.equal(shop.calls.filter(c=>c.resource==='addresses'&&c.method==='PUT').length,0);
});

for(const problem of ['deleted','owner','street','phone','missing'])test(`fatturazione ${problem}: blocca prima di creare indirizzi o ordini`,async t=>{
  const {shop,workflow,draft}=await setup(t);
  const address=shop.records.addresses.find(a=>a.id==='355199');
  if(problem==='deleted')address.deleted='1';
  if(problem==='owner')address.id_customer='999';
  if(problem==='street')address.address1='ALTRO INDIRIZZO';
  if(problem==='phone')address.phone='123456';
  if(problem==='missing')shop.records.addresses=shop.records.addresses.filter(a=>a.id!=='355199');
  const preflight=await workflow.preflight(draft);
  assert.equal(preflight.canCreate,false);assert.ok(preflight.errors.some(e=>/fatturazione/.test(e)));
  assert.equal(writes(shop).length,0);
});

test('indirizzo fisso modificato dopo verifica: nessuna scrittura sul negozio',async t=>{
  const {shop,workflow,draft}=await setup(t);
  const prepared=await workflow.preflight(draft);assert.equal(prepared.canCreate,true);
  shop.records.addresses.find(a=>a.id==='355199').deleted='1';
  await assert.rejects(workflow.create(prepared.preflightId,true),/fatturazione/);
  assert.equal(writes(shop).length,0);
});

test('vecchio tentativo ripreso mantiene fatturazione uguale alla consegna senza cambiare ordine',async t=>{
  const {shop,workflow,draft,dataRoot}=await setup(t);
  shop.failures.set('PUT:order_carriers',['before']);
  const prepared=await workflow.preflight(draft);const pending=await workflow.create(prepared.preflightId,true);
  assert.equal(pending.status,'needs_recovery',pending.message);
  const file=path.join(dataRoot,'order-import-jobs',`${pending.id}.json`);
  const saved=JSON.parse(await fs.readFile(file,'utf8'));
  delete saved.ids.invoiceAddressId;saved.draft.invoiceSameAsDelivery=true;saved.draft.invoiceAddressId='';
  shop.records.carts.find(c=>c.id===pending.cartId).id_address_invoice=saved.ids.addressId;
  shop.records.orders.find(o=>o.id===pending.orderId).id_address_invoice=saved.ids.addressId;
  await fs.writeFile(file,JSON.stringify(saved));
  const result=await workflow.recover(pending.id,true);
  assert.equal(result.status,'complete',result.message);
  assert.equal(shop.records.orders.find(o=>o.id===result.orderId).id_address_invoice,saved.ids.addressId);
  assert.equal(createdCount(shop,'orders'),1);
});

test('messaggio personalizzato passa dal carrello all’ordine e resta dopo il riallineamento importi',async t=>{
  const {shop,workflow,draft}=await setup(t);
  const prepared=await workflow.preflight({...draft,orderMessage:'Consegnare al magazzino — citofono Rossi & figli'});
  const result=await workflow.create(prepared.preflightId,true);
  assert.equal(result.status,'complete',result.message);
  const cart=shop.records.carts.find(c=>c.id===result.cartId);
  const order=shop.records.orders.find(o=>o.id===result.orderId);
  assert.equal(cart.gift_message,'Consegnare al magazzino — citofono Rossi & figli');
  assert.equal(order.gift_message,cart.gift_message);
  assert.equal(order.gift,'0');assert.equal(order.current_state,'10');assert.equal(shop.emails,1);
  assert.match(shop.records.customer_messages[0].message,/OrderConsole:/);
  assert.ok(!order.gift_message.includes('OrderConsole:'));
});

test('messaggio precompilato dal riferimento CSV e messaggio vuoto rispettato',async t=>{
  const {shop,workflow,draft}=await setup(t);
  assert.equal(draft.orderMessage,`Ordine importato da CSV — Riferimento: ${draft.externalReference}`);
  const prepared=await workflow.preflight({...draft,orderMessage:''});
  const result=await workflow.create(prepared.preflightId,true);
  assert.equal(result.status,'complete',result.message);
  assert.equal(shop.records.orders.find(o=>o.id===result.orderId).gift_message,'');
});

test('messaggio non valido viene respinto prima di scrivere su PrestaShop',async t=>{
  const {shop,workflow,draft}=await setup(t);
  for(const orderMessage of ['<script>alert(1)</script>','Consegna {urgente}','x'.repeat(2001)]){
    const prepared=await workflow.preflight({...draft,orderMessage});
    assert.equal(prepared.canCreate,false);assert.ok(prepared.errors.some(e=>e.includes('messaggio ordine')));
  }
  assert.equal(writes(shop).length,0);
});

test('carrello con messaggio comune e risposta persa recuperato una sola volta tramite indirizzo univoco',async t=>{
  const {shop,workflow,draft}=await setup(t);
  const first=await workflow.preflight({...draft,orderMessage:'Ordine interno'});
  const firstJob=await workflow.create(first.preflightId,true);assert.equal(firstJob.status,'complete',firstJob.message);
  shop.failures.set('POST:carts',['after-unreadable']);
  const second=await workflow.preflight({...draft,externalReference:'SECONDO',orderMessage:'Ordine interno'});
  const pending=await workflow.create(second.preflightId,true);assert.equal(pending.status,'needs_recovery');
  const result=await workflow.recover(pending.id,true);
  assert.equal(result.status,'complete',result.message);
  assert.notEqual(result.cartId,firstJob.cartId);assert.notEqual(result.orderId,firstJob.orderId);
  assert.equal(createdCount(shop,'carts'),2);assert.equal(createdCount(shop,'orders'),2);
  assert.equal(shop.records.orders.find(o=>o.id===result.orderId).gift_message,'Ordine interno');
});

test('recupero di un vecchio tentativo conserva il marker storico nel carrello',async t=>{
  const {shop,workflow,draft,dataRoot}=await setup(t);
  shop.failures.set('POST:specific_prices',['before']);
  const prepared=await workflow.preflight(draft);const pending=await workflow.create(prepared.preflightId,true);
  const file=path.join(dataRoot,'order-import-jobs',`${pending.id}.json`);
  const saved=JSON.parse(await fs.readFile(file,'utf8'));
  const marker=`OrderConsole:${(saved.resourceKey||saved.id).slice(0,32)}`;
  shop.records.carts.find(c=>c.id===pending.cartId).gift_message=marker;
  delete saved.cartMessage;
  await fs.writeFile(file,JSON.stringify(saved));
  // The pending price POST is deliberately uncertain; the important check is
  // that legacy cart verification succeeds without replacing its message.
  const result=await workflow.recover(pending.id,true);
  assert.equal(result.stage,'specific_prices');
  assert.ok(!result.message.includes('carrello'));
  assert.equal(shop.records.carts.find(c=>c.id===pending.cartId).gift_message,marker);
  assert.equal(createdCount(shop,'carts'),1);
});

test('flusso completo: prezzi per carrello, corriere nativo, spedizione CSV, nota privata e stato finale',async t=>{
  const {shop,workflow,draft,logs}=await setup(t);
  const prepared=await workflow.preflight(draft);
  assert.deepEqual(prepared.errors,[]);assert.equal(prepared.canCreate,true);assert.equal(writes(shop).length,0);
  const result=await workflow.create(prepared.preflightId,true);
  assert.equal(result.status,'complete',result.message);assert.ok(result.orderId);assert.ok(result.reference);
  const order=shop.records.orders.find(o=>o.id===result.orderId);
  assert.equal(order.current_state,'10');assert.equal(order.id_customer,'314615');assert.equal(order.id_address_invoice,'355199');assert.notEqual(order.id_address_delivery,order.id_address_invoice);
  assert.equal(result.totals.taxComplete,true);assert.equal(result.totals.productsIncl,217.57);assert.equal(result.totals.shippingIncl,18.2);assert.equal(result.totals.total,235.77);
  assert.equal(Number(order.total_paid),235.77);assert.equal(Number(order.total_shipping_tax_incl),18.2);assert.equal(order.id_carrier,'2');
  assert.equal(shop.records.specific_prices[0].price,'174.056000');assert.equal(shop.records.specific_prices[0].id_cart,result.cartId);
  assert.equal(shop.records.customer_messages[0].private,'1');assert.ok(shop.records.customer_messages[0].message.includes('1384086466143330947'));
  assert.equal(shop.records.customer_threads[0].token.length,12);
  assert.equal(shop.records.order_histories.length,1);assert.equal(shop.emails,1);
  assert.ok(logs.some(l=>l.status==='ok'));
  assert.ok(!shop.calls.some(c=>c.resource==='configurations'&&c.method!=='GET'));
  const repeated=await workflow.create(prepared.preflightId,true);assert.equal(repeated.orderId,result.orderId);assert.equal(createdCount(shop,'orders'),1);
  const duplicate=await workflow.preflight(draft);assert.equal(duplicate.canCreate,false);assert.equal(duplicate.existingJob.orderId,result.orderId);
});
test('permessi mancanti o mancata conferma impediscono qualsiasi scrittura',async t=>{
  const {shop,workflow,draft}=await setup(t);
  shop.disabled.add('customer_messages:post');
  const blocked=await workflow.preflight(draft);assert.equal(blocked.canCreate,false);assert.ok(blocked.errors.some(e=>e.includes('customer_messages')));
  await assert.rejects(workflow.create('bad',false));assert.equal(writes(shop).length,0);
});

test('rimozione e ripristino del registro conservano il blocco duplicati senza scritture sul negozio',async t=>{
  const {shop,workflow,draft}=await setup(t);
  const prepared=await workflow.preflight(draft);const job=await workflow.create(prepared.preflightId,true);
  const before=writes(shop).length;
  const removed=await workflow.setRemoved(job.id,true);
  assert.ok(removed.removedAt);assert.equal((await workflow.jobs()).length,0);
  assert.equal((await workflow.jobs({includeRemoved:true})).length,1);
  const duplicate=await workflow.preflight(draft);assert.equal(duplicate.canCreate,false);assert.equal(duplicate.existingJob.orderId,job.orderId);
  assert.equal((await workflow.getJob(job.id)).orderId,job.orderId);
  const restored=await workflow.setRemoved(job.id,false);assert.equal(restored.removedAt,'');assert.equal((await workflow.jobs()).length,1);
  assert.equal(writes(shop).length,before);
  await assert.rejects(workflow.setRemoved('../invalid',true),/non valido/);
});

test('una voce rimossa non perde i punti di recupero delle richieste incerte',async t=>{
  const {shop,workflow,draft,dataRoot}=await setup(t);shop.failures.set('POST:orders',['before']);
  const prepared=await workflow.preflight(draft);const job=await workflow.create(prepared.preflightId,true);
  await workflow.setRemoved(job.id,true);await workflow.setRemoved(job.id,false);
  const recovery=await workflow.recover(job.id,true);
  assert.equal(recovery.status,'needs_recovery');assert.equal(createdCount(shop,'orders'),1);
  const saved=JSON.parse(await fs.readFile(path.join(dataRoot,'order-import-jobs',`${job.id}.json`),'utf8'));
  assert.ok(saved.pending.orderId);assert.ok(saved.ids.cartId);
});

test('ordine eliminato: sblocco esplicito conserva storico e crea un tentativo con risorse nuove',async t=>{
  const {shop,workflow,draft,dataRoot}=await setup(t);
  const checked=await workflow.preflight(draft);const job=await workflow.create(checked.preflightId,true);
  await workflow.setRemoved(job.id,true);
  shop.records.orders=shop.records.orders.filter(order=>order.id!==job.orderId);
  const before=writes(shop).length;
  const missing=await workflow.getJob(job.id);
  assert.equal(missing.orderPresence.status,'missing');assert.equal(missing.orderPresence.canReset,true);
  const recovered=await workflow.recover(job.id,true);assert.equal(recovered.orderPresence.status,'missing');
  await assert.rejects(workflow.resetRemoved(job.id,false));
  await workflow.resetRemoved(job.id,true);
  assert.equal(writes(shop).length,before);assert.equal((await workflow.jobs({includeRemoved:true})).length,0);
  const history=await fs.readdir(path.join(dataRoot,'order-import-jobs','history'));assert.equal(history.length,1);
  const previous=JSON.parse(await fs.readFile(path.join(dataRoot,'order-import-jobs','history',history[0]),'utf8'));assert.equal(previous.ids.orderId,job.orderId);
  await assert.rejects(workflow.create(checked.preflightId,true),/sbloccato/);
  const fresh=await workflow.preflight({...draft,shippingIncl:'20.00'});assert.equal(fresh.canCreate,true);
  const next=await workflow.create(fresh.preflightId,true);assert.equal(next.status,'complete',next.message);
  assert.notEqual(next.cartId,job.cartId);assert.notEqual(next.addressId,job.addressId);assert.notEqual(next.orderId,job.orderId);
  assert.equal(createdCount(shop,'orders'),2);assert.equal(createdCount(shop,'specific_prices'),2);
});

test('sblocco vietato se ordine presente, verifica non disponibile o compare un altro ordine sul carrello',async t=>{
  const {shop,workflow,draft}=await setup(t);
  const checked=await workflow.preflight(draft);const job=await workflow.create(checked.preflightId,true);
  await workflow.setRemoved(job.id,true);
  const before=writes(shop).length;
  await assert.rejects(workflow.resetRemoved(job.id,true),/non consentito/);
  shop.records.orders=shop.records.orders.filter(order=>order.id!==job.orderId);
  shop.failures.set('GET:orders',['before','before']);
  assert.equal((await workflow.getJob(job.id)).orderPresence.status,'unknown');
  await assert.rejects(workflow.resetRemoved(job.id,true),/non consentito/);
  assert.equal((await workflow.getJob(job.id)).orderPresence.canReset,true);
  shop.records.orders.push({id:'999',id_cart:job.cartId,id_customer:'314615'});
  await assert.rejects(workflow.resetRemoved(job.id,true),/non consentito/);
  assert.equal((await workflow.getJob(job.id)).orderPresence.status,'conflict');
  assert.equal(writes(shop).length,before);assert.equal((await workflow.jobs({includeRemoved:true})).length,1);
});

test('ordine assente ma voce non archiviata: nessuno sblocco implicito del riferimento',async t=>{
  const {shop,workflow,draft}=await setup(t);
  const checked=await workflow.preflight(draft);const job=await workflow.create(checked.preflightId,true);
  shop.records.orders=shop.records.orders.filter(order=>order.id!==job.orderId);
  const described=await workflow.getJob(job.id);assert.equal(described.orderPresence.status,'missing');assert.equal(described.orderPresence.canReset,false);
  await assert.rejects(workflow.resetRemoved(job.id,true),/non consentito/);
  assert.equal((await workflow.preflight(draft)).canCreate,false);
});

test('eliminazione definitiva: voce assente anche tra archiviate, ordine remoto intatto e duplicati bloccati',async t=>{
  const {shop,workflow,draft,dataRoot}=await setup(t);
  const prepared=await workflow.preflight(draft);const job=await workflow.create(prepared.preflightId,true);
  await workflow.setRemoved(job.id,true);
  await assert.rejects(workflow.deleteJob(job.id,false));
  const before=writes(shop).length;const deleted=await workflow.deleteJob(job.id,true);
  assert.equal(deleted.deleted,true);assert.equal((await workflow.jobs({includeRemoved:true})).length,0);
  await assert.rejects(workflow.getJob(job.id),/non trovata/);
  await assert.rejects(workflow.setRemoved(job.id,false),/non trovata/);
  assert.ok(shop.records.orders.some(order=>order.id===job.orderId));assert.equal(writes(shop).length,before);
  await assert.rejects(fs.access(path.join(dataRoot,'order-import-jobs',`${job.id}.json`)));
  const blocked=await workflow.preflight(draft);assert.equal(blocked.canCreate,false);assert.equal(blocked.existingJob,undefined);assert.match(blocked.errors.join(' '),/ancora presente/);
  await assert.rejects(workflow.create(prepared.preflightId,true),/sbloccato/);
});

test('dopo eliminazione, assenza ordine verificata consente nuova conferma e nuove risorse',async t=>{
  const {shop,workflow,draft}=await setup(t);
  const prepared=await workflow.preflight(draft);const job=await workflow.create(prepared.preflightId,true);
  await workflow.deleteJob(job.id,true);
  shop.records.orders=shop.records.orders.filter(order=>order.id!==job.orderId);
  const next=await workflow.preflight(draft);assert.equal(next.canCreate,true);
  shop.records.orders.push({id:job.orderId,id_cart:job.cartId,id_customer:'314615'});
  await assert.rejects(workflow.create(next.preflightId,true),/ancora presente/);
  shop.records.orders=shop.records.orders.filter(order=>order.id!==job.orderId);
  const complete=await workflow.create(next.preflightId,true);assert.equal(complete.status,'complete',complete.message);
  assert.notEqual(complete.cartId,job.cartId);assert.notEqual(complete.addressId,job.addressId);assert.equal(createdCount(shop,'orders'),2);
});

test('eliminazione di tentativo incerto conserva blocco temporaneo e fallisce senza prova remota',async t=>{
  const {shop,workflow,draft,dataRoot}=await setup(t);shop.failures.set('POST:orders',['before']);
  const prepared=await workflow.preflight(draft);const job=await workflow.create(prepared.preflightId,true);
  await workflow.deleteJob(job.id,true);
  assert.equal((await workflow.preflight(draft)).canCreate,false);
  const guardFile=path.join(dataRoot,'order-import-jobs',`deleted-${job.id}.json`);
  const guard=JSON.parse(await fs.readFile(guardFile,'utf8'));guard.pendingUntil=new Date(Date.now()-1000).toISOString();await fs.writeFile(guardFile,JSON.stringify(guard));
  const next=await workflow.preflight(draft);assert.equal(next.canCreate,true);
  shop.failures.set('GET:orders',['before']);
  await assert.rejects(workflow.create(next.preflightId,true),/Impossibile verificare/);
  assert.equal(createdCount(shop,'orders'),1);
});
test('aliquota cambiata dopo anteprima blocca prima di creare risorse',async t=>{
  const {shop,workflow,draft}=await setup(t);const prepared=await workflow.preflight(draft);
  shop.records.taxes.find(t=>t.id==='31').rate='24';
  await assert.rejects(workflow.create(prepared.preflightId,true),/Dati o imposte cambiati/);
  assert.equal(writes(shop).length,0);
});
test('risposta ordine persa dopo commit: recupera tramite carrello senza duplicare',async t=>{
  const {shop,workflow,draft}=await setup(t);shop.failures.set('POST:orders',['after']);
  const prepared=await workflow.preflight(draft);const job=await workflow.create(prepared.preflightId,true);
  assert.equal(job.status,'complete',job.message);assert.equal(createdCount(shop,'orders'),1);
});
test('PUT spedizione rifiutato prima del commit: recupero completa sullo stesso ordine',async t=>{
  const {shop,workflow,draft}=await setup(t);shop.failures.set('PUT:order_carriers',['before']);
  const prepared=await workflow.preflight(draft);const pending=await workflow.create(prepared.preflightId,true);
  assert.equal(pending.status,'needs_recovery');assert.ok(pending.orderId);
  const recovered=await workflow.recover(pending.id,true);
  assert.equal(recovered.status,'complete',recovered.message);assert.equal(recovered.orderId,pending.orderId);
  assert.equal(createdCount(shop,'addresses'),1);assert.equal(createdCount(shop,'carts'),1);assert.equal(createdCount(shop,'orders'),1);assert.equal(createdCount(shop,'order_histories'),1);
});
test('POST ordine non confermato non viene ritentato automaticamente',async t=>{
  const {shop,workflow,draft}=await setup(t);shop.failures.set('POST:orders',['before']);
  const prepared=await workflow.preflight(draft);const pending=await workflow.create(prepared.preflightId,true);
  assert.equal(pending.status,'needs_recovery');assert.equal(pending.orderId,'');
  assert.equal(pending.lastFailure.httpStatus,500);assert.match(pending.lastFailure.message,/Simulated failure/);
  const recovery=await workflow.recover(pending.id,true);
  assert.equal(recovery.status,'needs_recovery');assert.equal(createdCount(shop,'orders'),1);
});

test('bonifico: il modulo degli ordini recenti sostituisce quello storico anche nelle bozze salvate',async t=>{
  const {shop,workflow,draft}=await setup(t);
  shop.records.orders.push({id:'99',module:'ps_wirepayment',date_add:'2026-12-01 17:00:00'});
  const checked=await workflow.preflight({...draft,paymentModule:'bankwire'});
  assert.equal(checked.canCreate,true);assert.equal(checked.draft.paymentModule,'ps_wirepayment');
  assert.equal(writes(shop).length,0);
});

async function legacyFailure(t) {
  const context=await setup(t);const {shop,workflow,draft,dataRoot}=context;
  shop.failures.set('POST:orders',['before']);
  const checked=await workflow.preflight(draft);const pending=await workflow.create(checked.preflightId,true);
  const jobFile=path.join(dataRoot,'order-import-jobs',`${pending.id}.json`);
  const job=JSON.parse(await fs.readFile(jobFile,'utf8'));
  job.pending.orderId.at=new Date(Date.now()-180000).toISOString();
  await fs.writeFile(jobFile,JSON.stringify(job));
  shop.records.orders.push({id:'99',module:'ps_wirepayment'});
  return {...context,pending,jobFile};
}

test('recupero esplicito corregge il modulo e riusa carrello, indirizzo e prezzi senza duplicati',async t=>{
  const {shop,workflow,pending,jobFile}=await legacyFailure(t);
  const before=await fs.readFile(jobFile,'utf8');const diagnosis=await workflow.getJob(pending.id);
  assert.equal(diagnosis.orderRetry.canRetry,true);assert.equal(diagnosis.orderRetry.paymentModule,'ps_wirepayment');
  assert.equal(await fs.readFile(jobFile,'utf8'),before);
  await assert.rejects(workflow.retryOrder(pending.id,false,'ps_wirepayment'));
  await assert.rejects(workflow.retryOrder(pending.id,true,'bankwire'));
  assert.equal(createdCount(shop,'orders'),1);
  const complete=await workflow.retryOrder(pending.id,true,'ps_wirepayment');
  assert.equal(complete.status,'complete',complete.message);assert.equal(complete.cartId,pending.cartId);
  assert.equal(shop.records.orders.find(o=>o.id===complete.orderId).module,'ps_wirepayment');
  for(const resource of ['addresses','carts','specific_prices'])assert.equal(createdCount(shop,resource),1);
  const saved=JSON.parse(await fs.readFile(jobFile,'utf8'));assert.equal(saved.retryCorrections.length,1);
  assert.equal(saved.retryCorrections[0].previousModule,'bankwire');
  await workflow.retryOrder(pending.id,true,'ps_wirepayment');assert.equal(createdCount(shop,'orders'),2);
});

test('nuovo tentativo bloccato se compare un ordine o il carrello appartiene ad altri',async t=>{
  const {shop,workflow,pending}=await legacyFailure(t);
  assert.equal((await workflow.getJob(pending.id)).orderRetry.canRetry,true);
  const cart=shop.records.carts.find(c=>c.id===pending.cartId);cart.id_customer='999';
  await assert.rejects(workflow.retryOrder(pending.id,true,'ps_wirepayment'),/non consentito/);
  cart.id_customer='314615';shop.records.orders.push({id:'98',id_cart:pending.cartId,module:'bankwire'});
  await assert.rejects(workflow.retryOrder(pending.id,true,'ps_wirepayment'),/non consentito/);
  assert.equal(createdCount(shop,'orders'),1);
});

test('attesa e modulo invariato impediscono di reinviare un POST incerto',async t=>{
  const {shop,workflow,pending,jobFile}=await legacyFailure(t);
  const job=JSON.parse(await fs.readFile(jobFile,'utf8'));job.pending.orderId.at=new Date().toISOString();
  await fs.writeFile(jobFile,JSON.stringify(job));
  await assert.rejects(workflow.retryOrder(pending.id,true,'ps_wirepayment'),/non consentito/);
  shop.records.orders.pop();job.pending.orderId.at=new Date(Date.now()-180000).toISOString();
  await fs.writeFile(jobFile,JSON.stringify(job));
  assert.equal((await workflow.getJob(pending.id)).orderRetry.canRetry,false);
  assert.equal(createdCount(shop,'orders'),1);
});

test('errore XML PrestaShop conserva codice e messaggio oscurando credenziali',()=>{
  const result=getImportFailure({status:400,body:'<prestashop><errors><error><code>85</code><message>Invalid module; secret-fixture; person@example.com; ?ws_key=secret-fixture</message></error></errors></prestashop>'},{apiKey:'secret-fixture'},'orders');
  assert.deepEqual(result.codes,[85]);assert.equal(result.classification,'validation_rejected');
  assert.match(result.message,/Invalid module/);assert.doesNotMatch(result.message,/secret-fixture|person@example/);
});
test('doppio clic concorrente non crea due ordini',async t=>{
  const {shop,workflow,draft}=await setup(t);const prepared=await workflow.preflight(draft);
  const results=await Promise.allSettled([workflow.create(prepared.preflightId,true),workflow.create(prepared.preflightId,true)]);
  assert.ok(results.some(r=>r.status==='fulfilled'&&r.value.status==='complete'));assert.equal(createdCount(shop,'orders'),1);
});
test('fattura inattesa interrompe la riconciliazione e conserva ID per verifica manuale',async t=>{
  const {shop,workflow,draft}=await setup(t);shop.invoiceOnCreate=true;
  const prepared=await workflow.preflight(draft);const result=await workflow.create(prepared.preflightId,true);
  assert.equal(result.status,'needs_recovery');assert.ok(result.orderId);assert.ok(result.message.includes('fattura'));
  assert.equal(shop.calls.filter(c=>c.method==='PUT').length,0);
});

test('prezzi nativi diversi vengono riallineati e il limite fiscale è esplicito',async t=>{
  const {shop,workflow,draft}=await setup(t);shop.productPriceMultiplier=1.22/1.2;
  const checked=await workflow.preflight(draft);const job=await workflow.create(checked.preflightId,true);
  assert.equal(job.status,'complete',job.message);assert.equal(job.amountCheck.hasDifferences,false);
  assert.equal(job.fiscalVerification,'not_recalculated');assert.equal(job.reconciliation.productPricesChanged,true);
  assert.equal(Number(shop.records.order_details[0].unit_price_tax_incl),217.57);
  assert.equal(job.reconciliation.payment.verified,true);
  const before=writes(shop).length;const refreshed=await workflow.getJob(job.id);
  assert.equal(refreshed.amountCheck.hasDifferences,false);assert.equal(writes(shop).length,before);assert.equal(createdCount(shop,'orders'),1);
});

test('stato iniziale nativo diverso viene registrato, poi viene applicato lo stato richiesto',async t=>{
  const {shop,workflow,draft}=await setup(t);shop.mismatchState=true;
  const prepared=await workflow.preflight(draft);const result=await workflow.create(prepared.preflightId,true);
  assert.equal(result.status,'complete');assert.equal(result.currentStateId,'10');assert.ok(result.warnings.some(w=>w.includes('stato 8')));
});

test('caso francese: prodotti 444,01 e spedizione 82,80 diventano 436,73 e 67,87, pagamento 504,60',async t=>{
  const {shop,workflow,client}=await setup(t);shop.productPriceMultiplier=1.22/1.2;shop.nativeShipping=82.8;shop.paymentFromNativeTotal=true;
  const french=await resolveImportDraft(parseOrderCsv(await fs.readFile(new URL('../scripts/fixtures/order-sample-fr.csv',import.meta.url),'utf8')),client);
  const prepared=await workflow.preflight(french);const job=await workflow.create(prepared.preflightId,true);
  assert.equal(job.status,'complete',job.message);
  const order=shop.records.orders.find(row=>row.id===job.orderId);
  assert.equal(Number(order.total_products_wt),436.73);assert.equal(Number(order.total_shipping_tax_incl),67.87);assert.equal(Number(order.total_paid),504.6);assert.equal(Number(order.total_paid_real),504.6);
  assert.equal(Number(shop.records.order_payments[0].amount),504.6);
  assert.equal(job.fiscalVerification,'not_recalculated');
  assert.equal(shop.calls.filter(call=>call.resource==='order_payments'&&call.method==='PUT').length,1);
  assert.equal(shop.calls.filter(call=>call.resource==='order_details'&&call.method==='PUT').length,1);
  const nativeOrder=shop.calls.find(call=>call.method==='POST'&&call.resource==='orders');assert.ok(nativeOrder);
  assert.ok(!shop.calls.some(call=>call.resource==='order_payments'&&call.method==='POST'));
});

test('PUT pagamento mancante blocca prima degli importi; dopo abilitazione recupera lo stesso ordine',async t=>{
  const {shop,workflow,draft}=await setup(t);shop.productPriceMultiplier=1.22/1.2;shop.paymentFromNativeTotal=true;shop.disabled.add('order_payments:put');
  const prepared=await workflow.preflight(draft);assert.equal(prepared.canCreate,true);
  const job=await workflow.create(prepared.preflightId,true);assert.equal(job.status,'needs_recovery');assert.match(job.message,/order_payments: PUT/);
  assert.equal(shop.calls.filter(call=>call.method==='PUT').length,0);
  shop.disabled.delete('order_payments:put');const recovered=await workflow.recover(job.id,true);
  assert.equal(recovered.status,'complete',recovered.message);assert.equal(createdCount(shop,'orders'),1);
});

test('pagamento già corretto non richiede PUT pagamento',async t=>{
  const {shop,workflow,draft}=await setup(t);shop.disabled.add('order_payments:put');
  const prepared=await workflow.preflight(draft);const result=await workflow.create(prepared.preflightId,true);
  assert.equal(result.status,'complete',result.message);assert.equal(result.fiscalVerification,'associations_verified');
  assert.equal(shop.calls.filter(call=>call.resource==='order_payments'&&call.method==='PUT').length,0);
});

test('PUT completo conserva riferimento, stato, chiave e date; campi XML vuoti non diventano oggetti',async t=>{
  const {shop,workflow,draft}=await setup(t);
  const prepared=await workflow.preflight(draft);const job=await workflow.create(prepared.preflightId,true);assert.equal(job.status,'complete',job.message);
  const order=shop.records.orders.find(row=>row.id===job.orderId);
  assert.equal(order.reference,job.reference);assert.equal(order.current_state,'10');assert.equal(order.secure_key,'fixture-secure-key');assert.equal(order.date_add,'2026-12-01 10:00:00');
  assert.equal(order.shipping_number,'');assert.equal(shop.records.order_carriers[0].tracking_number,'');
  const updates=shop.calls.filter(call=>call.method==='PUT'&&call.resource==='orders');
  assert.ok(updates.length);for(const call of updates){assert.equal(call.body.current_state,'0');assert.equal(call.body.reference,job.reference);assert.equal(call.body.shipping_number,'');}
  assert.equal(shop.emails,1);assert.equal(shop.records.order_histories.length,1);
});

test('tracking legittimo viene preservato negli aggiornamenti monetari',async t=>{
  const {shop,workflow,draft}=await setup(t);shop.trackingNumber='TRACK123456789';
  const prepared=await workflow.preflight(draft);const job=await workflow.create(prepared.preflightId,true);assert.equal(job.status,'complete',job.message);
  assert.equal(shop.records.orders.find(row=>row.id===job.orderId).shipping_number,'TRACK123456789');assert.equal(shop.records.order_carriers[0].tracking_number,'TRACK123456789');
});

for(const referenceSource of ['record','state_history'])test(`recupero dati persi dal vecchio PUT: riferimento da ${referenceSource}, stato e nota sullo stesso ordine`,async t=>{
  const {shop,workflow,draft,dataRoot}=await setup(t);
  const prepared=await workflow.preflight(draft);const job=await workflow.create(prepared.preflightId,true);
  const jobFile=path.join(dataRoot,'order-import-jobs',`${job.id}.json`);const saved=JSON.parse(await fs.readFile(jobFile,'utf8'));
  saved.status='needs_recovery';saved.stage='order_totals';delete saved.ids.threadId;delete saved.ids.messageId;
  if(referenceSource==='state_history')saved.reference='';
  await fs.writeFile(jobFile,JSON.stringify(saved));shop.records.customer_threads=[];shop.records.customer_messages=[];
  const order=shop.records.orders.find(row=>row.id===job.orderId);order.reference='';order.current_state='0';order.shipping_number='[object Object]';shop.records.order_carriers[0].tracking_number='[object Object]';
  const emails=shop.emails;const result=await workflow.recover(job.id,true);
  assert.equal(result.status,'complete',result.message);assert.equal(result.orderId,job.orderId);assert.equal(order.reference,job.reference);assert.equal(order.current_state,'10');assert.equal(order.shipping_number,'');assert.equal(shop.records.order_carriers[0].tracking_number,'');
  assert.equal(shop.records.customer_messages.length,1);assert.equal(shop.emails,emails);assert.equal(createdCount(shop,'orders'),1);
  assert.equal(JSON.parse(await fs.readFile(jobFile,'utf8')).metadataRepair.status,'verified');
});

test('riferimento vuoto con importi diversi dal punto salvato non viene riparato automaticamente',async t=>{
  const {shop,workflow,draft,dataRoot}=await setup(t);const prepared=await workflow.preflight(draft);const job=await workflow.create(prepared.preflightId,true);
  const jobFile=path.join(dataRoot,'order-import-jobs',`${job.id}.json`);const saved=JSON.parse(await fs.readFile(jobFile,'utf8'));saved.status='needs_recovery';await fs.writeFile(jobFile,JSON.stringify(saved));
  const order=shop.records.orders.find(row=>row.id===job.orderId);order.reference='';order.total_paid='999';
  const before=writes(shop).length;const result=await workflow.recover(job.id,true);assert.equal(result.status,'needs_recovery');assert.match(result.message,/diversi dal punto salvato/);assert.equal(writes(shop).length,before);
});

for(const resource of ['order_details','order_carriers','order_payments','orders'])for(const failure of ['before','after'])test(`PUT ${resource} ${failure}: verifica e recupero non duplicano ordine o pagamento`,async t=>{
  const {shop,workflow,draft}=await setup(t);shop.productPriceMultiplier=1.22/1.2;shop.paymentFromNativeTotal=true;shop.failures.set(`PUT:${resource}`,[failure]);
  const prepared=await workflow.preflight(draft);const job=await workflow.create(prepared.preflightId,true);
  if(failure==='before')assert.equal(job.status,'needs_recovery');else assert.equal(job.status,'complete',job.message);
  const result=await workflow.recover(job.id,true);assert.equal(result.status,'complete',result.message);
  assert.equal(createdCount(shop,'orders'),1);assert.equal(shop.records.order_payments.length,1);assert.equal(Number(shop.records.order_payments[0].amount),235.77);assert.equal(result.fiscalVerification,'not_recalculated');
});

for(const condition of ['invoice','credit','refund','multiple_payments','shared_reference','wrong_currency','tax_ids'])test(`controllo ${condition}: nessun importo modificato sul recupero`,async t=>{
  const {shop,workflow,draft}=await setup(t);shop.failures.set('PUT:order_carriers',['before']);
  const prepared=await workflow.preflight(draft);const job=await workflow.create(prepared.preflightId,true);assert.equal(job.status,'needs_recovery');
  const order=shop.records.orders.find(row=>row.id===job.orderId);
  if(condition==='invoice')shop.records.order_invoices.push({id:'901',id_order:job.orderId});
  if(condition==='credit')shop.records.order_slip.push({id:'901',id_order:job.orderId});
  if(condition==='refund')shop.records.order_details[0].product_quantity_refunded='1';
  if(condition==='multiple_payments')shop.records.order_payments.push({...shop.records.order_payments[0],id:'901'});
  if(condition==='shared_reference')shop.records.orders.push({...order,id:'901',id_cart:'902'});
  if(condition==='wrong_currency')shop.records.order_payments[0].id_currency='2';
  if(condition==='tax_ids')shop.records.order_details[0].associations.taxes.tax.id='999';
  const before=writes(shop).length;const result=await workflow.recover(job.id,true);
  assert.equal(result.status,'needs_recovery');assert.equal(writes(shop).length,before);assert.equal(createdCount(shop,'orders'),1);
});

test('modifica concorrente dopo un PUT rifiutato richiede verifica manuale',async t=>{
  const {shop,workflow,draft}=await setup(t);shop.productPriceMultiplier=1.22/1.2;shop.failures.set('PUT:order_details',['before']);
  const prepared=await workflow.preflight(draft);const job=await workflow.create(prepared.preflightId,true);
  shop.records.order_details[0].unit_price_tax_excl='100';const before=writes(shop).length;
  const result=await workflow.recover(job.id,true);assert.equal(result.status,'needs_recovery');assert.match(result.message,/modificati dopo/);assert.equal(writes(shop).length,before);
});

test('PUT applicato ma verifica persa: il recupero conferma il punto salvato senza riscrivere la riga',async t=>{
  const {shop,workflow,draft,dataRoot}=await setup(t);shop.productPriceMultiplier=1.22/1.2;shop.failures.set('PUT:order_details',['after-unreadable']);
  const prepared=await workflow.preflight(draft);const job=await workflow.create(prepared.preflightId,true);assert.equal(job.status,'needs_recovery');
  const recovered=await workflow.recover(job.id,true);assert.equal(recovered.status,'complete',recovered.message);
  assert.equal(shop.calls.filter(call=>call.method==='PUT'&&call.resource==='order_details').length,1);assert.equal(createdCount(shop,'orders'),1);
  const saved=JSON.parse(await fs.readFile(path.join(dataRoot,'order-import-jobs',`${job.id}.json`),'utf8'));
  assert.ok(Object.values(saved.reconciliation.operations).every(operation=>operation.status==='verified'));
});
test('due verifiche dello stesso riferimento con dati diversi non vengono confuse',async t=>{
  const {shop,workflow,draft}=await setup(t);
  const first=await workflow.preflight(draft);
  const second=await workflow.preflight({...draft,notes:'Seconda versione'});
  assert.equal(first.canCreate,true);assert.equal(second.canCreate,true);
  await workflow.create(first.preflightId,true);
  await assert.rejects(workflow.create(second.preflightId,true),/dati diversi/);
  assert.equal(createdCount(shop,'orders'),1);
});
test('nota privata con risposta persa viene recuperata senza duplicare il messaggio',async t=>{
  const {shop,workflow,draft}=await setup(t);shop.failures.set('POST:customer_messages',['after']);
  const prepared=await workflow.preflight(draft);const job=await workflow.create(prepared.preflightId,true);
  assert.equal(job.status,'complete',job.message);assert.equal(createdCount(shop,'customer_messages'),1);
});
