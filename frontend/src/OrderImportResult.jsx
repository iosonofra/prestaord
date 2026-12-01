import React from 'react';
import { CheckCircle2, LoaderCircle, CircleAlert, Plus, FolderOpen, RotateCcw } from 'lucide-react';
import { importResultPresentation } from './order-import-presentation.js';
import OrderImportTotals from './OrderImportTotals.jsx';
import OrderImportCsvPreview from './OrderImportCsvPreview.jsx';

export default function OrderImportResult({job,creating,busy,confirmed,onConfirm,onRecover,onNew,onRegistry,onReset,onRefresh,stateLabel,price,draft,currency='EUR'}) {
  const view=importResultPresentation(job,creating);
  const Icon=view.kind==='success'?CheckCircle2:view.kind==='progress'?LoaderCircle:CircleAlert;
  const totals=job?.totals;
  const canRecover=view.kind==='recovery'||(view.kind==='amounts'&&view.canRecover);
  return <>
    <div className={`importOutcomeHeader is-${view.kind}`}><Icon className={creating?'icon importSpinner':'icon'} aria-hidden="true"/><div><h2>{view.title}</h2><p>{view.description}</p></div></div>
    {creating?<div role="status" className="importProgress"><strong>{view.phase}…</strong>{job?.orderId?<p>Ordine {job.reference||job.orderId} registrato. Completiamo le verifiche.</p>:null}</div>:null}
    {job?.orderId?<dl className="importReceipt">
      <div><dt>{view.kind==='missing'?'Riferimento precedente':'Riferimento PrestaShop'}</dt><dd>{job.reference||'Da verificare'}</dd></div>
      <div><dt>{view.kind==='missing'?'ID ordine precedente':'ID ordine'}</dt><dd>{job.orderId}</dd></div>
      {(view.kind==='success'||view.kind==='amounts')&&job.currentStateId?<div><dt>Stato ordine</dt><dd>{stateLabel(job.currentStateId)}</dd></div>:null}
      {draft?.delivery?.fullName||job.summary?.recipient?<div><dt>Destinatario</dt><dd>{job.summary?.recipient||draft?.delivery?.fullName}</dd></div>:null}
    </dl>:null}
    {view.kind==='success'?<>
      <dl className="importReceipt importReceiptAmounts">
        <div><dt>Prodotti IVA inclusa</dt><dd>{price(totals?.productsIncl)}</dd></div>
        <div><dt>Spedizione IVA inclusa</dt><dd>{price(totals?.shippingIncl)}</dd></div>
        <div className="importGrandTotal"><dt>Totale ordine IVA inclusa</dt><dd>{price(totals?.total??job.total)}</dd></div>
        {job.reconciliation?.payment?.verified?<div><dt>Pagamento registrato</dt><dd>{price(job.reconciliation.payment.amount)}</dd></div>:null}
      </dl>
      {view.fiscalNotice?<p className="alert alert-warning">{view.fiscalNotice}</p>:null}
      <div className="importActions"><button type="button" className="btn btn-primary" onClick={onNew} disabled={busy}><Plus className="icon"/>Importa un altro CSV</button><button type="button" className="btn" onClick={onRegistry} disabled={busy}><FolderOpen className="icon"/>Vai al registro</button></div>
    </>:null}
    {view.kind==='missing'||view.kind==='unverified'?<>
      {job.orderPresence?.canReset?<>
        <p>Puoi sbloccare il riferimento CSV e ripetere l’importazione. Lo storico verrà conservato; questo passaggio non crea un ordine.</p>
        <label className="importConfirm"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event=>onConfirm(event.target.checked)}/>Confermo lo sblocco del riferimento CSV per una nuova importazione.</label>
        <div className="importActions"><button type="button" className="btn btn-primary" disabled={busy||!confirmed} onClick={onReset}><RotateCcw className="icon"/>Sblocca riferimento CSV</button><button type="button" className="btn" disabled={busy} onClick={onRegistry}><FolderOpen className="icon"/>Vai al registro</button></div>
      </>:<div className="importActions"><button type="button" className="btn" disabled={busy} onClick={onRefresh}><RotateCcw className="icon"/>Ricontrolla PrestaShop</button><button type="button" className="btn" disabled={busy} onClick={onRegistry}><FolderOpen className="icon"/>Vai al registro</button></div>}
    </>:null}
    {view.kind==='amounts'?<>
      <table className="importAmountTable"><caption>Confronto importi IVA inclusa</caption><thead><tr><th scope="col">Voce</th><th scope="col">Richiesto</th><th scope="col">Su PrestaShop</th></tr></thead><tbody>{[['productsIncl','Prodotti'],['shippingIncl','Spedizione'],['total','Totale']].map(([key,label])=><tr key={key}><th scope="row">{label}</th><td>{price(job.amountCheck.expected[key])}</td><td>{price(job.amountCheck.actual[key])}</td></tr>)}</tbody></table>
      {!view.canRecover?<><p>Le righe prodotto richiedono una verifica prima di proseguire. Il pulsante qui sotto rilegge l’ordine senza modificarlo.</p><div className="importActions"><button type="button" className="btn btn-primary" disabled={busy} onClick={onRefresh}><RotateCcw className="icon"/>Ricontrolla importi</button><button type="button" className="btn" disabled={busy} onClick={onRegistry}><FolderOpen className="icon"/>Vai al registro</button></div></>:<p>Completa l’importazione per allineare prezzi prodotto, spedizione, pagamento e totale agli importi richiesti.</p>}
    </>:null}
    {canRecover?<>
      {job.message?.startsWith('Abilita ')?<div className="alert alert-warning" role="alert">{job.message}</div>:null}
      {job.amountCheck?.productMismatch?<p>Il riallineamento dei prezzi via Webservice non rigenera il dettaglio fiscale interno.</p>:null}
      {job?.orderRetry?.canRetry?<p>È disponibile un nuovo tentativo con il modulo di pagamento corretto. Verranno riutilizzati carrello, indirizzo e prezzi esistenti, dopo un controllo sugli ordini già presenti.</p>:null}
      <label className="importConfirm"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event=>onConfirm(event.target.checked)}/>{job?.orderRetry?.canRetry?'Confermo un nuovo tentativo di creazione sullo stesso carrello.':'Confermo il recupero di questa importazione.'}</label>
      <div className="importActions"><button type="button" className="btn btn-primary" disabled={busy||!confirmed} onClick={()=>onRecover(Boolean(job?.orderRetry?.canRetry))}><RotateCcw className="icon"/>{job?.orderRetry?.canRetry?'Ritenta con modulo corretto':job?.orderId?'Completa importazione':'Verifica e recupera'}</button><button type="button" className="btn" disabled={busy} onClick={onRegistry}><FolderOpen className="icon"/>Vai al registro</button></div>
      <p className="importRecoveryExit">Puoi lasciare questo tentativo nel registro e <button type="button" className="importTextButton" disabled={busy} onClick={onNew}>importare un altro CSV</button>.</p>
    </>:null}
    {!creating&&job?<details className="importTechnicalDetails"><summary>Dettagli importazione{job.lastFailure&&view.kind==='recovery'?' ed errore PrestaShop':''}</summary>
      <p>Riferimento CSV: <strong>{job.externalReference}</strong>{job.cartId?` · Carrello ${job.cartId}`:''}</p>
      {view.kind==='recovery'||view.kind==='amounts'?<p>{job.message}</p>:null}
      {job.lastFailure&&view.kind==='recovery'?<div className="alert alert-error"><strong>Risposta PrestaShop{job.lastFailure.httpStatus?` · HTTP ${job.lastFailure.httpStatus}`:''}</strong><p>{job.lastFailure.message}</p></div>:null}
      {job.orderRetry?.canRetry?<p>Modulo precedente: {job.orderRetry.previousModule}. Modulo proposto: {job.orderRetry.paymentModule}.</p>:null}
      {job.warnings?.length?<ul>{job.warnings.map((warning,index)=><li key={index}>{warning}</li>)}</ul>:null}
      <OrderImportTotals totals={totals} sourceAmounts={job.sourceAmounts} sourceTotal={job.sourceTotal} sourceRounded={job.sourceRounded} currency={currency}/>
      <OrderImportCsvPreview source={job.sourceCsv||draft?.sourceCsv} fileName={job.fileName||draft?.fileName}/>
    </details>:null}
  </>;
}
