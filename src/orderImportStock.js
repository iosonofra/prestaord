import { xmlText as text } from '../shared/prestashop-xml.js';

const array=value=>value==null?[]:Array.isArray(value)?value:[value];
const id=value=>/^[1-9]\d*$/.test(text(value));

export async function readImportStock(client,product,attributeId,shopId) {
  const productId=text(product?.id);attributeId=String(attributeId||'0');
  const base={productId,productAttributeId:attributeId,shopId:String(shopId||''),checkedAt:new Date().toISOString()};
  const unknown=message=>({...base,status:'unknown',quantity:null,message});
  if(!id(productId)||!id(shopId)||!/^\d+$/.test(attributeId))return unknown('Prodotto o negozio da verificare.');
  const combinations=array(product.associations?.combinations?.combination).map(row=>text(row.id));
  if(combinations.length&&!combinations.includes(attributeId))return unknown('Seleziona una combinazione e aggiorna la disponibilità.');
  try {
    const linked=array(product.associations?.stock_availables?.stock_available).filter(row=>text(row.id_product_attribute)===attributeId);
    let rows;
    if(linked.length===1&&id(linked[0].id)) {
      const row=await client.get('stock_availables',text(linked[0].id),{params:{id_shop:String(shopId)},timeoutMs:10000});
      rows=row?[row]:[];
    }else if(linked.length>1)return unknown('Più disponibilità associate: verifica il negozio e la combinazione.');
    else {
      const result=await client.request('stock_availables',{method:'GET',params:{id_shop:String(shopId),display:'full','filter[id_product]':`[${productId}]`,'filter[id_product_attribute]':`[${attributeId}]`,'filter[id_shop]':`[${shopId}]`,limit:'0,2'},timeoutMs:10000});
      if(!Object.hasOwn(result?.prestashop||{},'stock_availables'))return unknown('Risposta disponibilità non verificabile.');
      rows=array(result.prestashop.stock_availables?.stock_available);
    }
    if(rows.length!==1)return unknown('Disponibilità univoca non trovata per questo prodotto e negozio.');
    const row=rows[0];const shared=linked.length===1&&text(row.id_shop)==='0'&&id(row.id_shop_group);
    if(text(row.id_product)!==productId||text(row.id_product_attribute)!==attributeId||(!shared&&text(row.id_shop)!==String(shopId))||!/^[-]?\d+$/.test(text(row.quantity))||!Number.isSafeInteger(Number(text(row.quantity))))return unknown('Disponibilità non coerente con prodotto, combinazione o negozio.');
    return {...base,status:'checked',quantity:Number(text(row.quantity)),outOfStock:text(row.out_of_stock)};
  }catch(error){
    return unknown([401,403].includes(error.status)?'Abilita il permesso GET su stock_availables nella chiave Webservice.':'Disponibilità non verificata: riprova con Verifica disponibilità.');
  }
}
