import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { applyImportedTax, importTotals } from '../shared/order-import-pricing.js';
import { normalizeImportDraft, IMPORT_CUSTOMER_ID, IMPORT_INVOICE_ADDRESS, CSV_COUNTRY_ISO2, buildImportNotes } from '../shared/order-import-model.js';
import { verifyImportInvoiceAddress } from './orderImportBilling.js';
import { hasAppliedCsvRounding } from '../shared/order-import-rounding.js';
import { readImportStock } from './orderImportStock.js';
import { readImportCatalogPrice } from './orderImportCatalogPrice.js';
import { catalogPriceContext } from '../shared/order-import-catalog-price.js';
import { importStockPresentation } from '../shared/order-import-stock.js';
import { resolveDestinationTaxes } from './orderImportTax.js';
import { getImportStatePlan } from './orderImportState.js';
import { createOrderImportWorkflow } from './orderImportWorkflow.js';
import { findWirePaymentModule } from './orderImportPayment.js';

const columns = 'order_reference;item_identifier;quantity;submission_date;beneficiary_name;address_line_1;address_line_2;phone_number;comments;zip_code;city;state;country_alpha3;item_unit_price_excluding_taxes;item_unit_price_including_taxes;shipping_price_excluding_taxes;shipping_price_including_taxes'.split(';');
const txt = (value) => String(value?.['#text'] ?? value ?? '');
const arr = (value) => value == null ? [] : Array.isArray(value) ? value : [value];
const label = (value) => txt(arr(value?.language)[0] ?? value);
const bad = (message) => Object.assign(new Error(message), { statusCode: 400 });
const id = (value) => /^[1-9]\d*$/.test(String(value || ''));
const amount = (value) => /^\d+(?:[.,]\d{1,6})?$/.test(String(value ?? '').trim()) ? Number(String(value).replace(',', '.')) : NaN;

// Stateful parser: quoted separators, escaped quotes and embedded newlines are valid CSV.
export function parseOrderCsv(content, fileName = '') {
  if (typeof content !== 'string' || Buffer.byteLength(content) > 5 * 1024 * 1024) throw bad('Carica un CSV di massimo 5 MB.');
  const rows = []; let row = []; let cell = ''; let quoted = false; let closed = false;
  const source = content.replace(/^\uFEFF/, '');
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quoted) {
      if (c === '"' && source[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') { quoted = false; closed = true; }
      else cell += c;
    } else if (c === '"' && !cell && !closed) quoted = true;
    else if (c === ';' || c === '\n' || c === '\r') {
      row.push(cell.trim()); cell = ''; closed = false;
      if (c !== ';') { if (row.some(Boolean)) rows.push(row); row = []; if (c === '\r' && source[i + 1] === '\n') i++; }
    } else { if (closed || c === '"') throw bad('CSV non valido: virgolette fuori posizione.'); cell += c; }
  }
  if (quoted) throw bad('CSV non valido: virgolette non chiuse.');
  row.push(cell.trim()); if (row.some(Boolean)) rows.push(row);
  const header = rows.shift() || [];
  if (columns.some((name) => !header.includes(name)) || new Set(header).size !== header.length) throw bad('Intestazioni CSV mancanti o duplicate. Usa il formato order_reference;item_identifier;quantity;…');
  const summaries = {}; const entries = [];
  for (const cells of rows) {
    if (['Total', 'Rounded'].includes(cells[0])) { summaries[cells[0]] = cells[1]; continue; }
    if (cells.length !== header.length) throw bad(`Numero di colonne errato alla riga ${entries.length + 2}.`);
    entries.push(Object.fromEntries(header.map((name, i) => [name, cells[i]])));
  }
  if (!entries.length || entries.length > 200) throw bad('Il file deve contenere da 1 a 200 articoli.');
  const first = entries[0];
  const reference = first.order_reference.replace(/\[\d+\]$/, '');
  const common = ['submission_date','beneficiary_name','address_line_1','address_line_2','phone_number','zip_code','city','state','country_alpha3','shipping_price_including_taxes'];
  for (const entry of entries) {
    if (entry.order_reference.replace(/\[\d+\]$/, '') !== reference || common.some((key) => entry[key] !== first[key])) throw bad('Il file contiene ordini, indirizzi o spese di spedizione differenti: importa un ordine per volta.');
    if (!/^[1-9]\d*$/.test(entry.quantity) || !id(entry.item_identifier) || ['item_unit_price_including_taxes','shipping_price_including_taxes'].some((key) => !Number.isFinite(amount(entry[key])))) throw bad('ID prodotto, quantità o importi CSV non validi.');
  }
  return normalizeImportDraft({
    sourceCsv: {headers:[...header],rows:entries.map(entry=>header.map(name=>entry[name])),summaries:{...summaries}},
    fileName: path.basename(String(fileName)).slice(0, 200), externalReference: reference,
    submissionDate: first.submission_date, customerId: '', invoiceAddressId: '', deliveryAddressId: '',
    deliveryMode: 'csv', currencyId: '', carrierId: '', languageId: '', orderStateId: '', payment: '',
    delivery: { firstName: '', lastName: '', beneficiaryName: first.beneficiary_name, address1: first.address_line_1, address2: first.address_line_2, phone: first.phone_number, postcode: first.zip_code, city: first.city, state: first.state, countryAlpha3: first.country_alpha3, countryId: '', stateId: '' },
    notes: entries.map((entry) => entry.comments).filter(Boolean).join('\n'),
    sourceShippingExcl: first.shipping_price_excluding_taxes, shippingIncl: first.shipping_price_including_taxes,
    sourceTotal: summaries.Total || '', sourceRounded: summaries.Rounded || '',
    sourceAmounts: {productsIncl:entries.reduce((sum,entry)=>sum+amount(entry.item_unit_price_including_taxes)*Number(entry.quantity),0),shippingIncl:amount(first.shipping_price_including_taxes)},
    items: entries.map((entry) => ({ identifier: entry.item_identifier, productId: entry.item_identifier, productAttributeId: '0', name: '', quantity: entry.quantity, sourcePriceExcl: entry.item_unit_price_excluding_taxes, priceIncl: entry.item_unit_price_including_taxes })),
  });
}

