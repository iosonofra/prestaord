import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { createInvoiceAddressFixture } from '../scripts/fixtures/order-import-shop.mjs';
import { parseOrderCsv, validateOrderDraft, inspectImportPermissions, registerOrderImportRoutes, resolveImportDraft, getOrderImportDefaults } from '../src/orderImport.js';
import { applyImportedTax, importTotals, taxContextKey } from '../shared/order-import-pricing.js';
import { normalizeImportDraft, buildImportNotes } from '../shared/order-import-model.js';

const sample = await fs.readFile(new URL('../scripts/fixtures/order-sample-se.csv',import.meta.url),'utf8');
function withTaxes(draft,rate=25) {
  const contextKey=taxContextKey(draft);
  return applyImportedTax({...draft,shippingTaxInfo:{status:'resolved',contextKey,carrierId:draft.carrierId,rate},items:draft.items.map(item=>({...item,taxInfo:{status:'resolved',contextKey,productId:item.productId,rate}}))});
}
function completeDraft() {
  const draft=parseOrderCsv(sample,'sample.csv');
  Object.assign(draft,{currencyId:'1',carrierMode:'manual',carrierId:'2',languageId:'1',orderStateId:'3',payment:'Bonifico'});
  Object.assign(draft.delivery,{countryId:'18'});
  Object.assign(draft.items[0],{productId:'613823'});
  return withTaxes(draft);
}
test('importa il CSV di esempio senza perdere riferimento, prezzi o riepiloghi',()=>{
  const draft=parseOrderCsv(`\uFEFF${sample}`,'sample.csv');
  assert.equal(draft.externalReference,'1384086466143330947');
  assert.equal(draft.items.length,1);
  assert.equal(draft.items[0].identifier,'613823');
  assert.equal(draft.items[0].productId,'613823');
  assert.equal(draft.sourceTotal,'235.77');
  assert.equal(draft.sourceRounded,'236.00');
  assert.deepEqual(draft.sourceAmounts,{productsIncl:217.57,shippingIncl:18.2});
  assert.equal(draft.sourceCsv.rows[0][draft.sourceCsv.headers.indexOf('order_reference')],'1384086466143330947[0]');
  assert.equal(draft.sourceCsv.rows[0][draft.sourceCsv.headers.indexOf('phone_number')],'+46700000000');
  assert.equal(draft.sourceCsv.summaries.Rounded,'236.00');
  assert.equal(draft.customerId,'314615');
  assert.equal(draft.invoiceSameAsDelivery,false);assert.equal(draft.invoiceAddressId,'355199');
  assert.equal(draft.delivery.fullName,'ANTON STEFAN EXEMPEL');
  assert.equal(draft.delivery.firstName,'ANTON');
  assert.equal(draft.delivery.lastName,'STEFAN EXEMPEL');
  assert.equal(draft.taxRate,null);
  assert.equal(draft.items[0].priceExcl,'');
  assert.equal(draft.shippingExcl,'');
  assert.equal(importTotals(draft).total,235.77);
  assert.equal(importTotals(draft).taxComplete,false);
  const validation=validateOrderDraft(completeDraft());
  assert.deepEqual(validation.errors,[]);
  assert.equal(validation.totals.total,235.77);
  assert.equal(validation.totals.totalExcl,188.62);
  assert.equal(validation.totals.totalTax,47.15);
  assert.ok(validation.warnings.some((w)=>w.includes('236.00')));
});

