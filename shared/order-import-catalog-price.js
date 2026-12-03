export function catalogPriceContext(draft,item) {
  return JSON.stringify([draft?.shopId,draft?.currencyId,draft?.delivery?.countryId,draft?.delivery?.stateId||'0',draft?.delivery?.postcode||'',item?.productId,item?.productAttributeId||'0',item?.quantity].map(value=>String(value??'')));
}

export function currentCatalogPrice(draft,item) {
  const info=item?.catalogPrice;
  return info?.status==='checked'&&info.contextKey===catalogPriceContext(draft,item)&&Number.isFinite(info.incl)&&info.incl>=0?info:null;
}
