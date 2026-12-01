// Pure pricing rules shared by the draft editor and server. No shop writes.
export function taxContextKey(draft) {
  return JSON.stringify([String(draft?.customerId || ''),String(draft?.delivery?.countryId || ''),String(draft?.delivery?.stateId || '0'),String(draft?.delivery?.postcode || '').trim().toUpperCase()]);
}

export function itemTaxRate(draft, item) {
  const info=item?.taxInfo;
  return info?.status==='resolved' && info.contextKey===taxContextKey(draft) && String(info.productId)===String(item.productId) && Number.isFinite(info.rate) && info.rate>=0 ? info.rate : null;
}

export function shippingTaxRate(draft) {
  const info=draft?.shippingTaxInfo;
  return draft?.carrierMode==='manual' && info?.status==='resolved' && info.contextKey===taxContextKey(draft) && String(info.carrierId)===String(draft.carrierId) && Number.isFinite(info.rate) && info.rate>=0 ? info.rate : null;
}

export function importAmount(value) {
  const text = String(value ?? '').trim();
  return /^\d+(?:[.,]\d{1,6})?$/.test(text) ? Number(text.replace(',', '.')) : NaN;
}

export const roundMoney = (value) => Math.round((value + Number.EPSILON) * 100) / 100;

export function netFromGross(value, rate) {
  const gross = importAmount(value);
  // Keep six decimals for unit amounts: rounding to cents before multiplication
  // would change the implied gross price when several units are ordered.
  return Number.isFinite(gross) && Number.isFinite(rate) && rate>=0 ? (Math.round((gross / (1+rate/100) + Number.EPSILON) * 1e6) / 1e6).toFixed(6) : '';
}

export function applyImportedTax(draft) {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return draft;
  return {
    ...draft,
    taxMode: 'destination',
    taxRate: null,
    shippingTaxRate: shippingTaxRate(draft),
    shippingExcl: importAmount(draft.shippingIncl)===0?'0.000000':netFromGross(draft.shippingIncl,shippingTaxRate(draft)),
    items: Array.isArray(draft.items) ? draft.items.map((item) => item && typeof item === 'object' ? {...item, taxRate:itemTaxRate(draft,item), priceExcl: netFromGross(item.priceIncl,itemTaxRate(draft,item))} : item) : draft.items,
  };
}

export function importTotals(draft) {
  if (!Array.isArray(draft?.items) || !draft.items.length) return null;
  let productsIncl = 0; let productsExcl = 0; let productsTaxComplete=true;
  for (const item of draft.items) {
    if (!item || !/^[1-9]\d*$/.test(String(item.quantity))) return null;
    const gross = importAmount(item.priceIncl); const net = importAmount(netFromGross(item.priceIncl,itemTaxRate(draft,item)));
    if (!Number.isFinite(gross)) return null;
    if (!Number.isFinite(net))productsTaxComplete=false;
    productsIncl += gross * Number(item.quantity);
    if(Number.isFinite(net))productsExcl += net * Number(item.quantity);
  }
  const shippingIncl = importAmount(draft.shippingIncl);
  const shippingExcl = shippingIncl===0?0:importAmount(netFromGross(draft.shippingIncl,shippingTaxRate(draft)));
  if (!Number.isFinite(shippingIncl) || !Number.isFinite(productsIncl + productsExcl)) return null;
  const total = roundMoney(productsIncl + shippingIncl);
  const taxComplete=productsTaxComplete&&Number.isFinite(shippingExcl);
  const totalExcl = taxComplete?roundMoney(roundMoney(productsExcl) + roundMoney(shippingExcl)):null;
  return { productsIncl: roundMoney(productsIncl), productsExcl: productsTaxComplete?roundMoney(productsExcl):null, shippingIncl, shippingExcl:Number.isFinite(shippingExcl)?shippingExcl:null, total, totalExcl, totalTax:taxComplete?roundMoney(total-totalExcl):null, taxComplete };
}