test('modificare quantità e importi mantiene separati i prezzi ordine dagli originali CSV',()=>{
  const draft=parseOrderCsv(sample);
  const changed=normalizeImportDraft({...draft,shippingIncl:'20,00',items:draft.items.map(item=>({...item,quantity:'2',priceIncl:'100,00'}))});
  assert.equal(importTotals(changed).productsIncl,200);assert.equal(importTotals(changed).shippingIncl,20);assert.equal(importTotals(changed).total,220);
  assert.deepEqual(changed.sourceAmounts,{productsIncl:217.57,shippingIncl:18.2});assert.equal(changed.sourceTotal,'235.77');
  assert.deepEqual(changed.sourceCsv,draft.sourceCsv);
  assert.equal(changed.sourceCsv.rows[0][changed.sourceCsv.headers.indexOf('quantity')],'1');
});
test('CSV quotato, multilinea e righe multiple dello stesso ordine',()=>{
  const rows=sample.trim().split(/\r?\n/);
  const cells=rows[1].split(';');
  cells[8]='"Consegna; citofono ""A""\nseconda riga"';
  const second=rows[1].split(';');second[0]=second[0].replace('[0]','[1]');second[1]='123';
  const draft=parseOrderCsv([rows[0],cells.join(';'),second.join(';'),...rows.slice(2)].join('\r\n'));
  assert.equal(draft.items.length,2);
  assert.equal(draft.sourceCsv.rows.length,2);
  assert.equal(draft.sourceCsv.rows[0][draft.sourceCsv.headers.indexOf('comments')],'Consegna; citofono "A"\nseconda riga');
  assert.equal(draft.notes,'Consegna; citofono "A"\nseconda riga');
});
test('rifiuta CSV incompleti, misti, importi errati e virgolette rotte',()=>{
  for(const content of ['',sample.replace('quantity;','missing;'),sample.replace(';217.57;217.57;',';217.57;NaN;'),sample+'\n"non chiuso']) assert.throws(()=>parseOrderCsv(content));
  const rows=sample.trim().split(/\r?\n/);
  assert.throws(()=>parseOrderCsv([rows[0],rows[1],rows[1].replace('1384086466143330947','222')].join('\n')),/un ordine/);
  assert.throws(()=>parseOrderCsv([rows[0],rows[1],rows[1].replace(';18.20;18.20',';18.20;19.20')].join('\n')),/differenti/);
});
test('validazione robusta e prezzi senza arrotondamento implicito',()=>{
  assert.ok(validateOrderDraft(null).errors.length);
  const draft=completeDraft();draft.items=[null];
  assert.ok(validateOrderDraft(draft).errors.some((e)=>e.includes('dati non validi')));
  draft.items=completeDraft().items;draft.delivery.stateId='../1';
  assert.ok(validateOrderDraft(draft).errors.some((e)=>e.includes('regione non valida')));
  draft.delivery.stateId='';draft.items[0].priceIncl='invalid';
  assert.ok(validateOrderDraft(draft).errors.some((e)=>e.includes('prezzi')));
});

test('importi inclusi prioritari e scorporo con aliquota verificata, senza riutilizzare il vecchio 22%',()=>{
  const draft=parseOrderCsv(sample.replace(';217.57;217.57;18.20;18.20',';999.00;217.57;999.00;18.20'));
  assert.equal(draft.items[0].sourcePriceExcl,'999.00');
  assert.equal(draft.items[0].priceIncl,'217.57');
  assert.equal(importTotals(draft).total,235.77);
  const edited=withTaxes({...draft,carrierMode:'manual',carrierId:'2',shippingExcl:'999',shippingIncl:'12.20',items:[{...draft.items[0],quantity:'3',priceExcl:'999',priceIncl:'122.00'}]},22);
  assert.equal(edited.taxRate,null);
  assert.equal(edited.items[0].taxRate,22);
  assert.equal(edited.items[0].priceExcl,'100.000000');
  assert.equal(edited.shippingExcl,'10.000000');
  assert.deepEqual(importTotals(edited),{productsIncl:366,productsExcl:300,shippingIncl:12.2,shippingExcl:10,total:378.2,totalExcl:310,totalTax:68.2,taxComplete:true});
  const small=withTaxes({...draft,shippingIncl:'0',items:[{...draft.items[0],priceIncl:'0.05',quantity:'3'}]},20);
  assert.equal(small.items[0].priceExcl,'0.041667');
  assert.equal(importTotals(small).total,0.15);
  assert.equal(importTotals({...small,shippingIncl:'-1'}),null);
});