export function validateOrderDraft(draft) {
  const errors = [];
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return { errors: ['Bozza non valida.'] };
  draft = applyImportedTax(draft);
  if (String(draft.customerId) !== IMPORT_CUSTOMER_ID) errors.push(`L’ordine deve essere collegato al cliente ${IMPORT_CUSTOMER_ID}.`);
  if (draft.invoiceSameAsDelivery !== false || String(draft.invoiceAddressId)!==IMPORT_INVOICE_ADDRESS.id) errors.push(`La fatturazione deve usare l’indirizzo fisso ${IMPORT_INVOICE_ADDRESS.id} di SAS TSG LAB.`);
  if (draft.deliveryMode !== 'csv' || draft.deliveryAddressId) errors.push('La consegna deve usare un nuovo indirizzo dal CSV.');
  for (const [key, name] of Object.entries({ currencyId: 'valuta', languageId: 'lingua', orderStateId: 'stato iniziale' })) if (!id(draft[key])) errors.push(`Seleziona ${name}.`);
  if (draft.carrierMode !== 'automatic' && !id(draft.carrierId)) errors.push('Seleziona un corriere oppure Automatico PrestaShop.');
  if (!String(draft.payment || '').trim()) errors.push('Indica il metodo di pagamento.');
  if (String(draft.orderMessage ?? '').length > 2000) errors.push('Il messaggio ordine può contenere al massimo 2000 caratteri.');
  if (/[<>{}]/.test(String(draft.orderMessage ?? ''))) errors.push('Il messaggio ordine non può contenere i caratteri < > { }.');
  if (!['csv', 'existing'].includes(draft.deliveryMode)) errors.push('Seleziona la modalità di consegna.');
  if (draft.deliveryMode === 'existing' && !id(draft.deliveryAddressId)) errors.push('Seleziona un indirizzo di consegna.');
  if (draft.deliveryMode === 'csv') {
    const fullName = String(draft.delivery?.fullName || '').trim();
    if (!fullName || !/\S+\s+\S+/.test(fullName)) errors.push('Completa nome e cognome del destinatario nel campo unico.');
    for (const [key, name] of Object.entries({address1:'indirizzo',postcode:'CAP',city:'città'})) if (!String(draft.delivery?.[key] || '').trim()) errors.push(`Completa ${name}.`);
    if (!id(draft.delivery?.countryId)) errors.push('Seleziona il paese di consegna.');
    if (draft.delivery?.stateId && !id(draft.delivery.stateId)) errors.push('Provincia / regione non valida.');
  }
  if (!Array.isArray(draft.items) || !draft.items.length || draft.items.length > 200) errors.push('Inserisci da 1 a 200 articoli.');
  for (const [i, item] of (Array.isArray(draft.items) ? draft.items.slice(0, 200) : []).entries()) {
    if (!item || typeof item !== 'object') { errors.push(`Articolo ${i + 1}: dati non validi.`); continue; }
    if (!id(item.productId)) errors.push(`Articolo ${i + 1}: seleziona il prodotto PrestaShop.`);
    if (String(item.productId) !== String(item.identifier)) errors.push(`Articolo ${i + 1}: item_identifier deve coincidere con l’ID prodotto PrestaShop.`);
    if (!/^\d+$/.test(String(item.productAttributeId))) errors.push(`Articolo ${i + 1}: combinazione non valida.`);
    if (!/^[1-9]\d*$/.test(String(item.quantity)) || Number(item.quantity) > 100000) errors.push(`Articolo ${i + 1}: quantità non valida.`);
    if (!Number.isFinite(amount(item.priceIncl))) errors.push(`Articolo ${i + 1}: prezzi IVA inclusa non validi.`);
  }
  if (!Number.isFinite(amount(draft.shippingIncl))) errors.push('Spese di spedizione non valide.');
  const totals = importTotals(draft);
  const total = totals?.total ?? NaN;
  if (!Number.isFinite(total)) errors.push('Totale ordine non valido.');
  if(draft.rounding&&!hasAppliedCsvRounding(draft))errors.push('I prezzi sono cambiati dopo l’arrotondamento CSV: applicalo nuovamente o annullalo prima di procedere.');
  const warnings = ['Verranno usati i prezzi IVA inclusa della bozza. L’imponibile è scorporato con le regole fiscali PrestaShop di ciascun prodotto per paese, provincia e CAP. Questa verifica non crea ordini.'];
  if(totals&&!totals.taxComplete)warnings.push(totals.productsExcl!=null&&draft.carrierMode==='automatic'?'L’IVA della spedizione sarà determinata dal corriere assegnato durante la creazione. Il totale lordo della bozza resta invariato.':'Riepilogo imposte incompleto: aggiorna i dati fiscali prima di procedere.');
  if (draft.carrierMode === 'automatic') warnings.push('Corriere automatico da determinare: la scelta richiede il calcolo delle opzioni di consegna sul carrello PrestaShop. Nessun carrello è stato creato e la compatibilità del corriere non è ancora verificata.');
  const statePlan=getImportStatePlan(draft);
  if(statePlan.requiresTransition)warnings.push(`Flusso ordini interni: creazione nello stato ${statePlan.initialStateId}, poi cambio allo stato ${statePlan.targetStateId}. Il pagamento registrato e le eventuali email iniziali restano invariati. In caso di errore si recupera l’ordine esistente.`);
  if (draft.sourceTotal !== '' && Number.isFinite(amount(draft.sourceTotal)) && Math.abs(total - amount(draft.sourceTotal)) > 0.005) warnings.push('Il totale modificato differisce dal totale originale del CSV.');
  if (draft.sourceRounded !== '' && Number.isFinite(amount(draft.sourceRounded)) && Math.abs(total - amount(draft.sourceRounded)) > 0.005) warnings.push(`Il totale arrotondato del CSV (${draft.sourceRounded}) non viene applicato automaticamente.`);
  const stockWarnings=new Set();
  for(const item of draft.items||[])if(item?.stockInfo){const stock=importStockPresentation(draft,item);if(stock.kind!=='available')stockWarnings.add(`Prodotto ${item.productId}: ${stock.label.toLowerCase()}${stock.quantity!=null?` (${stock.quantity} disponibili, ${stock.requested} richiesti)`:''}.`);}
  warnings.push(...stockWarnings);
  return { errors, warnings, statePlan, totals: !Number.isFinite(total) || errors.some((e) => /prezzi|quantità|spedizione|articoli/.test(e)) ? null : totals };
}

