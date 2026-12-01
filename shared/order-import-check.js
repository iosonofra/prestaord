import { importTotals } from './order-import-pricing.js';

const text=value=>String(value?.['#text']??value??'');
const array=value=>value==null?[]:Array.isArray(value)?value:[value];
const number=value=>text(value).trim()!==''&&Number.isFinite(Number(text(value)))?Number(text(value)):null;
const differs=(a,b,tolerance=0.005)=>a==null||b==null||Math.abs(a-b)>=tolerance;

// Read-only comparison: creation and monetary reconciliation are separate outcomes.
export function checkImportedAmounts(draft,order,details) {
  const expectedTotals=importTotals(draft);
  const expected={productsIncl:expectedTotals?.productsIncl??null,shippingIncl:expectedTotals?.shippingIncl??null,total:expectedTotals?.total??null};
  const actual={productsIncl:number(order.total_products_wt),shippingIncl:number(order.total_shipping_tax_incl),total:number(order.total_paid_tax_incl)};
  const grouped=new Map();
  for(const item of draft.items){const key=`${item.productId}:${item.productAttributeId}`;const previous=grouped.get(key);grouped.set(key,{...item,quantity:Number(previous?.quantity||0)+Number(item.quantity)});}
  const lines=details.map(detail=>{
    const item=grouped.get(`${text(detail.product_id)}:${text(detail.product_attribute_id)||'0'}`);
    const expectedTaxes=[...(item?.taxInfo?.taxIds||[])].sort().join(',');
    const actualTaxes=array(detail.associations?.taxes?.tax).map(tax=>text(tax.id)).sort().join(',');
    const expectedUnitIncl=item?number(item.priceIncl):null;
    const actualUnitIncl=number(detail.unit_price_tax_incl);
    const priceMismatch=!item||number(detail.product_quantity)!==item.quantity||differs(actualUnitIncl,expectedUnitIncl)||differs(number(detail.total_price_tax_incl),expectedUnitIncl*item.quantity)||differs(number(detail.unit_price_tax_excl),number(item.priceExcl),0.00001001);
    return {productId:text(detail.product_id),expectedUnitIncl,actualUnitIncl,priceMismatch,taxMismatch:actualTaxes!==expectedTaxes};
  });
  const productMismatch=details.length!==grouped.size||lines.some(line=>line.priceMismatch);
  const taxMismatch=lines.some(line=>line.taxMismatch);
  const fields=Object.keys(expected).filter(key=>differs(expected[key],actual[key]));
  return {checkedAt:new Date().toISOString(),expected,actual,fields,lines,productMismatch,taxMismatch,hasDifferences:Boolean(fields.length||productMismatch||taxMismatch)};
}
