import test from 'node:test';
import assert from 'node:assert/strict';
import { readImportStock } from '../src/orderImportStock.js';
import { importStockPresentation } from '../shared/order-import-stock.js';

const product=()=>({id:'10',associations:{combinations:{combination:[{id:'4'},{id:'5'}]},stock_availables:{stock_available:[{id:'90',id_product_attribute:'0'},{id:'91',id_product_attribute:'4'},{id:'92',id_product_attribute:'5'}]}}});
const record=()=>({id:'91',id_product:'10',id_product_attribute:'4',id_shop:'2',id_shop_group:'0',quantity:'6',out_of_stock:'0'});

test('legge la combinazione selezionata nello stesso contesto negozio del prodotto',async()=>{
  const calls=[];
  const client={get:async(...args)=>{calls.push(args);return record();}};
  const result=await readImportStock(client,product(),'4','2');
  assert.equal(result.status,'checked');assert.equal(result.quantity,6);
  assert.deepEqual(calls[0].slice(0,2),['stock_availables','91']);assert.equal(calls[0][2].params.id_shop,'2');
  const unselected=await readImportStock(client,product(),'0','2');
  assert.equal(unselected.status,'unknown');assert.match(unselected.message,/combinazione/);assert.equal(calls.length,1);
});

test('stock assente, ambiguo o di altro prodotto, combinazione o negozio resta non verificato',async()=>{
  for(const patch of [{id_product:'20'},{id_product_attribute:'5'},{id_shop:'3'},{quantity:''},{quantity:'NaN'},{quantity:'1.5'}]){
    const result=await readImportStock({get:async()=>({...record(),...patch})},product(),'4','2');
    assert.equal(result.status,'unknown');assert.equal(result.quantity,null);
  }
  const missing=await readImportStock({get:async()=>null},product(),'4','2');assert.equal(missing.quantity,null);
  const ambiguous=product();ambiguous.associations.stock_availables.stock_available.push({id:'93',id_product_attribute:'4'});
  const result=await readImportStock({},ambiguous,'4','2');assert.equal(result.status,'unknown');
});

test('stock condiviso accettato solo se associato al prodotto nel contesto negozio',async()=>{
  const result=await readImportStock({get:async()=>({...record(),id_shop:'0',id_shop_group:'3'})},product(),'4','2');
  assert.equal(result.quantity,6);
  const unlinked=await readImportStock({request:async()=>({prestashop:{stock_availables:{stock_available:{...record(),id_shop:'0',id_shop_group:'3'}}}})},{id:'10'},'4','2');
  assert.equal(unlinked.status,'unknown');
});

test('GET negato e timeout non vengono trasformati in scorte zero',async()=>{
  for(const status of [403,500]){
    const result=await readImportStock({get:async()=>{throw Object.assign(new Error('private response'),{status});}},product(),'4','2');
    assert.equal(result.status,'unknown');assert.equal(result.quantity,null);assert.ok(!result.message.includes('private response'));
    if(status===403)assert.match(result.message,/GET su stock_availables/);
  }
});

test('confronto usa la quantità complessiva delle righe duplicate e cambia senza nuove chiamate',()=>{
  const item={productId:'10',productAttributeId:'4',quantity:'2',active:'1',availableForOrder:'1',stockInfo:{status:'checked',productId:'10',productAttributeId:'4',shopId:'2',quantity:6,outOfStock:'0'}};
  const draft={shopId:'2',items:[item]};
  assert.equal(importStockPresentation(draft,item).kind,'available');
  draft.items.push({...item,quantity:'5'});
  assert.equal(importStockPresentation(draft,item).requested,7);assert.equal(importStockPresentation(draft,item).label,'Scorte insufficienti');
  item.stockInfo.quantity=0;assert.equal(importStockPresentation(draft,item).label,'Prodotto esaurito');
  item.stockInfo.quantity=-2;assert.equal(importStockPresentation(draft,item).quantity,-2);
  item.productAttributeId='5';assert.equal(importStockPresentation(draft,item).kind,'unknown');
  item.productAttributeId='4';draft.shopId='1';assert.equal(importStockPresentation(draft,item).kind,'unknown');
  draft.shopId='2';item.active='0';assert.equal(importStockPresentation(draft,item).label,'Prodotto non attivo');
  item.active='1';item.availableForOrder='0';assert.equal(importStockPresentation(draft,item).label,'Prodotto non ordinabile');
});
