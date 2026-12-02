import { applyImportedTax } from './order-import-pricing.js';

export const IMPORT_CUSTOMER_ID = '314615';
export const IMPORT_INVOICE_ADDRESS = Object.freeze({
  id:'355199',customerId:IMPORT_CUSTOMER_ID,fullName:'SAS TSG LAB',
  address1:'8 RUE DU SENTIER',address2:'',postcode:'75002',city:'PARIS',
  countryId:'8',country:'Francia',phone:'+33632434017',
});

// Old import journals keep their original delivery=billing contract.
export const jobInvoiceAddressId = job => job.ids.invoiceAddressId || job.ids.addressId;

// The full name remains authoritative. PrestaShop requires two address fields;
// use the first word as firstname and keep the remaining words in lastname.
export function splitBeneficiaryName(value) {
  const fullName = String(value ?? '').trim().replace(/\s+/g, ' ');
  const [firstName = '', ...rest] = fullName.split(' ');
  return { fullName, firstName, lastName: rest.join(' ') };
}

export function normalizeImportDraft(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const previous = input.delivery || {};
  const fullName = String(previous.fullName ?? previous.beneficiaryName ?? [previous.firstName, previous.lastName].filter(Boolean).join(' '));
  const name = splitBeneficiaryName(fullName);
  const sameCustomer = String(input.customerId) === IMPORT_CUSTOMER_ID;
  const carrierMode = ['automatic','manual'].includes(input.carrierMode) ? input.carrierMode : input.carrierId ? 'manual' : 'automatic';
  return applyImportedTax({
    ...input,
    orderMessage: String(input.orderMessage ?? `Ordine importato da CSV${input.externalReference ? ` — Riferimento: ${input.externalReference}` : ''}`),
    customerId: IMPORT_CUSTOMER_ID,
    customerName: sameCustomer ? input.customerName || '' : '',
    customerEmail: sameCustomer ? input.customerEmail || '' : '',
    carrierMode,
    carrierId: carrierMode === 'automatic' ? '' : String(input.carrierId || ''),
    deliveryMode: 'csv',
    invoiceSameAsDelivery: false,
    invoiceAddressId: IMPORT_INVOICE_ADDRESS.id,
    deliveryAddressId: '',
    delivery: { ...previous, ...name, fullName },
    items: Array.isArray(input.items) ? input.items.map((item) => {
      if (!item || typeof item !== 'object') return item;
      const productId = String(item.identifier ?? item.productId ?? '').trim();
      const changed = productId !== String(item.productId ?? '');
      return { ...item, identifier: productId, productId, ...(changed ? {name:'',reference:'',productAttributeId:'0',stockInfo:null,active:'',availableForOrder:''} : {}) };
    }) : input.items,
  });
}

export function buildImportNotes(draft) {
  return [draft?.externalReference ? `Riferimento interno CSV: ${draft.externalReference}` : '', String(draft?.notes || '').trim()].filter(Boolean).join('\n');
}

// Known CSV country codes. Unknown codes stay unselected for manual confirmation.
export const CSV_COUNTRY_ISO2 = {
  AUT:'AT', BEL:'BE', BGR:'BG', HRV:'HR', CYP:'CY', CZE:'CZ', DNK:'DK', EST:'EE', FIN:'FI', FRA:'FR', DEU:'DE', GRC:'GR', HUN:'HU', IRL:'IE', ITA:'IT', LVA:'LV', LTU:'LT', LUX:'LU', MLT:'MT', NLD:'NL', POL:'PL', PRT:'PT', ROU:'RO', SVK:'SK', SVN:'SI', ESP:'ES', SWE:'SE', GBR:'GB', CHE:'CH', NOR:'NO', ISL:'IS', LIE:'LI', USA:'US', CAN:'CA', AUS:'AU', NZL:'NZ', JPN:'JP', CHN:'CN', IND:'IN', BRA:'BR', MEX:'MX', ZAF:'ZA', TUR:'TR', UKR:'UA', ARE:'AE', ISR:'IL', SMR:'SM', VAT:'VA', MCO:'MC', AND:'AD',
};