test('nome completo, riferimenti interni e migrazione delle vecchie bozze',()=>{
  const draft=completeDraft();
  const old=normalizeImportDraft({...draft,customerId:'7',customerName:'Vecchio cliente',invoiceAddressId:'8',deliveryAddressId:'9',deliveryMode:'existing',delivery:{beneficiaryName:'ERIC LAMARGUE',address1:'Via esempio'}});
  assert.equal(old.customerId,'314615');assert.equal(old.customerName,'');
  assert.equal(old.invoiceAddressId,'355199');assert.equal(old.deliveryAddressId,'');assert.equal(old.invoiceSameAsDelivery,false);
  assert.equal(old.delivery.fullName,'ERIC LAMARGUE');assert.equal(old.delivery.firstName,'ERIC');assert.equal(old.delivery.lastName,'LAMARGUE');
  const typing=normalizeImportDraft({...old,delivery:{...old.delivery,fullName:'ERIC '}});
  assert.equal(typing.delivery.fullName,'ERIC ');
  assert.equal(normalizeImportDraft({...old,delivery:{...old.delivery,fullName:'ERIC VAN DER MEER'}}).delivery.lastName,'VAN DER MEER');
  assert.equal(buildImportNotes({...draft,notes:'Consegna al piano'}),'Riferimento interno CSV: 1384086466143330947\nConsegna al piano');
  assert.ok(validateOrderDraft({...draft,customerId:'7'}).errors.some(e=>e.includes('314615')));
  assert.ok(validateOrderDraft({...draft,invoiceAddressId:'8'}).errors.some(e=>e.includes('indirizzo fisso')));
  assert.ok(validateOrderDraft({...draft,items:[{...draft.items[0],productId:'5'}]}).errors.some(e=>e.includes('item_identifier')));
});

test('risoluzione automatica del CSV francese, letture deduplicate e errori recuperabili',async()=>{
  const french=await fs.readFile(new URL('../scripts/fixtures/order-sample-fr.csv',import.meta.url),'utf8');
  const calls=[];
  const client={
    async get(resource,id,options){calls.push(`${resource}/${id}${options?.params?.['price[console_catalog_incl][use_tax]']?'?price':''}`);return resource==='addresses'?createInvoiceAddressFixture():resource==='countries'?{id,iso_code:'FR',active:1}:resource==='customers'?{id,active:1,firstname:'Cliente',lastname:'Importazione'}:{id,active:1,id_tax_rules_group:0,name:{language:{'#text':'Prodotto reale'}},reference:'SKU',associations:{}};},
    async request(resource){calls.push(resource);const data={countries:{country:{id:8,iso_code:'FR',active:1}},currencies:{currency:{id:1,iso_code:'EUR',active:1}},languages:{language:{id:1,iso_code:'it',active:1}},configurations:{configuration:[{name:'PS_OS_BANKWIRE',value:'10'},{name:'PS_CARRIER_DEFAULT',value:'-1'},{name:'PS_OS_WS_PAYMENT',value:'12'}]},order_states:{order_state:{id:10,name:{language:'In attesa di pagamento con bonifico bancario'}}}};return {prestashop:{[resource]:data[resource]||{}}};},
  };
  const result=await resolveImportDraft(parseOrderCsv(french),client);
  assert.equal(result.customerId,'314615');assert.equal(result.customerName,'Cliente Importazione');
  assert.equal(result.currencyId,'1');assert.equal(result.orderStateId,'10');assert.equal(result.payment,'Bonifico bancario');
  assert.equal(result.languageId,'1');
  assert.equal(result.carrierMode,'automatic');assert.equal(result.carrierId,'');assert.equal(result.shopDefaults.carrierPolicy,'cheapest');
  assert.equal(result.delivery.fullName,'CLIENTE ESEMPIO');assert.equal(result.delivery.countryId,'8');
  assert.equal(result.items[0].productId,'612930');assert.equal(result.items[0].name,'Prodotto reale');
  assert.deepEqual(result.lookupIssues,[]);assert.ok(result.internalNotes.includes('1064709047512251875'));
  const duplicate=await resolveImportDraft({...result,items:[...result.items,...result.items]},client);
  assert.equal(duplicate.items.length,2);assert.equal(calls.filter(c=>c==='products/612930').length,2);
  client.get=async()=>{throw new Error('offline');};
  const offline=await resolveImportDraft(result,client);
  assert.equal(offline.items[0].productId,'612930');assert.equal(offline.items[0].name,'');
  assert.ok(offline.lookupIssues.length>=2);
});