export const importRequirements = {
  customers: ['GET'], addresses: ['GET','POST'], countries: ['GET'], states: ['GET'], products: ['GET'], combinations: ['GET'], currencies: ['GET'], languages: ['GET'], carriers: ['GET'], order_states: ['GET'], order_histories:['GET','POST'], carts: ['GET','POST'], orders: ['GET','POST','PUT'], order_details:['GET','PUT'], order_carriers:['GET','PUT'], order_payments:['GET'], order_invoices:['GET'], order_slip:['GET'], specific_prices:['GET','POST'], tax_rules:['GET'], tax_rule_groups:['GET'], taxes:['GET'], contacts:['GET'], customer_threads:['GET','POST'], customer_messages:['GET','POST'],
};

export async function inspectImportPermissions(client) {
  const data = await client.request('', { timeoutMs: 20000 });
  const resources = Object.entries(importRequirements).map(([resource, required]) => {
    const granted = Object.fromEntries(['GET','POST','PUT','DELETE','HEAD'].map((method) => [method, String(data.prestashop?.api?.[resource]?.[`@_${method.toLowerCase()}`]) === 'true']));
    return { resource, required, granted, missing: required.filter((method) => !granted[method]) };
  });
  return { checkedAt: new Date().toISOString(), resources, missing: resources.flatMap((entry) => entry.missing.map((method) => `${entry.resource}: ${method}`)) };
}

