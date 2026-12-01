import { IMPORT_CUSTOMER_ID } from '../shared/order-import-model.js';

const text=(value)=>String(value?.['#text']??value??'');
const isId=(value)=>/^[1-9]\d*$/.test(String(value||''));
const activeChanges=new Map();

export function getImportStatePlan(draft) {
  const initialStateId=String(draft?.shopDefaults?.webserviceOrderStateId||'');
  const targetStateId=String(draft?.orderStateId||'');
  return {
    strategy:'create_then_change', initialStateId, targetStateId,
    requiresTransition:Boolean(initialStateId&&targetStateId&&initialStateId!==targetStateId),
    sendTransitionEmail:false,
    preservesInitialPayment:true,
    changesGlobalConfiguration:false,
  };
}

// Operates only on a receipt from an already-created import. It never creates an
// order, retries order creation, deletes payments or changes shop configuration.
// persist must durably save the checkpoint before any state-change write.
export async function finalizeImportedOrderState(client, receipt, targetStateId, persist) {
  if(!receipt || !isId(receipt.orderId) || !isId(receipt.cartId) || String(receipt.customerId)!==IMPORT_CUSTOMER_ID || !isId(targetStateId) || typeof persist!=='function') throw new Error('Ricevuta importazione, stato o salvataggio del recupero non validi.');
  const orderId=String(receipt.orderId);const target=String(targetStateId);
  const key=`${client.baseUrl||'local'}:${orderId}`;
  if(activeChanges.has(key)) {
    const active=activeChanges.get(key);
    if(active.target!==target || active.cartId!==String(receipt.cartId))throw new Error('Cambio stato già in corso con una destinazione o ricevuta diversa.');
    return active.promise;
  }
  const promise=performChange();
  activeChanges.set(key,{target,cartId:String(receipt.cartId),promise});
  try {return await promise;}finally{activeChanges.delete(key);}

  async function readOrder() {
    const order=await client.get('orders',orderId);
    if(!order || text(order.id)!==orderId || text(order.id_cart)!==String(receipt.cartId) || text(order.id_customer)!==IMPORT_CUSTOMER_ID) throw new Error('L’ordine non corrisponde alla ricevuta di importazione: cambio stato interrotto.');
    return order;
  }
  async function checkpoint(status,currentStateId,extra={}) {
    const result={...receipt,orderId,cartId:String(receipt.cartId),targetStateId:target,currentStateId,status,sendTransitionEmail:false,updatedAt:new Date().toISOString(),...extra};
    await persist(result);
    return result;
  }
  async function performChange() {
    const order=await readOrder();
    const current=text(order.current_state);
    if(current===target)return checkpoint('complete',current,{alreadyApplied:true});
    const state=await client.get('order_states',target);
    if(!state || text(state.id)!==target || text(state.deleted)==='1')throw new Error('Stato ordine richiesto non disponibile.');
    await checkpoint('state_change_pending',current);
    let postFailed=false;
    try {await client.post('order_histories','order_history',{id_order:orderId,id_order_state:target},{sendemail:'0'});}
    catch {postFailed=true;}
    let checked;
    try {checked=await readOrder();}
    catch(error) {
      return checkpoint('state_change_unconfirmed','',{needsRecovery:true,message:'Esito del cambio stato non verificabile. Conservare l’ordine esistente e ricontrollarlo prima di riprovare.'});
    }
    const finalState=text(checked.current_state);
    if(finalState===target)return checkpoint('complete',finalState,{recoveredAfterPostError:postFailed});
    return checkpoint('state_change_pending',finalState,{needsRecovery:true,message:'Ordine già creato: riprovare soltanto il cambio stato sull’ID esistente.'});
  }
}