test('default da ID reali, fallback tradotto e conservazione delle scelte esplicite',async()=>{
  const request=async(resource)=>({prestashop:{[resource]:{
    currencies:{currency:{id:9,iso_code:'EUR',active:1}},
    languages:{language:[{id:2,iso_code:'en',active:1},{id:17,iso_code:'it',active:1}]},
    configurations:{configuration:[{name:'PS_OS_BANKWIRE',value:'25'},{name:'PS_CARRIER_DEFAULT',value:'-2'}]},
    order_states:{order_state:[{id:25,name:{language:'Attesa bonifico personalizzata'}},{id:10,name:{language:'In attesa di pagamento con bonifico bancario'}}]},
  }[resource]}});
  const defaults=await getOrderImportDefaults({request});
  assert.equal(defaults.currencyId,'9');assert.equal(defaults.orderStateId,'25');assert.equal(defaults.carrierPolicy,'fastest');
  assert.equal(defaults.languageId,'17');
  const fallback=await getOrderImportDefaults({request:async(resource)=>{if(resource==='configurations')throw new Error('Forbidden');return request(resource);}});
  assert.equal(fallback.orderStateId,'10');assert.equal(fallback.carrierPolicy,'unknown');
  const client={request,get:async(resource,id)=>resource==='addresses'?createInvoiceAddressFixture():resource==='countries'?{id,iso_code:'FR',active:1}:({id,active:1,id_tax_rules_group:0,firstname:'Cliente',lastname:'Import',name:{language:'Prodotto'}})};
  const selected=await resolveImportDraft(completeDraft(),client);
  assert.equal(selected.currencyId,'1');assert.equal(selected.orderStateId,'3');assert.equal(selected.carrierId,'2');assert.equal(selected.carrierMode,'manual');assert.equal(selected.payment,'Bonifico');
  assert.equal(selected.languageId,'1');
  const missingLanguage=await getOrderImportDefaults({request:async(resource)=>{if(resource==='languages')throw new Error('Forbidden');return request(resource);}});
  assert.equal(missingLanguage.languageId,'');assert.ok(missingLanguage.issues.some(i=>i.includes('Italiano non disponibile')));
  const auto={...completeDraft(),carrierMode:'automatic',carrierId:''};
  assert.deepEqual(validateOrderDraft(auto).errors,[]);
  assert.ok(validateOrderDraft(auto).warnings.some(w=>w.includes('Corriere automatico da determinare')));
  assert.ok(validateOrderDraft({...auto,carrierMode:'manual'}).errors.some(e=>e.includes('Seleziona un corriere')));
});