async function list(client, resource, singular, params = {}) {
  const result = await client.request(resource, { params: { display: 'full', limit: '0,500', ...params }, timeoutMs: 20000 });
  return arr(result.prestashop?.[resource]?.[singular]);
}
const customerView = (c) => ({ id: txt(c.id), firstName: txt(c.firstname), lastName: txt(c.lastname), email: txt(c.email), name: `${txt(c.firstname)} ${txt(c.lastname)}`.trim() });
const addressView = (a) => ({ id: txt(a.id), customerId: txt(a.id_customer), alias: txt(a.alias), firstName: txt(a.firstname), lastName: txt(a.lastname), address1: txt(a.address1), address2: txt(a.address2), postcode: txt(a.postcode), city: txt(a.city), countryId: txt(a.id_country), stateId: txt(a.id_state), phone: txt(a.phone_mobile) || txt(a.phone) });

export async function getOrderImportDefaults(client) {
  const defaults = { currencyId:'', languageId:'', orderStateId:'', payment:'Bonifico bancario', paymentModule:'', carrierPolicy:'unknown', carrierDefaultId:'', webserviceOrderStateId:'', webserviceOrderStateConfigId:'', taxEnabled:null, issues:[] };
  const results = await Promise.allSettled([
    list(client,'currencies','currency',{display:'[id,iso_code,active]','filter[iso_code]':'[EUR]','filter[active]':'[1]'}),
    list(client,'configurations','configuration',{display:'[id,name,value]','filter[name]':'[PS_OS_BANKWIRE|PS_OS_WS_PAYMENT|PS_CARRIER_DEFAULT|PS_TAX]'}),
    list(client,'order_states','order_state',{display:'[id,name]'}),
    list(client,'languages','language',{display:'[id,iso_code,active]','filter[iso_code]':'[it]','filter[active]':'[1]'}),
    findWirePaymentModule(client),
  ]);
  if(results[0].status==='fulfilled') defaults.currencyId=txt(results[0].value.find(c=>txt(c.iso_code)==='EUR'&&txt(c.active)==='1')?.id);
  if(results[3].status==='fulfilled') defaults.languageId=txt(results[3].value.find(l=>txt(l.iso_code).toLowerCase()==='it'&&txt(l.active)==='1')?.id);
  if(results[4].status==='fulfilled'){defaults.paymentModule=results[4].value.module;defaults.paymentModuleSourceOrderId=results[4].value.sourceOrderId;}
  const configuration=results[1].status==='fulfilled'?Object.fromEntries(results[1].value.map(c=>[txt(c.name),txt(c.value)])):{};
  const states=results[2].status==='fulfilled'?results[2].value:[];
  const configured=states.find(s=>txt(s.id)===configuration.PS_OS_BANKWIRE);
  // Match any translated name, independently of the API user's language.
  const fallback=states.find(s=>arr(s.name?.language || s.name).some(name=>/in attesa di pagamento con bonifico bancario|awaiting bank wire payment|awaiting bank transfer payment/i.test(txt(name))));
  defaults.orderStateId=txt((configured||fallback)?.id);
  defaults.webserviceOrderStateId=configuration.PS_OS_WS_PAYMENT||'';
  defaults.webserviceOrderStateConfigId=results[1].status==='fulfilled'?txt(results[1].value.find(c=>txt(c.name)==='PS_OS_WS_PAYMENT')?.id):'';
  defaults.taxEnabled=configuration.PS_TAX==='1'?true:configuration.PS_TAX==='0'?false:null;
  const carrier=configuration.PS_CARRIER_DEFAULT;
  defaults.carrierPolicy=carrier==='-1'?'cheapest':carrier==='-2'?'fastest':id(carrier)?'fixed':'unknown';
  defaults.carrierDefaultId=id(carrier)?carrier:'';
  if(!defaults.currencyId)defaults.issues.push('Euro non disponibile: seleziona la valuta manualmente.');
  if(!defaults.languageId)defaults.issues.push('Italiano non disponibile: seleziona la lingua manualmente.');
  if(!defaults.orderStateId)defaults.issues.push('Stato bonifico non risolto: seleziona lo stato iniziale manualmente.');
  return defaults;
}

