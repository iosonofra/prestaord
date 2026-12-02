import { IMPORT_CUSTOMER_ID, jobInvoiceAddressId } from '../shared/order-import-model.js';
import { importAmount, importTotals } from '../shared/order-import-pricing.js';
import { checkImportedAmounts } from '../shared/order-import-check.js';
import { xmlText } from '../shared/prestashop-xml.js';

const text=xmlText;
const array=value=>value==null?[]:Array.isArray(value)?value:[value];
const id=value=>/^[1-9]\d*$/.test(text(value));
const fail=message=>Object.assign(new Error(message),{statusCode:409});
const same=(a,b)=>text(a)!==''&&text(b)!==''&&Number.isFinite(Number(text(a)))&&Number.isFinite(Number(text(b)))?Math.abs(Number(text(a))-Number(text(b)))<0.0000011:text(a)===text(b);
const matches=(row,patch)=>Object.entries(patch).every(([key,value])=>same(row?.[key],value));
const scalarFields=(row,patch)=>Object.fromEntries(Object.keys(patch).map(key=>[key,text(row?.[key])]));

// Reconcile only the public monetary fields. Standard WS cannot rebuild order_detail_tax.
export async function reconcileImportedAmounts({client,job,draft,rows,list,writableEntity,resolveDraft,inspectPermissions,save,checkpoint,validateOnly=false}) {
  const orderId=job.ids.orderId;
  const initial=await client.get('orders',orderId);
  const reference=text(initial?.reference);
  const permissions=await inspectPermissions(client);
  const granted=(resource,method)=>permissions.resources?.find(row=>row.resource===resource)?.granted[method]===true;
  for(const [resource,method] of [['order_details','GET'],['order_details','PUT'],['order_payments','GET'],['order_invoices','GET'],['order_slip','GET']])if(!granted(resource,method))throw fail(`Abilita ${resource}: ${method} per verificare e riconciliare questo ordine.`);
  if(!reference)throw fail('Riferimento PrestaShop non disponibile per verificare il pagamento.');
  async function guard() {
    const [order,invoices,slips,related,payments]=await Promise.all([
      client.get('orders',orderId),list(client,'order_invoices','order_invoice',{'filter[id_order]':`[${orderId}]`}),
      list(client,'order_slip','order_slip',{'filter[id_order]':`[${orderId}]`}),
      list(client,'orders','order',{'filter[reference]':`[${reference}]`,display:'[id,id_cart]'}),
      list(client,'order_payments','order_payment',{'filter[order_reference]':`[${reference}]`}),
    ]);
    for(const [field,expected] of [['id',orderId],['id_cart',job.ids.cartId],['id_customer',IMPORT_CUSTOMER_ID],['reference',reference],['id_currency',draft.currencyId],['id_address_delivery',job.ids.addressId],['id_address_invoice',jobInvoiceAddressId(job)]])if(text(order?.[field])!==String(expected))throw fail(`Il campo ordine ${field} è cambiato: atteso ${expected}, rilevato ${text(order?.[field])||'vuoto'}. Riconciliazione interrotta.`);
    if(!same(order.conversion_rate,'1'))throw fail('Tasso di conversione ordine cambiato: riconciliazione interrotta.');
    if(!['bankwire','ps_wirepayment'].includes(text(order.module)))throw fail('La riconciliazione operativa è limitata agli ordini interni con bonifico bancario.');
    if(!/^\d+$/.test(text(order.invoice_number)))throw fail('Stato fatturazione non verificabile: riconciliazione interrotta.');
    if(Number(text(order.invoice_number))>0||invoices.length)throw fail('Fattura presente: riconciliazione interrotta.');
    if(slips.length)throw fail('Rimborso o nota di credito presente: riconciliazione interrotta.');
    if(['total_discounts','total_discounts_tax_incl','total_discounts_tax_excl','total_wrapping','total_wrapping_tax_incl','total_wrapping_tax_excl'].some(key=>Number(text(order[key])||0)!==0))throw fail('Sconti o confezioni non previsti: riconciliazione interrotta.');
    if(related.length!==1||text(related[0].id)!==orderId)throw fail('Riferimento condiviso da più ordini: pagamento non modificabile automaticamente.');
    if(payments.length!==1||!id(payments[0].id)||text(payments[0].order_reference)!==reference||text(payments[0].id_currency)!==String(draft.currencyId)||!same(payments[0].conversion_rate,'1')||!Number.isFinite(importAmount(text(payments[0].amount))))throw fail('Pagamento assente, multiplo o con valuta diversa: verifica manuale richiesta.');
    return {order,payment:payments[0]};
  }
  const grouped=[...rows.values()];
  function validateRows(details) {
    if(details.length!==grouped.length)throw fail('Le righe create non corrispondono al CSV.');
    const seen=new Set();
    for(const detail of details){
      const key=`${text(detail.product_id)}:${text(detail.product_attribute_id)||'0'}`;const expected=rows.get(key);
      if(seen.has(key)||!expected||text(detail.id_order)!==orderId||text(detail.product_quantity)!==expected.quantity)throw fail('Prodotti o quantità cambiati: riconciliazione interrotta.');
      seen.add(key);
      if(Number(text(detail.id_order_invoice)||0)>0||['product_quantity_refunded','product_quantity_return','product_quantity_reinjected'].some(field=>Number(text(detail[field])||0)!==0))throw fail('Riga fatturata, rimborsata o con reso: riconciliazione interrotta.');
      if(Number(text(detail.ecotax)||0)!==0||['reduction_percent','reduction_amount','group_reduction','product_quantity_discount'].some(field=>Number(text(detail[field])||0)!==0))throw fail('Ecotasse o sconti di riga non previsti: verifica manuale richiesta.');
      const actualTaxes=array(detail.associations?.taxes?.tax).map(tax=>text(tax.id)).sort().join(',');
      const expectedTaxes=[...(expected.taxInfo?.taxIds||[])].sort().join(',');
      if(actualTaxes!==expectedTaxes)throw fail('Le imposte associate alle righe sono diverse da quelle della destinazione: il Webservice standard non può riallinearle.');
    }
  }
  const before=await guard();
  const details=await list(client,'order_details','order_detail',{'filter[id_order]':`[${orderId}]`});validateRows(details);
  const carrierId=text(before.order.id_carrier);
  if(!id(carrierId)||(draft.carrierMode==='manual'&&carrierId!==String(draft.carrierId)))throw fail('Corriere assegnato non compatibile con la bozza.');
  const resolved=await resolveDraft({...draft,carrierMode:'manual',carrierId},client);
  const totals=importTotals(resolved);
  if(!totals?.taxComplete)throw fail('IVA di prodotto o spedizione non determinata: riconciliazione interrotta.');
  for(const item of grouped){const current=resolved.items.find(row=>row.productId===item.productId&&row.productAttributeId===item.productAttributeId);if(!current||!same(current.priceExcl,item.priceExcl)||current.taxRate!==item.taxRate)throw fail('Imposte o imponibile cambiati: serve una nuova verifica della bozza.');}
  const carriers=await list(client,'order_carriers','order_carrier',{'filter[id_order]':`[${orderId}]`});
  if(carriers.length!==1||text(carriers[0].id_carrier)!==carrierId||Number(text(carriers[0].id_order_invoice)||0)>0)throw fail('Spedizioni multiple o fatturate: verifica manuale richiesta.');
  if(!same(before.payment.amount,totals.total)&&!granted('order_payments','PUT'))throw fail('Abilita order_payments: PUT per allineare il pagamento registrato. Nessun importo è stato modificato.');
  if(validateOnly)return;
  job.reconciliation??={version:1,startedAt:new Date().toISOString(),operations:{},productPricesChanged:false};
  job.reconciliation.operations??={};
  if(!same(before.order.total_products,totals.productsExcl)||!same(before.order.total_products_wt,totals.productsIncl))job.reconciliation.productPricesChanged=true;
  job.actualCarrierId=carrierId;
  job.beforeReconciliation??={totalPaid:text(before.order.total_paid),productsIncl:text(before.order.total_products_wt),shippingIncl:text(before.order.total_shipping_tax_incl),shippingExcl:text(before.order.total_shipping_tax_excl)};
  await save();
  async function putVerified(resource,singular,current,patch,omit=[]) {
    const key=`${resource}:${text(current.id)}`;
    const operation=job.reconciliation.operations[key];
    if(operation&&!matches(operation.target,patch))throw fail('Gli importi previsti sono cambiati rispetto al punto di recupero.');
    if(matches(current,patch)){if(operation){operation.status='verified';await save();}return current;}
    if(operation&&Object.keys(patch).some(field=>!same(current[field],operation.before[field])&&!same(current[field],patch[field])))throw fail(`Dati ${resource} modificati dopo il tentativo precedente: verifica manuale richiesta.`);
    job.reconciliation.operations[key]??={before:scalarFields(current,patch),target:patch,status:'prepared'};
    job.reconciliation.operations[key].status='prepared';await save();
    const payload=await writableEntity(client,resource,singular,current,patch,omit);
    const fresh=await client.get(resource,text(current.id));
    if(!matches(fresh,scalarFields(current,patch)))throw fail(`Dati ${resource} cambiati durante la verifica: aggiornamento interrotto.`);
    let responseError;
    try {await client.put(resource,text(current.id),singular,payload);}catch(error){responseError=error;}
    const verified=await client.get(resource,text(current.id));
    if(!matches(verified,patch))throw fail(`Aggiornamento ${resource} non confermato${responseError?.status?` (HTTP ${responseError.status})`:''}. Recupera lo stesso ordine.`);
    job.reconciliation.operations[key].status='verified';await save();return verified;
  }
  await checkpoint('product_amounts');
  const linePatch=item=>({unit_price_tax_excl:Number(item.priceExcl).toFixed(6),unit_price_tax_incl:Number(importAmount(item.priceIncl)).toFixed(6),total_price_tax_excl:(Number(item.priceExcl)*Number(item.quantity)).toFixed(6),total_price_tax_incl:(importAmount(item.priceIncl)*Number(item.quantity)).toFixed(6)});
  for(const detail of details){
    await guard();
    const fresh=await client.get('order_details',text(detail.id));validateRows([fresh,...details.filter(row=>text(row.id)!==text(detail.id))]);
    const item=rows.get(`${text(fresh.product_id)}:${text(fresh.product_attribute_id)||'0'}`);
    const patch=linePatch(item);
    if(!matches(fresh,patch)){job.reconciliation.productPricesChanged=true;await save();}
    await putVerified('order_details','order_detail',fresh,patch);
  }
  await checkpoint('shipping');await guard();
  const freshCarrier=await client.get('order_carriers',text(carriers[0].id));
  if(text(freshCarrier.id_order)!==orderId||text(freshCarrier.id_carrier)!==carrierId||Number(text(freshCarrier.id_order_invoice)||0)>0)throw fail('Spedizione cambiata: aggiornamento interrotto.');
  await putVerified('order_carriers','order_carrier',freshCarrier,{shipping_cost_tax_incl:totals.shippingIncl.toFixed(6),shipping_cost_tax_excl:Number(resolved.shippingExcl).toFixed(6)});
  await checkpoint('payment');const paymentContext=await guard();
  if(text(paymentContext.payment.id)!==text(before.payment.id))throw fail('Pagamento sostituito durante la riconciliazione.');
  await putVerified('order_payments','order_payment',paymentContext.payment,{amount:totals.total.toFixed(2)});
  await checkpoint('order_totals');const orderContext=await guard();
  await putVerified('orders','order',orderContext.order,{total_products:totals.productsExcl.toFixed(6),total_products_wt:totals.productsIncl.toFixed(6),total_shipping:totals.shippingIncl.toFixed(6),total_shipping_tax_incl:totals.shippingIncl.toFixed(6),total_shipping_tax_excl:Number(resolved.shippingExcl).toFixed(6),carrier_tax_rate:String(resolved.shippingTaxRate),total_paid:totals.total.toFixed(2),total_paid_tax_incl:totals.total.toFixed(2),total_paid_tax_excl:totals.totalExcl.toFixed(2),total_paid_real:totals.total.toFixed(2)});
  const verified=await guard();
  const finalDetails=await list(client,'order_details','order_detail',{'filter[id_order]':`[${orderId}]`});validateRows(finalDetails);
  if(finalDetails.some(detail=>!matches(detail,linePatch(rows.get(`${text(detail.product_id)}:${text(detail.product_attribute_id)||'0'}`)))))throw fail('Verifica finale dei prezzi unitari o dei totali di riga non riuscita.');
  const finalCarriers=await list(client,'order_carriers','order_carrier',{'filter[id_order]':`[${orderId}]`});
  const amountCheck=checkImportedAmounts(draft,verified.order,finalDetails);
  if(amountCheck.hasDifferences||!same(verified.order.total_products,totals.productsExcl)||!same(verified.order.total_paid_tax_excl,totals.totalExcl)||!same(verified.order.total_paid_real,totals.total)||!same(verified.payment.amount,totals.total)||text(verified.order.current_state)!==String(draft.orderStateId)||finalCarriers.length!==1||!same(finalCarriers[0].shipping_cost_tax_incl,totals.shippingIncl)||!same(finalCarriers[0].shipping_cost_tax_excl,resolved.shippingExcl))throw fail('Verifica finale di righe, spedizione, pagamento, totale o stato non riuscita.');
  job.amountCheck=amountCheck;
  job.verifiedTotals={...totals,shippingExcl:Number(resolved.shippingExcl)};
  job.reconciliation.completedAt=new Date().toISOString();
  job.reconciliation.payment={id:text(verified.payment.id),amount:Number(text(verified.payment.amount)),verified:true};
  job.fiscalVerification=job.reconciliation.productPricesChanged?'not_recalculated':'associations_verified';
  await save();
}