test('API protette, permessi, ricerca cliente, salvataggio e verifica senza scritture PrestaShop',async(t)=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'order-import-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const calls=[];
  const client={
    async request(resource,options={}) {
      calls.push({resource,options});
      if(!resource) return {prestashop:{api:Object.fromEntries(['customers','addresses','countries','states','products','combinations','currencies','languages','carriers','order_states','order_histories','carts','orders','order_details','order_carriers','order_payments','order_invoices','order_slip','specific_prices','tax_rules','tax_rule_groups','taxes','contacts','customer_threads','customer_messages'].map((name)=>[name,{'@_get':'true','@_post':'false','@_xlink:href':'secret-link'}]))}};
      if(resource==='customers')return {prestashop:{customers:{customer:{id:7,firstname:'Test',lastname:'Cliente',email:'test@example.com'}}}};
      if(resource==='addresses')return {prestashop:{addresses:{address:{id:8,id_customer:7,alias:'Casa'}}}};
      const singular={currencies:'currency',countries:'country',order_states:'order_state'}[resource.split('/')[0]]||resource.split('/')[0].replace(/s$/,'');
      if(resource.includes('/')) return {prestashop:{[singular]:{id:resource.split('/')[1],active:1,id_tax_rules_group:0,contains_states:0}}};
      return {prestashop:{[resource]:{[singular]:{id:1,name:{language:{'#text':'Opzione'}},active:1}}}};
    },
    async get(resource,id){calls.push({resource:`${resource}/${id}`});return resource==='customers'?{id,active:1,deleted:0}:resource==='addresses'?{id,id_customer:7,deleted:0}:{id,active:1,id_tax_rules_group:0,associations:{}};},
  };
  const permissions=await inspectImportPermissions(client);
  assert.deepEqual(permissions.missing,['addresses: POST','order_histories: POST','carts: POST','orders: POST','orders: PUT','order_details: PUT','order_carriers: PUT','specific_prices: POST','customer_threads: POST','customer_messages: POST']);
  assert.ok(!JSON.stringify(permissions).includes('secret-link'));
  const app=express();app.use(express.json({limit:'6mb'}));
  registerOrderImportRoutes(app,{dataRoot:directory,getClient:async()=>client,isAuthorized:(req)=>req.headers['x-app-session']==='test',asyncRoute:(handler)=>(req,res,next)=>Promise.resolve(handler(req,res,next)).catch(next)});
  app.use((e,req,res,next)=>res.status(e.statusCode||500).json({error:e.message}));
  const server=await new Promise((resolve)=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(()=>new Promise((resolve)=>{server.closeAllConnections();server.close(resolve);}));
  const base=`http://127.0.0.1:${server.address().port}/api/order-import`;
  const request=async(url,body,auth=true)=>{
    const r=await fetch(base+url,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(auth?{'X-App-Session':'test'}:{})},...(body?{body:JSON.stringify(body)}:{})});
    return {status:r.status,...await r.json()};
  };
  for(const endpoint of ['/permissions','/drafts','/options','/jobs','/jobs/invalid','/customers?q=Test','/customers/7/addresses'])assert.equal((await request(endpoint,null,false)).status,401);
  for(const endpoint of ['/parse','/resolve','/drafts','/validate','/preflight','/create','/jobs/invalid/recover'])assert.equal((await request(endpoint,{},false)).status,401);
  assert.equal((await fetch(base+'/jobs/invalid',{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({confirmed:true})})).status,401);
  assert.equal((await request('/jobs/invalid/restore',{},false)).status,401);
  assert.equal((await request('/jobs/invalid/reset',{confirmed:true},false)).status,401);
  assert.equal((await request('/jobs/invalid/delete',{confirmed:true},false)).status,401);
  assert.equal((await fetch(base+'/jobs/invalid',{method:'DELETE',headers:{'Content-Type':'application/json','X-App-Session':'test'},body:JSON.stringify({confirmed:false})})).status,400);
  assert.equal((await request('/parse',{content:'broken'})).status,400);
  assert.equal((await request('/resolve',{draft:{}})).status,400);
  const parsed=await request('/parse',{content:sample});assert.equal(parsed.draft.customerId,'314615');assert.equal(parsed.draft.items[0].productId,'613823');
  assert.equal((await request('/customers?q=%5Bbad%5D')).status,400);
  const search=await request('/customers?q=Test');assert.equal(search.customers[0].id,'7');assert.equal(search.customers.length,1);
  const addresses=await request('/customers/7/addresses');assert.equal(addresses.addresses[0].customerId,'7');
  const options=await request('/options');assert.equal(options.currencies[0].name,'Opzione');assert.equal(options.countries[0].id,'1');
  const saved=await request('/drafts',{draft:completeDraft()});assert.equal(saved.status,200);assert.ok(saved.draft.id);
  const list=await request('/drafts');assert.equal(list.drafts.length,1);
  const reopened=await request(`/drafts/${saved.draft.id}`);assert.equal(reopened.draft.externalReference,'1384086466143330947');
  assert.equal((await request('/drafts',{draft:{...completeDraft(),id:'../evil'}})).status,400);
  const verified=await request('/validate',{draft:completeDraft()});assert.deepEqual(verified.errors,[]);assert.equal(verified.canCreate,false);
  client.get=async(resource,id)=>resource==='customers'?{id,active:0}:{id,active:1,associations:{combinations:{combination:{id:42}}}};
  const invalid=await request('/validate',{draft:completeDraft()});assert.ok(invalid.errors.some((e)=>e.includes('314615')));assert.ok(invalid.errors.some((e)=>e.includes('combinazione')));
  assert.ok(calls.every((call)=>!call.options?.method||call.options.method==='GET'));
});