export async function resolveImportDraft(input, client) {
  if (!input || typeof input !== 'object' || !Array.isArray(input.items) || !input.items.length || input.items.length > 200) throw bad('Bozza non valida: inserisci da 1 a 200 articoli.');
  const draft = normalizeImportDraft(input);
  const lookupIssues = [];
  const defaults=await getOrderImportDefaults(client);
  if(!draft.currencyId) { draft.currencyId=defaults.currencyId; if(!draft.currencyId)lookupIssues.push(defaults.issues.find(i=>i.startsWith('Euro'))); }
  if(!draft.languageId) { draft.languageId=defaults.languageId; if(!draft.languageId)lookupIssues.push(defaults.issues.find(i=>i.startsWith('Italiano'))); }
  if(!draft.orderStateId) { draft.orderStateId=defaults.orderStateId; if(!draft.orderStateId)lookupIssues.push(defaults.issues.find(i=>i.startsWith('Stato'))); }
  if(!draft.payment)draft.payment=defaults.payment;
  if(!draft.paymentModule||['bankwire','ps_wirepayment'].includes(draft.paymentModule))draft.paymentModule=defaults.paymentModule||draft.paymentModule||'';
  draft.shopDefaults=defaults;
  draft.invoiceAddress=null;
  try {draft.invoiceAddress=await verifyImportInvoiceAddress(client);}
  catch {lookupIssues.push(`Indirizzo di fatturazione ${IMPORT_INVOICE_ADDRESS.id} non disponibile o diverso dai dati previsti di SAS TSG LAB. Verificalo su PrestaShop.`);}
  draft.customerName = ''; draft.customerEmail = '';
  draft.shopId=String(client.shopId||'');
  try {
    const customer = await client.get('customers', IMPORT_CUSTOMER_ID);
    if (!customer || txt(customer.id) !== IMPORT_CUSTOMER_ID || txt(customer.deleted) === '1' || txt(customer.active) !== '1') throw new Error();
    const view = customerView(customer);
    draft.customerName = view.name; draft.customerEmail = view.email;
    draft.shopId=String(client.shopId||txt(customer.id_shop)||'1');
  } catch { lookupIssues.push(`Cliente ${IMPORT_CUSTOMER_ID} non disponibile: verifica il collegamento PrestaShop.`); }
  const uniqueIds = [...new Set(draft.items.map((row) => row?.productId).filter(id))];
  const products = new Map(); const rawProducts=new Map(); let cursor = 0;
  await Promise.all(Array.from({length:Math.min(4,uniqueIds.length)}, async () => {
    while(cursor < uniqueIds.length) {
      const productId = uniqueIds[cursor++];
      try {
        const product = await client.get('products', productId,{params:{id_shop:draft.shopId||'1'}});
        if (!product || txt(product.id) !== productId) throw new Error();
        rawProducts.set(productId,product);
        products.set(productId, { name:label(product.name), reference:txt(product.reference), active:txt(product.active), taxRulesGroupId:txt(product.id_tax_rules_group), ecotax:txt(product.ecotax), combinationIds:arr(product.associations?.combinations?.combination).map((row)=>txt(row.id)) });
        products.get(productId).availableForOrder=txt(product.available_for_order);
        if(txt(product.active)!=='1') lookupIssues.push(`Prodotto ${productId} non attivo.`);
      } catch { lookupIssues.push(`Impossibile caricare il prodotto ${productId}. Controlla l’ID e riprova.`); }
    }
  }));
  draft.items = draft.items.map((row) => row && typeof row === 'object' ? {...row,name:'',reference:'',combinationIds:[],taxRulesGroupId:'',ecotax:'',active:'',availableForOrder:'',...products.get(row.productId)} : row);
  const stockCache=new Map();let stockCursor=0;
  const uniqueStocks=[...new Map(draft.items.filter(row=>row&&rawProducts.has(row.productId)).map(row=>[`${row.productId}:${row.productAttributeId}`,row])).entries()];
  await Promise.all(Array.from({length:Math.min(4,uniqueStocks.length)},async()=>{while(stockCursor<uniqueStocks.length){const [key,row]=uniqueStocks[stockCursor++];stockCache.set(key,await readImportStock(client,rawProducts.get(row.productId),row.productAttributeId,draft.shopId));}}));
  draft.items=draft.items.map(row=>row&&typeof row==='object'?{...row,stockInfo:stockCache.get(`${row.productId}:${row.productAttributeId}`)||null}:row);
  if (!draft.delivery.countryId) {
    const iso = CSV_COUNTRY_ISO2[String(draft.delivery.countryAlpha3 || '').toUpperCase()];
    if (iso) {
      try {
        const countries = await list(client,'countries','country',{'filter[iso_code]':`[${iso}]`,'filter[active]':'[1]'});
        const country = countries.find((entry)=>txt(entry.iso_code)===iso && txt(entry.active)==='1');
        if(country) draft.delivery.countryId=txt(country.id);
      } catch { lookupIssues.push('Paese del CSV non risolto: selezionalo manualmente.'); }
    }
  }
  let priceCursor=0;const priceCache=new Map();
  await Promise.all(Array.from({length:Math.min(4,draft.items.length)},async()=>{
    while(priceCursor<draft.items.length){
      const row=draft.items[priceCursor++];const key=catalogPriceContext(draft,row);
      if(!priceCache.has(key))priceCache.set(key,rawProducts.has(row.productId)?readImportCatalogPrice(client,draft,row):Promise.resolve(null));
      row.catalogPrice=await priceCache.get(key);
    }
  }));
  const taxResult=await resolveDestinationTaxes(draft,client,{taxEnabled:defaults.taxEnabled});
  return {...taxResult.draft,internalNotes:buildImportNotes(draft),lookupIssues:[...lookupIssues,...taxResult.issues]};
}

