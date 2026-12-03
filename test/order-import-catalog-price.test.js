import test from 'node:test';
import assert from 'node:assert/strict';
import { readImportCatalogPrice } from '../src/orderImportCatalogPrice.js';
import { currentCatalogPrice } from '../shared/order-import-catalog-price.js';

const draft=()=>({shopId:'1',currencyId:'1',delivery:{countryId:'18',stateId:'0',postcode:'53155'}});
const item=()=>({productId:'613823',productAttributeId:'0',quantity:'1',combinationIds:[],priceIncl:'217.57'});
test('prezzo calcolato nella valuta e destinazione scelte, senza cambiare il prezzo importato',async()=>{
  const d=draft(),i=item();let calls=0;
  const client={get:async(resource,id,{params})=>{
    calls++;assert.equal(resource,'products');assert.equal(id,i.productId);
    assert.equal(params['price[console_catalog_incl][country]'],'18');assert.equal(params['price[console_catalog_incl][currency]'],'1');
    assert.equal(params['price[console_catalog_incl][use_reduction]'],'0');
    return {id,console_catalog_incl:'250.000000',console_catalog_excl:'200.000000'};
  }};
  i.catalogPrice=await readImportCatalogPrice(client,d,i);
  assert.equal(currentCatalogPrice(d,i).incl,250);assert.equal(i.priceIncl,'217.57');assert.equal(calls,1);
  for(const [object,key,value]of [[d.delivery,'countryId','8'],[d,'currencyId','2'],[i,'quantity','2'],[i,'productAttributeId','4'],[i,'productId','10']]){
    const original=object[key];object[key]=value;assert.equal(currentCatalogPrice(d,i),null);object[key]=original;
  }
});
test('risposte mancanti, prodotto errato o errori non diventano prezzi zero',async()=>{
  for(const product of [{id:'613823'},{id:'10',console_catalog_incl:'20',console_catalog_excl:'10'},{id:'613823',console_catalog_incl:'',console_catalog_excl:'0'}]){
    const d=draft(),i=item();i.catalogPrice=await readImportCatalogPrice({get:async()=>product},d,i);assert.equal(currentCatalogPrice(d,i),null);
  }
  assert.equal((await readImportCatalogPrice({get:async()=>{throw Error('offline');}},draft(),item())).status,'unknown');
});
test('combinazione obbligatoria non selezionata: non mostra il prezzo della combinazione predefinita',async()=>{
  const i={...item(),combinationIds:['4']};const client={get:async()=>{throw Error('non deve chiamare');}};
  assert.equal((await readImportCatalogPrice(client,draft(),i)).status,'unknown');
});
