export function importStockPresentation(draft,item) {
  const stock=item?.stockInfo;
  const requested=(draft?.items||[]).filter(row=>row?.productId===item?.productId&&String(row.productAttributeId||'0')===String(item?.productAttributeId||'0')).reduce((sum,row)=>sum+Number(row.quantity),0);
  const current=stock&&String(stock.productId)===String(item.productId)&&String(stock.productAttributeId)===String(item.productAttributeId||'0')&&String(stock.shopId)===String(draft.shopId);
  const verified=current&&stock.status==='checked'&&Number.isSafeInteger(stock.quantity);
  const base={quantity:verified?stock.quantity:null,requested,checkedAt:current?stock.checkedAt:null};
  if(item?.active==='0')return {...base,kind:'warning',label:'Prodotto non attivo',message:'Verifica il prodotto su PrestaShop.'};
  if(item?.availableForOrder==='0')return {...base,kind:'warning',label:'Prodotto non ordinabile',message:'Il prodotto non è abilitato agli ordini su PrestaShop.'};
  if(!verified)return {...base,kind:'unknown',label:'Disponibilità non verificata',message:current?stock.message:'Aggiorna la verifica per questo prodotto e combinazione.'};
  if(!Number.isSafeInteger(requested)||requested<=0)return {...base,kind:'unknown',label:'Quantità da verificare',message:'Inserisci una quantità intera maggiore di zero.'};
  if(stock.quantity>=requested)return {...base,kind:'available',label:'Prodotto disponibile',message:''};
  return {...base,kind:'warning',label:stock.quantity<=0?'Prodotto esaurito':'Scorte insufficienti',message:stock.outOfStock==='1'?'PrestaShop consente ordini anche senza scorte.':'La possibilità di ordinare dipende dalle impostazioni di PrestaShop.'};
}
