import { IMPORT_INVOICE_ADDRESS as expected } from '../shared/order-import-model.js';
import { xmlText as text } from '../shared/prestashop-xml.js';

const normalized=value=>text(value).trim().replace(/\s+/g,' ').toUpperCase();
const digits=value=>text(value).replace(/\D/g,'');

// Only reads the pre-existing address. Never creates or updates billing data.
export async function verifyImportInvoiceAddress(client) {
  const address=await client.get('addresses',expected.id);
  const fullName=[text(address?.firstname),text(address?.lastname)].filter(Boolean).join(' ');
  if(!address||text(address.id)!==expected.id||text(address.id_customer)!==expected.customerId||text(address.deleted)!=='0'||
    normalized(fullName)!==normalized(expected.fullName)||normalized(address.address1)!==normalized(expected.address1)||
    normalized(address.address2)!==normalized(expected.address2)||normalized(address.postcode)!==expected.postcode||
    normalized(address.city)!==expected.city||text(address.id_country)!==expected.countryId||
    digits(text(address.phone_mobile)||text(address.phone))!==digits(expected.phone)) {
    throw Object.assign(new Error(`Indirizzo di fatturazione ${expected.id} non disponibile o diverso da SAS TSG LAB, 8 RUE DU SENTIER, 75002 PARIS. Verifica l’indirizzo su PrestaShop.`),{statusCode:409});
  }
  const country=await client.get('countries',expected.countryId);
  if(text(country?.id)!==expected.countryId||text(country?.iso_code)!=='FR'||text(country?.active)!=='1') {
    throw Object.assign(new Error('Paese dell’indirizzo di fatturazione non disponibile: verifica Francia su PrestaShop.'),{statusCode:409});
  }
  return {...expected};
}
