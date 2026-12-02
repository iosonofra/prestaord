import React from 'react';
import { importAmount, roundMoney } from '../../shared/order-import-pricing.js';

export default function OrderImportTotals({totals,sourceAmounts,sourceTotal,sourceRounded,currency='EUR',collapseSource=false}) {
  const money=value=>Number.isFinite(value)?`${new Intl.NumberFormat('it-IT',{minimumFractionDigits:2,maximumFractionDigits:2}).format(value)} ${currency}`:'Da determinare';
  const originalTotal=importAmount(sourceTotal);
  const roundedReached=Number.isFinite(totals?.total)&&Number.isFinite(importAmount(sourceRounded))&&roundMoney(totals.total-importAmount(sourceRounded))===0;
  const difference=Number.isFinite(totals?.total)&&Number.isFinite(originalTotal)?roundMoney(totals.total-originalTotal):null;
  const sourceContent=(
      <section className="importCsvAmounts" aria-label="Valori originali CSV">
        {!collapseSource?<h3>Valori originali CSV</h3>:null}
        <p>Confronto con il file caricato, prima delle modifiche.</p>
        <dl>
          <div><dt>Prodotti IVA inclusa nel CSV</dt><dd>{Number.isFinite(sourceAmounts?.productsIncl)?money(roundMoney(sourceAmounts.productsIncl)):'Non disponibile'}</dd></div>
          <div><dt>Spedizione IVA inclusa nel CSV</dt><dd>{Number.isFinite(sourceAmounts?.shippingIncl)?money(sourceAmounts.shippingIncl):'Non disponibile'}</dd></div>
          <div><dt>Totale originale CSV</dt><dd>{Number.isFinite(originalTotal)?money(originalTotal):'Non disponibile'}</dd></div>
          <div><dt>Arrotondato CSV · {roundedReached?'totale raggiunto':'non applicato'}</dt><dd>{Number.isFinite(importAmount(sourceRounded))?money(importAmount(sourceRounded)):'Non disponibile'}</dd></div>
        </dl>
        {difference!==null?<p className="importTotalDifference"><strong>Differenza ordine − CSV: {difference>0?'+':''}{money(difference)}</strong>{difference===0?' · I totali coincidono.':' · Verrà usato il totale ordine.'}</p>:null}
      </section>
  );
  return <div className="importTotals">
    <div className={`importTotalsColumns ${collapseSource?'isCompact':''}`}>
      <section className="importOrderAmounts" aria-label="Importi ordine IVA inclusa">
        <h3>Importi ordine IVA inclusa</h3>
        <dl>
          <div><dt>Prodotti IVA inclusa · tutte le quantità</dt><dd>{money(totals?.productsIncl)}</dd></div>
          <div><dt>Spedizione IVA inclusa</dt><dd>{money(totals?.shippingIncl)}</dd></div>
          <div className="importGrandTotal"><dt>Totale ordine IVA inclusa</dt><dd>{money(totals?.total)}</dd></div>
        </dl>
      </section>
      {!collapseSource?sourceContent:null}
    </div>
    {collapseSource?<details className="importCsvComparison"><summary>Confronta con il CSV originale{difference!==null&&difference!==0?` · differenza ${difference>0?'+':''}${money(difference)}`:''}</summary>{sourceContent}</details>:null}
    <details className="importTaxDetails"><summary>Imponibile e IVA destinazione</summary>
      <dl>
        <div><dt>Imponibile prodotti</dt><dd>{money(totals?.productsExcl)}</dd></div>
        <div><dt>Imponibile spedizione</dt><dd>{money(totals?.shippingExcl)}</dd></div>
        <div><dt>Imponibile prodotti e spedizione</dt><dd>{money(totals?.totalExcl)}</dd></div>
        <div><dt>IVA destinazione</dt><dd>{money(totals?.totalTax)}</dd></div>
      </dl>
      {totals&&!totals.taxComplete?<p>I prezzi IVA inclusa sono quelli indicati sopra. Il dettaglio fiscale sarà completo quando saranno verificate tutte le aliquote; con il corriere automatico, l’IVA della spedizione viene determinata alla creazione.</p>:null}
    </details>
  </div>;
}
