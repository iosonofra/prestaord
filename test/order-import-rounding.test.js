import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCsvRounding, undoCsvRounding, hasAppliedCsvRounding } from '../shared/order-import-rounding.js';
import { importTotals } from '../shared/order-import-pricing.js';

const draft=(priceIncl='217.57',shippingIncl='18.20',sourceRounded='236.00',quantity='1')=>({
  sourceRounded,shippingIncl,sourceTotal:'235.77',sourceAmounts:{productsIncl:217.57,shippingIncl:18.2},
  sourceCsv:{headers:['original'],rows:[['unchanged']]},
  items:[{productId:'1',productAttributeId:'0',quantity,priceIncl}],
});

test('importi interi: 217,57 + 18,20 diventa 218 + 18, totale CSV 236',()=>{
  const original=draft();const result=applyCsvRounding(original);
  assert.equal(result.items[0].priceIncl,'218.00');assert.equal(result.shippingIncl,'18.00');
  assert.equal(importTotals(result).total,236);assert.equal(hasAppliedCsvRounding(result),true);
  assert.equal(original.items[0].priceIncl,'217.57');assert.equal(original.shippingIncl,'18.20');
  assert.deepEqual(result.sourceCsv,original.sourceCsv);assert.deepEqual(result.sourceAmounts,original.sourceAmounts);
  assert.equal(result.sourceTotal,original.sourceTotal);
  assert.equal(applyCsvRounding(result),result);
  const restored=undoCsvRounding(result);
  assert.equal(restored.items[0].priceIncl,'217.57');assert.equal(restored.shippingIncl,'18.20');
  assert.equal(hasAppliedCsvRounding(restored),false);
});

test('quantità e righe duplicate mantengono prezzi unitari coerenti e spedizione non negativa',()=>{
  const input=draft('10.60','0.00','21','2');
  input.items.push({...input.items[0],quantity:'1'});input.sourceRounded='32';
  const result=applyCsvRounding(input);
  assert.deepEqual(result.items.map(item=>item.priceIncl),['10.00','10.00']);
  assert.deepEqual(result.items.map(item=>item.quantity),['2','1']);
  assert.equal(result.shippingIncl,'2.00');assert.equal(importTotals(result).total,32);
});

test('più prodotti: arrotonda le frazioni maggiori senza superare il target',()=>{
  const input=draft('10.51','0','22');
  input.items.push({productId:'2',productAttributeId:'0',quantity:'1',priceIncl:'11.80'});
  const result=applyCsvRounding(input);
  assert.equal(result.items[0].priceIncl,'10.00');assert.equal(result.items[1].priceIncl,'12.00');
  assert.equal(result.shippingIncl,'0.00');assert.equal(importTotals(result).total,22);
});

test('nessun prezzo negativo o prodotto a pagamento reso gratuito; dati invalidi bloccati',()=>{
  for(const input of [draft('0.40','0','1','3'),draft('10','1','2'),draft('10','1',''),draft('10','1','11.50'),draft('10','1','invalid')])assert.throws(()=>applyCsvRounding(input));
  const free=applyCsvRounding(draft('0','0','0'));
  assert.equal(free.items[0].priceIncl,'0.00');assert.equal(free.shippingIncl,'0.00');
  const repeated=draft();repeated.items.push({...repeated.items[0],priceIncl:'50'});
  assert.throws(()=>applyCsvRounding(repeated),/prezzi diversi/);
});

test('modifiche ai prezzi invalidano lo stato applicato e impediscono un annullamento ambiguo',()=>{
  const result=applyCsvRounding(draft());
  result.items[0].priceIncl='219.00';
  assert.equal(hasAppliedCsvRounding(result),false);assert.throws(()=>undoCsvRounding(result),/prezzi sono cambiati/);
  assert.equal(hasAppliedCsvRounding({items:[null],rounding:{mode:'whole'}}),false);
});
