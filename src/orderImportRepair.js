import { xmlText as text } from '../shared/prestashop-xml.js';
import { IMPORT_CUSTOMER_ID, jobInvoiceAddressId } from '../shared/order-import-model.js';

const fail=message=>Object.assign(new Error(message),{statusCode:409});
const matchesAmounts=(order,target)=>Object.entries(target).every(([key,value])=>text(order[key])!==''&&Number.isFinite(Number(text(order[key])))&&Math.abs(Number(text(order[key]))-Number(value))<0.0000011);

// Repair only the precise fingerprint left by the former partial order PUT.
// It never infers a reference from CSV or creates/replaces an order.
export async function repairImportedOrderMetadata({client,job,order,list,writableEntity,save}) {
  const savedReference=text(job.reference||job.stateChange?.reference);
  const missingReference=!text(order.reference)&&Boolean(savedReference);
  const brokenTracking=text(order.shipping_number)==='[object Object]';
  if(!missingReference&&!brokenTracking){
    if(job.metadataRepair?.status==='prepared'&&text(order.reference)===job.metadataRepair.reference&&(!Object.hasOwn(job.metadataRepair.target,'shipping_number')||text(order.shipping_number)===job.metadataRepair.target.shipping_number)){job.metadataRepair.status='verified';await save();}
    return order;
  }
  const journal=job.reconciliation?.operations?.[`orders:${job.ids.orderId}`];
  if(!savedReference||!journal?.target||!['prepared','verified'].includes(journal.status))throw fail('Riferimento o tracking mancanti: dati storici insufficienti per il recupero automatico.');
  if(text(order.id)!==job.ids.orderId||text(order.id_cart)!==job.ids.cartId||text(order.id_customer)!==IMPORT_CUSTOMER_ID||text(order.id_address_delivery)!==job.ids.addressId||text(order.id_address_invoice)!==jobInvoiceAddressId(job)||text(order.id_currency)!==String(job.draft.currencyId)||!matchesAmounts(order,journal.target))throw fail('Il recupero dei dati è bloccato: ordine o importi diversi dal punto salvato.');
  if(text(order.reference)&&text(order.reference)!==savedReference)throw fail('Il riferimento ordine è stato modificato: recupero automatico interrotto.');
  const [linked,collision,payments,invoices,slips,carriers]=await Promise.all([
    list(client,'orders','order',{'filter[id_cart]':`[${job.ids.cartId}]`}),
    list(client,'orders','order',{'filter[reference]':`[${savedReference}]`}),
    list(client,'order_payments','order_payment',{'filter[order_reference]':`[${savedReference}]`}),
    list(client,'order_invoices','order_invoice',{'filter[id_order]':`[${job.ids.orderId}]`}),
    list(client,'order_slip','order_slip',{'filter[id_order]':`[${job.ids.orderId}]`}),
    list(client,'order_carriers','order_carrier',{'filter[id_order]':`[${job.ids.orderId}]`}),
  ]);
  if(linked.length!==1||text(linked[0].id)!==job.ids.orderId||collision.some(row=>text(row.id)!==job.ids.orderId)||payments.length!==1||text(payments[0].id_currency)!==String(job.draft.currencyId)||!/^\d+$/.test(text(order.invoice_number))||Number(text(order.invoice_number))>0||invoices.length||slips.length||carriers.length!==1||Number(text(carriers[0].id_order_invoice)||0)>0)throw fail('Recupero dati non consentito: riferimento, pagamento, fattura o spedizione da verificare.');
  if(brokenTracking&&!['','[object Object]'].includes(text(carriers[0].tracking_number)))throw fail('Il tracking è stato modificato: verifica manuale richiesta.');
  const patch={reference:savedReference,...(brokenTracking?{shipping_number:''}:{})};
  job.metadataRepair??={at:new Date().toISOString(),reference:savedReference,before:{reference:text(order.reference),currentState:text(order.current_state),tracking:text(order.shipping_number)},target:patch,status:'prepared'};
  await save();
  const payload=await writableEntity(client,'orders','order',order,patch);
  const fresh=await client.get('orders',job.ids.orderId);
  if(text(fresh.reference)!==text(order.reference)||text(fresh.current_state)!==text(order.current_state)||text(fresh.shipping_number)!==text(order.shipping_number)||!matchesAmounts(fresh,journal.target))throw fail('Dati ordine cambiati durante il recupero: aggiornamento interrotto.');
  let writeError;
  try {await client.put('orders',job.ids.orderId,'order',payload);}catch(error){writeError=error;}
  const verified=await client.get('orders',job.ids.orderId);
  if(text(verified.reference)!==savedReference||(brokenTracking&&text(verified.shipping_number)!=='')||text(verified.current_state)!==text(order.current_state))throw fail(`Recupero del riferimento o tracking non confermato${writeError?.status?` (HTTP ${writeError.status})`:''}.`);
  job.reference=savedReference;job.metadataRepair.status='verified';await save();return verified;
}
