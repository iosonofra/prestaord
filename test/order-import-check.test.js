import assert from 'node:assert/strict';
import test from 'node:test';
import { checkImportedAmounts } from '../shared/order-import-check.js';
import { importResultPresentation } from '../frontend/src/order-import-presentation.js';
import { taxContextKey } from '../shared/order-import-pricing.js';

const draft={customerId:'314615',delivery:{countryId:'8',stateId:'0',postcode:'92100'},carrierMode:'automatic',shippingIncl:'67.87',items:[]};
draft.items=[{productId:'612930',productAttributeId:'0',quantity:'1',priceIncl:'436.73',priceExcl:'363.941667',taxInfo:{status:'resolved',productId:'612930',rate:20,taxIds:['4'],contextKey:taxContextKey(draft)}}];
const order={total_products_wt:'444.010000',total_shipping_tax_incl:'82.800000',total_paid_tax_incl:'526.810000'};
const detail={product_id:{'#text':'612930'},product_attribute_id:{'#text':'0'},product_quantity:'1',unit_price_tax_excl:'370.007361',unit_price_tax_incl:'444.008834',total_price_tax_incl:'444.010000',associations:{taxes:{tax:{id:'4'}}}};

test('caso 225790: segnala i prezzi differenti senza attribuire l’errore all’ID IVA corretto',()=>{
  const check=checkImportedAmounts(draft,order,[detail]);
  assert.deepEqual(check.expected,{productsIncl:436.73,shippingIncl:67.87,total:504.6});
  assert.deepEqual(check.actual,{productsIncl:444.01,shippingIncl:82.8,total:526.81});
  assert.equal(check.productMismatch,true);assert.equal(check.taxMismatch,false);
  const view=importResultPresentation({orderId:'225790',status:'needs_recovery',amountCheck:check});
  assert.equal(view.kind,'amounts');assert.equal(view.canRecover,false);assert.match(view.title,/Ordine creato/);
});
test('spedizione e totale nativi differenti restano recuperabili quando i prezzi prodotto coincidono',()=>{
  const check=checkImportedAmounts(draft,{...order,total_products_wt:'436.730000'},[{...detail,unit_price_tax_excl:'363.941667',unit_price_tax_incl:'436.730000',total_price_tax_incl:'436.730000'}]);
  assert.equal(check.productMismatch,false);assert.equal(check.taxMismatch,false);
  assert.equal(importResultPresentation({orderId:'123',status:'needs_recovery',amountCheck:check}).canRecover,true);
});
test('importi corretti non generano un avviso e un totale mancante non viene trattato come zero',()=>{
  const correct={...detail,unit_price_tax_excl:'363.941667',unit_price_tax_incl:'436.730000',total_price_tax_incl:'436.730000'};
  assert.equal(checkImportedAmounts(draft,{total_products_wt:'436.73',total_shipping_tax_incl:'67.87',total_paid_tax_incl:'504.60'},[correct]).hasDifferences,false);
  assert.equal(checkImportedAmounts(draft,{...order,total_products_wt:''},[correct]).actual.productsIncl,null);
});
