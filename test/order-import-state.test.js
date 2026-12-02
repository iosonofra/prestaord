import assert from 'node:assert/strict';
import test from 'node:test';
import { XMLParser } from 'fast-xml-parser';
import { PrestashopClient } from '../src/prestashopClient.js';
import { finalizeImportedOrderState, getImportStatePlan } from '../src/orderImportState.js';

const receipt={orderId:'789',cartId:'456',customerId:'314615',reference:'ABCDEF'};
function fixture(){
  const checkpoints=[];const posts=[];let state='12';
  const client={
    baseUrl:'https://fixture.test',
    async get(resource,id){return resource==='orders'?{id,id_cart:'456',id_customer:'314615',current_state:state}:{id};},
    async post(resource,singular,body,params){posts.push({resource,singular,body,params});state=String(body.id_order_state);},
  };
  return {client,posts,checkpoints,persist:async(value)=>checkpoints.push(value),setState(value){state=value;}};
}
test('piano 12 → 10 senza cambiare configurazione e mantenendo il pagamento iniziale',()=>{
  assert.deepEqual(getImportStatePlan({shopDefaults:{webserviceOrderStateId:'12'},orderStateId:'10'}),{strategy:'create_then_change',initialStateId:'12',targetStateId:'10',requiresTransition:true,sendTransitionEmail:false,preservesInitialPayment:true,changesGlobalConfiguration:false});
  assert.equal(getImportStatePlan({shopDefaults:{webserviceOrderStateId:'10'},orderStateId:'10'}).requiresTransition,false);
});
test('salva il recupero prima del POST e verifica lo stato effettivo dopo la scrittura',async()=>{
  const f=fixture();
  const post=f.client.post;f.client.post=async(...args)=>{assert.equal(f.checkpoints.at(-1).status,'state_change_pending');return post(...args);};
  const result=await finalizeImportedOrderState(f.client,receipt,'10',f.persist);
  assert.equal(result.status,'complete');assert.equal(result.currentStateId,'10');
  assert.deepEqual(f.posts,[{resource:'order_histories',singular:'order_history',body:{id_order:'789',id_order_state:'10'},params:{sendemail:'0'}}]);
  assert.deepEqual(f.checkpoints.map(c=>c.status),['state_change_pending','complete']);
});
test('un secondo tentativo sullo stato già applicato non duplica lo storico',async()=>{
  const f=fixture();
  await finalizeImportedOrderState(f.client,receipt,'10',f.persist);
  const retried=await finalizeImportedOrderState(f.client,receipt,'10',f.persist);
  assert.equal(retried.alreadyApplied,true);assert.equal(f.posts.length,1);
});
test('timeout dopo scrittura applicata: recupera con GET e non ripete il POST',async()=>{
  const f=fixture();const post=f.client.post;
  f.client.post=async(...args)=>{await post(...args);throw new Error('timeout');};
  const result=await finalizeImportedOrderState(f.client,receipt,'10',f.persist);
  assert.equal(result.status,'complete');assert.equal(result.recoveredAfterPostError,true);assert.equal(f.posts.length,1);
});
test('errore prima della scrittura: conserva ID ordine e riprova solo lo stato',async()=>{
  const f=fixture();const post=f.client.post;
  f.client.post=async()=>{throw new Error('offline');};
  const pending=await finalizeImportedOrderState(f.client,receipt,'10',f.persist);
  assert.equal(pending.status,'state_change_pending');assert.equal(pending.orderId,'789');assert.equal(pending.needsRecovery,true);
  f.client.post=post;
  const recovered=await finalizeImportedOrderState(f.client,receipt,'10',f.persist);
  assert.equal(recovered.status,'complete');assert.equal(f.posts.length,1);
});
test('verifica indisponibile dopo POST: registra esito non confermato senza reinviare',async()=>{
  const f=fixture();const get=f.client.get;const post=f.client.post;let written=false;
  f.client.post=async(...args)=>{await post(...args);written=true;};
  f.client.get=async(...args)=>{if(written)throw new Error('GET offline');return get(...args);};
  const result=await finalizeImportedOrderState(f.client,receipt,'10',f.persist);
  assert.equal(result.status,'state_change_unconfirmed');assert.equal(result.orderId,'789');assert.equal(f.posts.length,1);
});
test('ricevuta diversa o salvataggio fallito impediscono qualsiasi scrittura',async()=>{
  const f=fixture();
  await assert.rejects(finalizeImportedOrderState(f.client,{...receipt,cartId:'111'},'10',f.persist),/non corrisponde/);
  await assert.rejects(finalizeImportedOrderState(f.client,receipt,'10',async()=>{throw new Error('disk full');}),/disk full/);
  await assert.rejects(finalizeImportedOrderState(f.client,{...receipt,customerId:'2'},'10',f.persist),/non validi/);
  assert.equal(f.posts.length,0);
});
test('richieste simultanee sullo stesso ordine eseguono un solo cambio stato',async()=>{
  const f=fixture();
  const results=await Promise.all([finalizeImportedOrderState(f.client,receipt,'10',f.persist),finalizeImportedOrderState(f.client,receipt,'10',f.persist)]);
  assert.ok(results.every(r=>r.status==='complete'));assert.equal(f.posts.length,1);
});
test('client serializza il POST dello storico senza email e con ID precisi',async()=>{
  const client=new PrestashopClient({baseUrl:'https://fixture.test',apiKey:'fixture'});
  let captured;
  client.request=async(resource,options)=>{captured={resource,...options};return {};};
  await client.post('order_histories','order_history',{id_order:'789',id_order_state:'10'},{sendemail:'0'});
  const xml=new XMLParser({ignoreAttributes:false,parseTagValue:false}).parse(captured.body);
  assert.equal(captured.method,'POST');assert.equal(captured.resource,'order_histories');assert.equal(captured.params.sendemail,'0');
  assert.equal(xml.prestashop.order_history.id_order,'789');assert.equal(xml.prestashop.order_history.id_order_state,'10');
});
