import assert from 'node:assert/strict';
import test from 'node:test';
import { importResultPresentation } from '../frontend/src/order-import-presentation.js';

test('la conferma di creazione richiede il completamento di tutti i passaggi',()=>{
  for(const status of ['running','needs_recovery',undefined]){
    const result=importResultPresentation({status,orderId:'123',stage:'shipping'});
    assert.equal(result.kind,'recovery');assert.match(result.title,/Ordine creato/);
  }
  assert.equal(importResultPresentation({status:'complete',orderId:'123'}).kind,'success');
});
test('un ordine non confermato non viene presentato come assente o completato',()=>{
  const result=importResultPresentation({status:'needs_recovery',orderId:''});
  assert.equal(result.title,'Creazione non confermata');assert.equal(result.kind,'recovery');
  assert.equal(importResultPresentation({status:'complete',orderId:''}).kind,'recovery');
});
test('durante la richiesta prevale l’avanzamento anche dopo la registrazione dell’ordine',()=>{
  const result=importResultPresentation({status:'complete',stage:'complete',orderId:'123'},true);
  assert.equal(result.kind,'progress');assert.equal(result.phase,'Verifica conclusiva');
  assert.equal(importResultPresentation(null,true).kind,'progress');
});

test('un ID locale non prevale sull’assenza verificata dell’ordine sul negozio',()=>{
  const result=importResultPresentation({status:'complete',orderId:'123',removedAt:'2026-12-01',orderPresence:{status:'missing',canReset:true}});
  assert.equal(result.kind,'missing');assert.equal(result.title,'Ordine non più presente su PrestaShop');
});
test('una verifica indisponibile o in conflitto non dichiara che l’ordine sia presente',()=>{
  for(const status of ['unknown','conflict'])assert.equal(importResultPresentation({status:'complete',orderId:'123',orderPresence:{status}}).kind,'unverified');
});

test('importi riallineati: successo operativo e limite fiscale restano distinti',()=>{
  const view=importResultPresentation({orderId:'123',status:'complete',fiscalVerification:'not_recalculated',amountCheck:{hasDifferences:false}});
  assert.equal(view.kind,'success');assert.equal(view.title,'Ordine creato, importi allineati');assert.match(view.fiscalNotice,/non è stato ricalcolato/);
});

test('un vecchio tentativo con prezzi differenti può usare la riconciliazione senza cambiare le imposte',()=>{
  const job={orderId:'123',status:'needs_recovery',canReconcile:true,amountCheck:{hasDifferences:true,productMismatch:true,taxMismatch:false}};
  assert.equal(importResultPresentation(job).canRecover,true);
  job.amountCheck.taxMismatch=true;assert.equal(importResultPresentation(job).canRecover,false);
});
