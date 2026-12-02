import React from 'react';
import { ArrowLeft, ShoppingCart, ClipboardCheck } from 'lucide-react';
import { importAmount } from '../../shared/order-import-pricing.js';
import OrderImportTotals from './OrderImportTotals.jsx';
import { IMPORT_INVOICE_ADDRESS } from '../../shared/order-import-model.js';

export default function OrderImportConfirmation({draft,totals,validation,options,price,currency,confirmed,onConfirm,onEdit,onCreate,onRecheck,busy,expired}) {
  const stateName=options.order_states.find(option=>option.id===draft.orderStateId)?.name||`Stato ${draft.orderStateId}`;
  const country=options.countries.find(option=>option.id===draft.delivery.countryId)?.name||draft.delivery.countryAlpha3;
  return <>
    <div><h2>Conferma l’ordine</h2><p>Controlla destinatario, articoli e totale. L’ordine verrà creato solo dopo la tua conferma.</p></div>
    <div className="importConfirmationSummary">
      <section><h3>Consegna</h3><p><strong>{draft.delivery.fullName}</strong><br/>{[draft.delivery.address1,draft.delivery.address2].filter(Boolean).join(' · ')}<br/>{draft.delivery.postcode} {draft.delivery.city} · {country}</p></section>
      <section><h3>Fatturazione</h3><p><strong>{IMPORT_INVOICE_ADDRESS.fullName}</strong><br/>{IMPORT_INVOICE_ADDRESS.address1}<br/>{IMPORT_INVOICE_ADDRESS.postcode} {IMPORT_INVOICE_ADDRESS.city} · {IMPORT_INVOICE_ADDRESS.country}<br/>{IMPORT_INVOICE_ADDRESS.phone}</p></section>
      <section><h3>Intestazione ordine</h3><p>Cliente: {draft.customerName||'Cliente importazioni'} · ID {draft.customerId}<br/>Stato finale: <strong>{stateName}</strong><br/>Corriere: {draft.carrierMode==='automatic'?'Assegnato da PrestaShop':options.carriers.find(option=>option.id===draft.carrierId)?.name||draft.carrierId}</p></section>
    </div>
    <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}><strong>Messaggio ordine:</strong> {draft.orderMessage || 'Nessun messaggio'}</p>
    {draft.rounding?.mode==='whole'?<p>Arrotondamento CSV applicato: prodotti e spedizione IVA inclusa con importi interi.</p>:null}
    <ul className="importConfirmationItems">{draft.items.map((row,index)=><li key={index}><span><strong>{row.name||`Prodotto ${row.productId}`}</strong><small>{row.quantity} × {price(importAmount(row.priceIncl))} IVA inclusa</small></span><strong>{price(importAmount(row.priceIncl)*Number(row.quantity))}</strong></li>)}</ul>
    <OrderImportTotals totals={totals} sourceAmounts={draft.sourceAmounts} sourceTotal={draft.sourceTotal} sourceRounded={draft.sourceRounded} currency={currency} collapseSource/>
    <p className="importPaymentNotice">Alla creazione PrestaShop registra il pagamento e può inviare notifiche iniziali. Al termine viene applicato lo stato <strong>{stateName}</strong>.</p>
    <p className="importPaymentNotice">Il flusso riallinea gli importi tramite Webservice. Se corregge i prezzi delle righe, la ricevuta segnalerà che il dettaglio fiscale interno non è stato ricalcolato.</p>
    {expired?<div className="alert alert-warning" role="alert"><strong>Verifica scaduta</strong><p>Ripeti il controllo dei dati prima di creare l’ordine.</p></div>:<label className="importConfirm"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event=>onConfirm(event.target.checked)}/>Confermo i dati e il totale ordine di {price(totals?.total)}.</label>}
    <div className="importActions"><button type="button" className="btn" disabled={busy} onClick={onEdit}><ArrowLeft className="icon"/>Modifica dati</button>{expired?<button type="button" className="btn btn-primary" disabled={busy} onClick={onRecheck}><ClipboardCheck className="icon"/>Ripeti verifica</button>:<button type="button" className="btn btn-primary" disabled={busy||!confirmed} onClick={onCreate}><ShoppingCart className="icon"/>Conferma e crea ordine</button>}</div>
    <details className="importTechnicalDetails"><summary>Dettagli della verifica</summary><p>Riferimento interno CSV: {draft.externalReference}. Verifica valida fino alle {new Date(validation.expiresAt).toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit'})}.</p><ul>{validation.warnings?.map((warning,index)=><li key={index}>{warning}</li>)}</ul></details>
  </>;
}
