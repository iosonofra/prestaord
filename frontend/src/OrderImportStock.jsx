import React from 'react';
import { CheckCircle2, CircleAlert } from 'lucide-react';
import { importStockPresentation } from '../../shared/order-import-stock.js';

export default function OrderImportStock({draft,item}) {
  const stock=importStockPresentation(draft,item);
  const Icon=stock.kind==='available'?CheckCircle2:CircleAlert;
  const number=value=>Number.isFinite(value)?new Intl.NumberFormat('it-IT').format(value):'Da verificare';
  const date=stock.checkedAt?new Date(stock.checkedAt):null;
  return <div className={`importStock is-${stock.kind}`} aria-label="Disponibilità prodotto">
    <div className="importStockStatus"><Icon className="icon" aria-hidden="true"/><strong>{stock.label}</strong></div>
    <dl><div><dt>Quantità disponibile</dt><dd>{number(stock.quantity)}</dd></div><div><dt>Richiesta nell’ordine</dt><dd>{number(stock.requested)}</dd></div></dl>
    {stock.message?<p>{stock.message}</p>:null}
    {date&&Number.isFinite(date.getTime())?<small>{stock.quantity==null?'Ultimo tentativo alle':'Verificato su PrestaShop alle'} {date.toLocaleTimeString('it-IT')}</small>:null}
  </div>;
}
