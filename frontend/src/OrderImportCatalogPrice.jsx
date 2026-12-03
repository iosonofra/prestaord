import React from 'react';
import { currentCatalogPrice } from '../../shared/order-import-catalog-price.js';

export default function OrderImportCatalogPrice({draft,item,currency}) {
  const info=currentCatalogPrice(draft,item);
  const money=value=>new Intl.NumberFormat('it-IT',{minimumFractionDigits:2,maximumFractionDigits:2}).format(value);
  return <div className="importCatalogPrice" aria-label="Prezzo catalogo PrestaShop">
    <div><span>Catalogo PrestaShop · unitario IVA inclusa</span><strong>{info?`${money(info.incl)} ${currency||'EUR'}`:'Da verificare'}</strong></div>
    <small>{info?`IVA esclusa: ${money(info.excl)} ${currency||'EUR'} · Destinazione e quantità selezionate, senza sconti specifici.`:'Aggiorna prezzi e disponibilità per leggere il prezzo per questa destinazione e quantità.'} Il prezzo dell’ordine resta quello inserito.</small>
  </div>;
}