export function registerOrderImportRoutes(app, { asyncRoute, isAuthorized, getClient, dataRoot, appendChangeLog }) {
  const directory = path.join(dataRoot, 'order-drafts');
  const workflow=createOrderImportWorkflow({dataRoot,getClient,resolveDraft:resolveImportDraft,validateDraft:validateOrderDraft,inspectPermissions:inspectImportPermissions,appendLog:appendChangeLog});
  const route = (method, url, handler) => app[method](`/api/order-import${url}`, asyncRoute(async (req, res) => {
    if (!isAuthorized(req)) { res.status(401).json({error:'Sessione richiesta.'}); return; }
    await handler(req, res);
  }));
  route('get', '/permissions', async (req, res) => res.json(await inspectImportPermissions(await getClient())));
  route('post', '/parse', async (req, res) => {
    const draft = parseOrderCsv(req.body?.content, req.body?.fileName);
    res.json({draft:await resolveImportDraft(draft, await getClient())});
  });
  route('post', '/resolve', async (req, res) => res.json({draft:await resolveImportDraft(req.body?.draft, await getClient())}));
  route('post','/preflight',async(req,res)=>res.json(await workflow.preflight(req.body?.draft)));
  route('post','/create',async(req,res)=>res.json({job:await workflow.create(req.body?.preflightId,req.body?.confirmed)}));
  route('get','/jobs',async(req,res)=>res.json({jobs:await workflow.jobs({includeRemoved:req.query.includeRemoved==='true'})}));
  route('delete','/jobs/:id',async(req,res)=>{if(req.body?.confirmed!==true)throw bad('Conferma la rimozione dal registro.');res.json({job:await workflow.setRemoved(req.params.id,true)});});
  route('post','/jobs/:id/restore',async(req,res)=>res.json({job:await workflow.setRemoved(req.params.id,false)}));
  route('post','/jobs/:id/reset',async(req,res)=>res.json(await workflow.resetRemoved(req.params.id,req.body?.confirmed)));
  route('post','/jobs/:id/delete',async(req,res)=>res.json(await workflow.deleteJob(req.params.id,req.body?.confirmed)));
  route('get','/jobs/:id',async(req,res)=>res.json({job:await workflow.getJob(req.params.id)}));
  route('post','/jobs/:id/recover',async(req,res)=>res.json({job:await workflow.recover(req.params.id,req.body?.confirmed)}));
  route('post','/jobs/:id/retry-order',async(req,res)=>res.json({job:await workflow.retryOrder(req.params.id,req.body?.confirmed,req.body?.paymentModule)}));
  route('get', '/customers', async (req, res) => {
    const query = String(req.query.q || '').trim();
    if ((!id(query) && query.length < 2) || query.length > 100 || /[\[\]|%_<>]/.test(query)) throw bad('Inserisci un ID cliente oppure almeno due caratteri, senza simboli di filtro.');
    const client = await getClient();
    const params = { display:'[id,firstname,lastname,email]', limit:'0,30', 'filter[deleted]':'[0]' };
    let rows;
    if (id(query)) rows = await list(client, 'customers', 'customer', {...params,'filter[id]':`[${query}]`});
    else {
      const words = query.split(/\s+/);
      const filters = query.includes('@') ? [{ 'filter[email]':`%[${query}]%` }] : words.length > 1 ? [ {'filter[firstname]':`%[${words[0]}]%`,'filter[lastname]':`%[${words.slice(1).join(' ')}]%`}, {'filter[lastname]':`%[${words[0]}]%`,'filter[firstname]':`%[${words.slice(1).join(' ')}]%`} ] : [{'filter[firstname]':`%[${query}]%`},{'filter[lastname]':`%[${query}]%`},{'filter[email]':`%[${query}]%`}];
      rows = (await Promise.all(filters.map((filter) => list(client, 'customers', 'customer', {...params,...filter})))).flat();
    }
    res.json({customers:[...new Map(rows.map((c)=>[txt(c.id),customerView(c)])).values()].slice(0,30)});
  });
  route('get', '/customers/:id/addresses', async (req, res) => {
    if (!id(req.params.id)) throw bad('ID cliente non valido.');
    const rows = await list(await getClient(), 'addresses', 'address', {'filter[id_customer]':`[${req.params.id}]`,'filter[deleted]':'[0]'});
    res.json({addresses:rows.map(addressView)});
  });
  route('get', '/options', async (req, res) => {
    const client = await getClient();
    const resources = {countries:'country',states:'state',currencies:'currency',languages:'language',carriers:'carrier',order_states:'order_state'};
    const result = await Promise.all(Object.entries(resources).map(async ([resource,singular]) => {
      const params = resource === 'order_states' ? {} : { 'filter[active]':'[1]', ...(resource === 'carriers' ? {'filter[deleted]':'[0]'} : {}) };
      const rows = await list(client,resource,singular,params);
      return [resource,rows.map((entry)=>({id:txt(entry.id),name:label(entry.name),isoCode:txt(entry.iso_code),countryId:txt(entry.id_country),containsStates:txt(entry.contains_states)}))];
    }));
    res.json({...Object.fromEntries(result), defaults:await getOrderImportDefaults(client)});
  });
  route('get', '/drafts', async (req, res) => {
    await fs.mkdir(directory,{recursive:true});
    const names = (await fs.readdir(directory)).filter((name)=>/^[a-f0-9-]{36}\.json$/.test(name));
    const drafts = await Promise.all(names.map(async (name)=>{const d=JSON.parse(await fs.readFile(path.join(directory,name),'utf8'));return {id:d.id,externalReference:d.externalReference,updatedAt:d.updatedAt,customerName:d.customerName};}));
    res.json({drafts:drafts.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))});
  });
  route('get', '/drafts/:id', async (req, res) => {
    if (!/^[a-f0-9-]{36}$/.test(req.params.id)) throw bad('ID bozza non valido.');
    try {res.json({draft:await resolveImportDraft(JSON.parse(await fs.readFile(path.join(directory,`${req.params.id}.json`),'utf8')),await getClient())});}
    catch(e){if(e.code==='ENOENT'){res.status(404).json({error:'Bozza non trovata.'});return;}throw e;}
  });
  route('post', '/drafts', async (req, res) => {
    const input = req.body?.draft;
    if (!input || typeof input !== 'object' || Array.isArray(input) || Buffer.byteLength(JSON.stringify(input)) > 1024*1024 || !Array.isArray(input.items) || input.items.length > 200) throw bad('Bozza non valida o troppo grande.');
    const draftId = input.id || randomUUID();
    if (!/^[a-f0-9-]{36}$/.test(draftId)) throw bad('ID bozza non valido.');
    const draft = normalizeImportDraft({...input,id:draftId,updatedAt:new Date().toISOString()});
    draft.internalNotes=buildImportNotes(draft);
    await fs.mkdir(directory,{recursive:true});
    const destination=path.join(directory,`${draftId}.json`); const temporary=path.join(directory,`${draftId}-${randomUUID()}.tmp`);
    await fs.writeFile(temporary,JSON.stringify(draft,null,2),'utf8'); await fs.rename(temporary,destination);
    res.json({draft,validation:validateOrderDraft(draft)});
  });
  route('post', '/validate', async (req, res) => {
    const preliminary=validateOrderDraft(req.body?.draft);
    if (preliminary.errors.length) {res.json(preliminary);return;}
    const client=await getClient();
    const draft=await resolveImportDraft(req.body.draft,client);
    const validation=validateOrderDraft(draft);
    for(const row of draft.items)if(row.taxRate==null)validation.errors.push(`IVA prodotto ${row.productId} non verificata: aggiorna paese e dati fiscali.`);
    if(draft.carrierMode==='manual'&&amount(draft.shippingIncl)>0&&draft.shippingTaxRate==null)validation.errors.push('IVA spedizione non verificata per il corriere scelto.');
    const references=[['currencies','currency','currencyId'],['languages','language','languageId'],['order_states','order_state','orderStateId']];
    if(draft.carrierMode!=='automatic')references.push(['carriers','carrier','carrierId']);
    for (const [resource,singular,key] of references) {
      const entity=(await client.request(`${resource}/${draft[key]}`)).prestashop?.[singular];
      if (!entity || txt(entity.id)!==String(draft[key]) || (resource!=='order_states' && txt(entity.active)!=='1') || txt(entity.deleted)==='1') validation.errors.push(`Selezione ${resource} non disponibile.`);
    }
    const customer=await client.get('customers',draft.customerId);
    if (!customer || txt(customer.id)!==String(draft.customerId) || txt(customer.deleted)==='1' || txt(customer.active)!=='1') validation.errors.push(`Il cliente ${IMPORT_CUSTOMER_ID} non è disponibile o non è attivo.`);
    for (const item of draft.items) {
      const product=await client.get('products',item.productId);
      if (!product || txt(product.id)!==String(item.productId) || txt(product.active)!=='1') validation.errors.push(`Prodotto ${item.productId} non disponibile o non attivo.`);
      const combinations=arr(product?.associations?.combinations?.combination);
      if (combinations.length && (!id(item.productAttributeId) || !combinations.some((c)=>txt(c.id)===String(item.productAttributeId)))) validation.errors.push(`Prodotto ${item.productId}: seleziona una combinazione valida.`);
      if (!combinations.length && String(item.productAttributeId)!=='0') validation.errors.push(`Prodotto ${item.productId}: combinazione non valida.`);
    }
    if(draft.deliveryMode==='csv') {
      const country=(await client.request(`countries/${draft.delivery.countryId}`)).prestashop?.country;
      if (!country || txt(country.active)!=='1') validation.errors.push('Paese di consegna non disponibile.');
      if(txt(country?.contains_states)==='1' && !id(draft.delivery.stateId)) validation.errors.push('Seleziona la provincia / regione di consegna.');
      if(draft.delivery.stateId){const state=await client.get('states',draft.delivery.stateId);if(!state || txt(state.id_country)!==String(draft.delivery.countryId) || txt(state.active)!=='1')validation.errors.push('Provincia / regione incompatibile con il paese.');}
    }
    validation.permissions=await inspectImportPermissions(client);
    res.json({...validation,draft,checkedAt:new Date().toISOString(),canCreate:false});
  });
}
