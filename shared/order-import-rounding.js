import { applyImportedTax, importAmount, importTotals } from './order-import-pricing.js';

const snapshot=draft=>({shippingIncl:draft.shippingIncl,items:draft.items.map(item=>({productId:item.productId,productAttributeId:item.productAttributeId,quantity:item.quantity,priceIncl:item.priceIncl}))});

export function hasAppliedCsvRounding(draft) {
  if(!Array.isArray(draft?.items)||draft.items.some(item=>!item||typeof item!=='object'))return false;
  return draft?.rounding?.mode==='whole' &&
    importAmount(draft.sourceRounded)===draft.rounding.target &&
    Number.isSafeInteger(importAmount(draft.shippingIncl)) &&
    draft.items.every(item=>Number.isSafeInteger(importAmount(item.priceIncl))) &&
    JSON.stringify(snapshot(draft))===JSON.stringify(draft.rounding.applied) &&
    importTotals(draft)?.total===draft.rounding.target;
}

// Whole euro unit prices, with an integer shipping balance. Quantities remain
// unchanged and repeated products/combinations keep the same unit price.
export function applyCsvRounding(draft) {
  if(hasAppliedCsvRounding(draft))return draft;
  const target=importAmount(draft?.sourceRounded);
  if(!Number.isSafeInteger(target)||!Number.isSafeInteger(target*100)||target<0)throw new Error('Il valore Arrotondato CSV deve essere un importo intero valido.');
  if(!importTotals(draft))throw new Error('Completa quantità e prezzi prima di applicare l’arrotondamento.');
  const groups=new Map();
  for(const item of draft.items){
    const gross=importAmount(item.priceIncl);const quantity=Number(item.quantity);
    if(!Number.isSafeInteger(quantity)||quantity<1||quantity>100000||!Number.isFinite(gross))throw new Error('Quantità o prezzo non validi per l’arrotondamento.');
    const key=`${item.productId}:${item.productAttributeId}`;
    const previous=groups.get(key);
    if(previous&&previous.gross!==gross)throw new Error('Lo stesso prodotto ha prezzi diversi: uniformali prima dell’arrotondamento.');
    if(previous)previous.quantity+=quantity;
    else groups.set(key,{gross,quantity,price:gross===0?0:Math.max(1,Math.floor(gross))});
  }
  const entries=[...groups.values()];
  let products=entries.reduce((sum,item)=>sum+item.price*item.quantity,0);
  if(!Number.isSafeInteger(products)||products>target)throw new Error('Il totale Arrotondato CSV è troppo basso per prezzi unitari interi con queste quantità. Nessun prezzo è stato modificato.');
  // Prefer rounding up the largest fractional parts, without allowing the
  // shipping balance to become negative. Already-free products stay free.
  for(const item of [...entries].sort((a,b)=>(b.gross-Math.floor(b.gross))-(a.gross-Math.floor(a.gross)))) {
    if(Math.round(item.gross)>item.price && products+item.quantity<=target){item.price++;products+=item.quantity;}
  }
  const before=snapshot(draft);
  const rounded={...draft,shippingIncl:(target-products).toFixed(2),items:draft.items.map(item=>({...item,priceIncl:groups.get(`${item.productId}:${item.productAttributeId}`).price.toFixed(2)}))};
  const applied=snapshot(rounded);
  const result=applyImportedTax({...rounded,rounding:{mode:'whole',target,before,applied}});
  if(importTotals(result)?.total!==target)throw new Error('Impossibile raggiungere il totale Arrotondato CSV con questi importi.');
  return result;
}

export function undoCsvRounding(draft) {
  if(!hasAppliedCsvRounding(draft))throw new Error('I prezzi sono cambiati dopo l’arrotondamento: verifica la bozza prima di proseguire.');
  const before=draft.rounding.before;
  return applyImportedTax({...draft,rounding:null,shippingIncl:before.shippingIncl,items:draft.items.map((item,index)=>({...item,priceIncl:before.items[index].priceIncl}))});
}
