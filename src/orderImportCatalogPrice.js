import { xmlText } from '../shared/prestashop-xml.js';
import { catalogPriceContext } from '../shared/order-import-catalog-price.js';

// GET only. Keep the comparison separate from the authoritative CSV prices.
export async function readImportCatalogPrice(client,draft,item) {
  const base={contextKey:catalogPriceContext(draft,item),checkedAt:new Date().toISOString(),status:'unknown'};
  const validId=value=>/^[1-9]\d*$/.test(String(value||''));
  if(![draft.shopId,draft.currencyId,draft.delivery?.countryId,item.productId,item.quantity].every(validId)||!/^\d+$/.test(String(item.productAttributeId||'0')))return base;
  const combinations=item.combinationIds||[];
  if(combinations.length&&!combinations.includes(String(item.productAttributeId)))return base;
  if(!combinations.length&&String(item.productAttributeId||'0')!=='0')return base;
  const params={id_shop:String(draft.shopId)};
  for(const [alias,useTax]of [['console_catalog_incl','1'],['console_catalog_excl','0']]){
    const options={country:draft.delivery.countryId,state:draft.delivery.stateId||'0',postcode:draft.delivery.postcode||'',currency:draft.currencyId,group:'0',quantity:item.quantity,product_attribute:item.productAttributeId||'0',decimals:'6',use_tax:useTax,use_reduction:'0',only_reduction:'0',use_ecotax:'1'};
    for(const [key,value]of Object.entries(options))params[`price[${alias}][${key}]`]=String(value);
  }
  try {
    const product=await client.get('products',item.productId,{params,timeoutMs:10000});
    const value=field=>{const text=xmlText(product?.[field]);return /^\d+(?:\.\d+)?$/.test(text)?Number(text):NaN;};
    const incl=value('console_catalog_incl'),excl=value('console_catalog_excl');
    if(xmlText(product?.id)!==String(item.productId)||![incl,excl].every(Number.isFinite))return base;
    return {...base,status:'checked',incl,excl};
  }catch{return base;}
}
