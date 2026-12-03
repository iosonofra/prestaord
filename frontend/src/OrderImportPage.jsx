import React, { useEffect, useRef, useState } from 'react';
import { Upload, Save, ClipboardCheck, RefreshCw, FileSpreadsheet, RotateCcw, Trash2, FolderOpen } from 'lucide-react';
import { importTotals } from '../../shared/order-import-pricing.js';
import { applyCsvRounding, undoCsvRounding, hasAppliedCsvRounding } from '../../shared/order-import-rounding.js';
import { normalizeImportDraft, IMPORT_CUSTOMER_ID, IMPORT_INVOICE_ADDRESS, buildImportNotes } from '../../shared/order-import-model.js';

import OrderImportTotals from './OrderImportTotals.jsx';
import OrderImportCsvPreview from './OrderImportCsvPreview.jsx';
import OrderImportConfirmation from './OrderImportConfirmation.jsx';
import OrderImportResult from './OrderImportResult.jsx';
import OrderImportStock from './OrderImportStock.jsx';
import OrderImportCatalogPrice from './OrderImportCatalogPrice.jsx';

const emptyOptions = { countries: [], states: [], currencies: [], languages: [], carriers: [], order_states: [] };
function Input({ label, value, onChange, ...props }) {
  return <label className="field"><span>{label}</span><input value={value ?? ''} onChange={onChange ? (e) => onChange(e.target.value) : undefined} {...props} /></label>;
}
function Select({ label, value, onChange, options, ...props }) {
  return <label className="field"><span>{label}</span><select value={value || ''} onChange={(e) => onChange(e.target.value)} {...props}><option value="">Seleziona…</option>{options.map((o) => <option key={o.id} value={o.id}>{o.name || o.alias || o.id}{o.isoCode ? ` · ${o.isoCode}` : ''}</option>)}</select></label>;
}
function Button({ icon: Icon, children, ...props }) {
  return <button className="btn" type="button" {...props}><Icon className="icon" aria-hidden="true" />{children}</button>;
}

export default function OrderImportPage({ request }) {
  const [section,setSection]=useState('upload');
  const [draft, setDraft] = useState(null);
  const [drafts, setDrafts] = useState([]);
  const [options, setOptions] = useState(emptyOptions);
  const [permissions, setPermissions] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [validation, setValidation] = useState(null);
  const [importJob,setImportJob]=useState(null);
  const [importJobs,setImportJobs]=useState([]);
  const [showRemoved,setShowRemoved]=useState(false);
  const [confirmed,setConfirmed]=useState(false);
  const [creating,setCreating]=useState(false);
  const [reviewing,setReviewing]=useState(false);
  const [jobSection,setJobSection]=useState('upload');
  const [now,setNow]=useState(Date.now());
  const resultRef=useRef(null);
  const reviewRef=useRef(null);
  const editorRef=useRef(null);
  const stickyEndRef=useRef(null);
  const [actionsDocked,setActionsDocked]=useState(false);
  const [dragging, setDragging] = useState(false);
  const [dirty, setDirty] = useState(false);
  const fileInput = useRef(null);
  const dragDepth=useRef(0);
  // Keep the current authenticated request without retriggering setup on every App render.
  const api = useRef(request); api.current = request;

  async function run(action) {
    setBusy(true); setError(''); setMessage('');
    try { await action(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  async function refresh() {
    const results = await Promise.allSettled([
      api.current('/api/order-import/options'), api.current('/api/order-import/permissions'), api.current('/api/order-import/drafts'),api.current('/api/order-import/jobs?includeRemoved=true'),
    ]);
    if (results[0].status === 'fulfilled') setOptions(results[0].value);
    if (results[1].status === 'fulfilled') setPermissions(results[1].value);
    if (results[2].status === 'fulfilled') setDrafts(results[2].value.drafts);
    if (results[3].status === 'fulfilled') setImportJobs(results[3].value.jobs);
    const failures = results.filter((r) => r.status === 'rejected');
    if (failures.length) throw new Error(failures.map((r) => r.reason.message).join(' '));
  }
  useEffect(() => { run(refresh); }, []);
  useEffect(()=>{
    const end=stickyEndRef.current;
    if(!end||section!=='upload'||reviewing||creating||importJob||typeof IntersectionObserver==='undefined'){setActionsDocked(false);return;}
    const observer=new IntersectionObserver(([entry])=>setActionsDocked(!entry.isIntersecting),{threshold:1});
    observer.observe(end);
    return ()=>observer.disconnect();
  },[Boolean(draft),section,reviewing,creating,importJob?.id]);
  useEffect(()=>{
    const preventFileNavigation=event=>{if(Array.from(event.dataTransfer?.types||[]).includes('Files'))event.preventDefault();};
    const resetDrag=()=>{dragDepth.current=0;setDragging(false);};
    window.addEventListener('dragover',preventFileNavigation);
    window.addEventListener('drop',preventFileNavigation);
    window.addEventListener('dragend',resetDrag);
    window.addEventListener('drop',resetDrag);
    return ()=>{window.removeEventListener('dragover',preventFileNavigation);window.removeEventListener('drop',preventFileNavigation);window.removeEventListener('dragend',resetDrag);window.removeEventListener('drop',resetDrag);};
  },[]);
  useEffect(() => {
    if (!dirty) return;
    const guard = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty]);
  useEffect(()=>{
    if((creating||importJob)&&resultRef.current){resultRef.current.focus({preventScroll:true});resultRef.current.scrollIntoView({block:'start'});}
  },[creating,importJob?.id,importJob?.status,section]);
  useEffect(()=>{
    if(reviewing&&reviewRef.current){reviewRef.current.focus({preventScroll:true});reviewRef.current.scrollIntoView({block:'start'});}
    else if(editorRef.current){editorRef.current.focus({preventScroll:true});editorRef.current.scrollIntoView({block:'start'});}
  },[reviewing]);
  useEffect(()=>{
    if(!reviewing)return;
    setNow(Date.now());const timer=setInterval(()=>setNow(Date.now()),1000);return ()=>clearInterval(timer);
  },[reviewing]);
  useEffect(()=>{
    const jobId=importJob?.id||validation?.jobId;
    if(!creating||!jobId)return;
    let active=true;
    const timer=setInterval(()=>api.current(`/api/order-import/jobs/${jobId}`).then(result=>{if(active)setImportJob(result.job);}).catch(()=>{}),2000);
    return ()=>{active=false;clearInterval(timer);};
  },[creating,importJob?.id,validation?.jobId]);

  function update(patch) { setDraft((d) => normalizeImportDraft({...d,...patch,...(!Object.hasOwn(patch,'rounding')&&(Object.hasOwn(patch,'items')||Object.hasOwn(patch,'shippingIncl'))?{rounding:null}:{})})); setValidation(null);setReviewing(false); setConfirmed(false); setDirty(true); setMessage(''); }
  function roundCsv(undo=false) {
    try {update(undo?undoCsvRounding(draft):applyCsvRounding(draft));setError('');}
    catch(error){setError(error.message);}
  }
  function delivery(key, value) { update({delivery:{...draft.delivery,[key]:value,...(key === 'countryId' ? {stateId:''} : {})}}); }
  function item(index, patch) { update({items:draft.items.map((row,i)=>i===index?{...row,...patch}:row)}); }
  function canReplace() { return !dirty || window.confirm('Ci sono modifiche non salvate. Vuoi sostituire la bozza aperta?'); }
  async function loadFile(file) {
    if (!file || !canReplace()) return;
    await run(async () => {
      if (!/\.csv$/i.test(file.name) || file.size > 5 * 1024 * 1024) throw new Error('Seleziona un file CSV di massimo 5 MB.');
      const result = await api.current('/api/order-import/parse',{method:'POST',body:JSON.stringify({fileName:file.name,content:await file.text()})});
      setDraft(result.draft); setValidation(null);setReviewing(false);setImportJob(null);setConfirmed(false); setDirty(true);
      setMessage('CSV caricato. Controlla i dati e prosegui alla conferma.');
    });
  }
  function dropCsv(event) {
    event.preventDefault();event.stopPropagation();dragDepth.current=0;setDragging(false);
    if(busy)return;
    const files=Array.from(event.dataTransfer?.files||[]);
    if(files.length!==1){setError('Trascina un solo file CSV per volta.');return;}
    void loadFile(files[0]);
  }
  async function openDraft(draftId) {
    if (!canReplace()) return;
    await run(async () => {
      const {draft:next} = await api.current(`/api/order-import/drafts/${draftId}`);
      setDraft(next); setValidation(null);setReviewing(false);setImportJob(null);setConfirmed(false); setDirty(false);
      setMessage('Bozza locale riaperta.');
    });
  }
  async function reloadDetails() {
    await run(async()=>{
      const result=await api.current('/api/order-import/resolve',{method:'POST',body:JSON.stringify({draft})});
      setDraft(result.draft); setValidation(null);setConfirmed(false); setDirty(true);
      setMessage('Cliente, prodotti e imposte per destinazione aggiornati da PrestaShop.');
    });
  }
  async function verifyImport() {
    await run(async()=>{
      setConfirmed(false);
      const result=await api.current('/api/order-import/preflight',{method:'POST',body:JSON.stringify({draft})});
      setValidation(result);if(result.draft)setDraft(result.draft);if(result.permissions)setPermissions(result.permissions);
      if(result.existingJob){const existing=await api.current(`/api/order-import/jobs/${result.existingJob.id}`);setImportJob(existing.job);setJobSection('upload');setDirty(false);}
      setReviewing(Boolean(result.canCreate));
      setNow(Date.now());
      setMessage(result.canCreate||result.existingJob?'':'Correggi i campi indicati e ripeti la verifica.');
    });
  }
  async function submitImport(recover=false,retryOrder=false) {
    if(!confirmed||busy||(!recover&&Date.parse(validation?.expiresAt)<=Date.now()))return;
    const jobId=recover?importJob?.id:validation?.jobId;
    await run(async()=>{
      setConfirmed(false);
      setCreating(true);
      setJobSection(section);
      try {
        const result=await api.current(recover?`/api/order-import/jobs/${jobId}/${retryOrder?'retry-order':'recover'}`:'/api/order-import/create',{method:'POST',body:JSON.stringify(recover?{confirmed:true,...(retryOrder?{paymentModule:importJob.orderRetry.paymentModule}:{})}:{preflightId:validation.preflightId,confirmed:true})});
        setImportJob(current=>({...result.job,sourceCsv:result.job.sourceCsv||current?.sourceCsv,fileName:result.job.fileName||current?.fileName,summary:result.job.summary||current?.summary}));setDirty(false);
        setReviewing(false);setMessage('');
      }catch(error){
        if(jobId){try{const result=await api.current(`/api/order-import/jobs/${jobId}`);setImportJob(result.job);setDirty(false);setReviewing(false);setMessage('');return;}catch{}}
        setImportJob({id:jobId,status:'needs_recovery',externalReference:draft?.externalReference||importJob?.externalReference||'',message:'La risposta del server non è disponibile. Verifica e recupera lo stesso tentativo prima di importare nuovamente questo riferimento.',canResume:true});
        setReviewing(false);setDirty(false);setMessage('');
      }finally{setCreating(false);try{const list=await api.current('/api/order-import/jobs?includeRemoved=true');setImportJobs(list.jobs);}catch{}}
    });
  }
  async function openImportJob(jobId) {
    if(!canReplace())return;
    await run(async()=>{const result=await api.current(`/api/order-import/jobs/${jobId}`);setImportJob(result.job);setJobSection('registry');setDraft(null);setValidation(null);setReviewing(false);setConfirmed(false);setDirty(false);});
  }
  async function refreshImportJob() {
    await run(async()=>{const result=await api.current(`/api/order-import/jobs/${importJob.id}`);setImportJob(result.job);setConfirmed(false);});
  }
  async function resetImportJob() {
    if(!confirmed||busy)return;
    await run(async()=>{
      await api.current(`/api/order-import/jobs/${importJob.id}/reset`,{method:'POST',body:JSON.stringify({confirmed:true})});
      setImportJob(null);setValidation(null);setReviewing(false);setConfirmed(false);setSection('upload');setDirty(Boolean(draft));
      const list=await api.current('/api/order-import/jobs?includeRemoved=true');setImportJobs(list.jobs);
      setMessage(draft?'Riferimento sbloccato. Controlla i dati e premi Verifica e continua.':'Riferimento sbloccato. Carica nuovamente il CSV per preparare l’ordine.');
    });
  }
  function newImport() {
    if(creating||!canReplace())return;
    setDraft(null);setImportJob(null);setValidation(null);setReviewing(false);setConfirmed(false);setDirty(false);setError('');setMessage('');setSection('upload');
    window.scrollTo({top:0});
  }
  async function changeRegistryEntry(job) {
    if(!job.removedAt&&!window.confirm(`Archiviare l’importazione ${job.externalReference} dal registro? Potrai ripristinarla da “Mostra anche voci archiviate”. L’ordine PrestaShop e la protezione dai duplicati vengono conservati.`))return;
    await run(async()=>{
      const result=await api.current(`/api/order-import/jobs/${job.id}${job.removedAt?'/restore':''}`,{method:job.removedAt?'POST':'DELETE',body:JSON.stringify({confirmed:true})});
      setImportJobs(rows=>rows.map(row=>row.id===job.id?result.job:row));
      if(!job.removedAt&&importJob?.id===job.id){setImportJob(null);setDraft(null);setValidation(null);setConfirmed(false);setDirty(false);}
      if(job.removedAt&&importJob?.id===job.id)setImportJob(current=>({...current,removedAt:''}));
      setMessage(job.removedAt?'Voce ripristinata nel registro.':'Voce archiviata. Il riferimento CSV resta protetto dai duplicati.');
    });
  }
  async function deleteRegistryEntry(job) {
    if(!window.confirm(`Eliminare definitivamente l’importazione ${job.externalReference} dal registro? La voce non potrà essere ripristinata. Gli ordini su PrestaShop non verranno eliminati.`))return;
    await run(async()=>{
      await api.current(`/api/order-import/jobs/${job.id}/delete`,{method:'POST',body:JSON.stringify({confirmed:true})});
      setImportJobs(rows=>rows.filter(row=>row.id!==job.id));
      if(importJob?.id===job.id){setImportJob(null);setValidation(null);setReviewing(false);setConfirmed(false);setDirty(Boolean(draft));}
      setMessage('Voce eliminata definitivamente dal registro. Gli ordini PrestaShop non sono stati modificati.');
    });
  }
  const totals = importTotals(draft);
  const netDisplay = (value) => value === '' || value == null ? '' : Number(value).toFixed(2);
  const currency = options.currencies.find((c)=>c.id===(draft?.currencyId||importJob?.currencyId))?.isoCode || 'EUR';
  const price = (value) => `${Number.isFinite(value)?new Intl.NumberFormat('it-IT',{minimumFractionDigits:2,maximumFractionDigits:2}).format(value):'—'}${currency?` ${currency}`:''}`;
  const stateLabel=value=>options.order_states.find(option=>option.id===String(value))?.name||`Stato ${value||'da verificare'}`;
  const showingResult=(creating||Boolean(importJob))&&jobSection===section;
  const editing=section==='upload'&&!showingResult&&!reviewing;
  const expired=Date.parse(validation?.expiresAt)<=now;

  return <div className="orderImportPage" aria-busy={busy}>
    <nav className="importSubnav" aria-label="Sezioni importazione">
      <Button icon={FileSpreadsheet} aria-current={section==='upload'?'page':undefined} disabled={creating} onClick={()=>setSection('upload')}>Carica CSV</Button>
      <Button icon={FolderOpen} aria-current={section==='registry'?'page':undefined} disabled={creating} onClick={()=>{setSection('registry');setMessage('');}}>Registro importazioni</Button>
    </nav>
    <section className={`panel importIntro ${draft?'isLoaded':''}`} hidden={!editing}>
      <div className="panelHeader" hidden={Boolean(draft)}><div><h2>Ordini da CSV</h2><p>Prepara e salva una bozza locale collegata a un cliente PrestaShop.</p></div><Button icon={RefreshCw} disabled={busy} onClick={()=>run(refresh)}>Aggiorna collegamento</Button></div>
      <p hidden={Boolean(draft)}>Carica il file, controlla i dati e prosegui alla conferma.</p>
      <div className={`importDropzone ${draft?'isCompact':''} ${dragging?'isDragging':''}`} onDragEnter={event=>{event.preventDefault();if(!busy&&Array.from(event.dataTransfer.types).includes('Files')){dragDepth.current+=1;setDragging(true);}}} onDragOver={event=>{event.preventDefault();event.dataTransfer.dropEffect=busy?'none':'copy';}} onDragLeave={event=>{event.preventDefault();dragDepth.current=Math.max(0,dragDepth.current-1);if(!dragDepth.current)setDragging(false);}} onDrop={dropCsv}>
        <Upload className="icon" aria-hidden="true"/><strong>{draft?draft.fileName||'Bozza ordine caricata':'Trascina qui il CSV dell’ordine'}</strong><span>{draft?`CSV caricato · ${draft.items.length} ${draft.items.length===1?'articolo':'articoli'} · trascina un altro file per sostituirlo`:'Separatore punto e virgola · massimo 5 MB · un ordine per file'}</span>
        <span className="btn" aria-hidden="true"><FileSpreadsheet className="icon"/>{draft?'Sostituisci CSV':'Scegli CSV'}</span><input ref={fileInput} className="importFileInput" aria-label="Carica CSV: scegli un file o trascinalo qui" type="file" accept=".csv,text/csv" disabled={busy} onChange={(e)=>{if(!busy)loadFile(e.target.files[0]);e.target.value='';}}/>
      </div>
      <details className="importTechnicalDetails"><summary>Collegamento PrestaShop e permessi{permissions?.missing.length?' · da completare':''}</summary>
      {permissions ? <div className={`alert ${permissions.missing.length?'alert-warning':''}`}><strong>Permessi verificati {new Date(permissions.checkedAt).toLocaleString('it-IT')}</strong><p>{permissions.missing.length?`Da abilitare sulla chiave Webservice: ${permissions.missing.join(' · ')}.`:'I permessi previsti sono presenti. Verifica la bozza prima della creazione.'}</p><small>PrestaShop → Parametri avanzati → Webservice → modifica la chiave configurata. Poi aggiorna il collegamento.</small></div> : <p>Verifica dei permessi non disponibile: usa Aggiorna collegamento.</p>}
      {draft?<Button icon={RefreshCw} disabled={busy} onClick={()=>run(refresh)}>Aggiorna collegamento</Button>:null}
      </details>
      {drafts.length>0?<Select label="Riapri una bozza salvata" value="" disabled={busy} onChange={(value)=>value&&openDraft(value)} options={drafts.map((d)=>({id:d.id,name:`${d.externalReference} · ${d.customerName||'Cliente da selezionare'} · ${new Date(d.updatedAt).toLocaleString('it-IT')}`}))}/>:null}

    </section>
    {editing&&draft?<OrderImportCsvPreview source={draft.sourceCsv} fileName={draft.fileName}/>:null}
    <section className="panel importRegistry" aria-labelledby="importRegistryTitle" hidden={section!=='registry'}>
      <div className="panelHeader"><div><h2 id="importRegistryTitle">Registro importazioni</h2><p>Apri un’importazione per consultarne l’esito o recuperarla.</p></div><label className="importConfirm"><input type="checkbox" checked={showRemoved} onChange={e=>setShowRemoved(e.target.checked)}/>Mostra anche voci archiviate</label></div>
      {importJobs.some(j=>showRemoved||!j.removedAt)?<ul className="importRegistryList">{importJobs.filter(j=>showRemoved||!j.removedAt).map(j=><li key={j.id}>
        <div className="importRegistryEntry"><strong>CSV {j.externalReference}</strong><span>{j.reference?`Ordine ${j.reference} · ID ${j.orderId}`:'Riferimento PrestaShop da assegnare'}</span><small>{j.removedAt?'Archiviata · ':''}{j.status==='complete'?'Completata':j.status==='running'?'In corso / da verificare':'Da recuperare'} · {new Date(j.updatedAt).toLocaleString('it-IT')}</small></div>
        <strong className="importRegistryTotal">{price(j.total)}</strong>
        <div className="importActions"><Button icon={FolderOpen} disabled={busy} onClick={()=>openImportJob(j.id)} aria-label={`Apri importazione ${j.externalReference}`}>Apri</Button><Button icon={j.removedAt?RotateCcw:FolderOpen} disabled={busy||creating} onClick={()=>changeRegistryEntry(j)} aria-label={`${j.removedAt?'Ripristina':'Archivia'} importazione ${j.externalReference}`}>{j.removedAt?'Ripristina':'Archivia'}</Button><Button icon={Trash2} className="btn btn-subtleDanger" disabled={busy||creating} onClick={()=>deleteRegistryEntry(j)} aria-label={`Elimina definitivamente importazione ${j.externalReference}`}>Elimina</Button></div>
      </li>)}</ul>:<p>Nessuna importazione nel registro{importJobs.length?' visibile':''}.</p>}
      <small>Archivia permette di ripristinare la voce. Elimina la rimuove definitivamente dal registro. Gli ordini su PrestaShop restano invariati.</small>
    </section>
    {error?<div className="alert alert-error" role="alert">{error}</div>:null}
    <div role="status" aria-live="polite">{creating||showingResult||reviewing?'':busy?'Verifica in corso…':message}</div>
    {section==='upload'&&draft&&!showingResult?<ol className="importSteps" aria-label="Avanzamento importazione"><li>CSV caricato</li><li aria-current={!reviewing?'step':undefined}>Controlla dati</li><li aria-current={reviewing?'step':undefined}>Conferma ordine</li></ol>:null}
    {showingResult?<section ref={resultRef} tabIndex={-1} className="panel importReview importResult" aria-live="polite"><OrderImportResult job={importJob} creating={creating} busy={busy} confirmed={confirmed} onConfirm={setConfirmed} onRecover={retry=>submitImport(true,retry)} onNew={newImport} onReset={resetImportJob} onRefresh={refreshImportJob} onRegistry={()=>{setSection('registry');setMessage('');}} stateLabel={stateLabel} price={price} draft={draft} currency={currency}/></section>:null}
    {section==='upload'&&draft&&reviewing&&!showingResult?<section ref={reviewRef} tabIndex={-1} className="panel importReview importConfirmation"><OrderImportConfirmation draft={draft} totals={totals} validation={validation} options={options} price={price} currency={currency} confirmed={confirmed} onConfirm={setConfirmed} onEdit={()=>{setReviewing(false);setConfirmed(false);}} onCreate={()=>submitImport(false)} onRecheck={verifyImport} busy={busy} expired={expired}/></section>:null}
    {draft&&!showingResult?<fieldset ref={editorRef} tabIndex={-1} className="importEditor" hidden={!editing} disabled={busy}>
      <legend className="srOnly">Modifica bozza ordine</legend>
      <section className="panel importCustomer"><div className="panelHeader"><div><h2>Cliente e intestazione</h2><p>{draft.fileName} · {dirty?'Modifiche da salvare':'Bozza salvata'}</p></div><Button icon={RefreshCw} onClick={reloadDetails}>Aggiorna cliente e prodotti</Button></div>
        <p><strong>Cliente associato: {draft.customerName || 'Da verificare'} · ID {IMPORT_CUSTOMER_ID}</strong>{draft.customerEmail?` · ${draft.customerEmail}`:''}</p>
        <details className="importTechnicalDetails"><summary>Riferimenti CSV e PrestaShop</summary>        <div className="importFormGrid"><Input label="Riferimento interno CSV (nota)" value={draft.externalReference} onChange={(v)=>update({externalReference:v})}/><Input label="Data ordine nel CSV" type="date" value={draft.submissionDate} onChange={(v)=>update({submissionDate:v})}/><Input label="Riferimento ordine PrestaShop" value={importJob?.reference||'Generato da PrestaShop alla creazione'} readOnly/></div>
</details>
        {draft.lookupIssues?.length?<div className="alert alert-warning" role="alert"><strong>Dati da verificare</strong><ul>{draft.lookupIssues.map((issue,i)=><li key={i}>{issue}</li>)}</ul></div>:null}
      </section>
      <div className="importAddresses">
      <section className="panel importDelivery"><div className="panelHeader"><div><h2>Consegna</h2><p>Indirizzo del destinatario dal CSV, collegato al cliente {IMPORT_CUSTOMER_ID}.</p></div></div>
        <Input label="Nome e cognome destinatario" value={draft.delivery.fullName} onChange={(v)=>delivery('fullName',v)}/>
        <div className="importFormGrid">
          {Object.entries({address1:'Indirizzo',address2:'Indirizzo aggiuntivo',postcode:'CAP',city:'Città',phone:'Telefono'}).map(([key,title])=><Input key={key} className={`importAddress-${key}`} label={title} value={draft.delivery[key]} onChange={(v)=>delivery(key,v)}/>)}
          <Select label="Paese di consegna" value={draft.delivery.countryId} onChange={(v)=>delivery('countryId',v)} options={options.countries}/>
          <Select label={`Provincia / regione${draft.delivery.state?` · CSV: ${draft.delivery.state}`:''}`} value={draft.delivery.stateId} onChange={(v)=>delivery('stateId',v)} options={options.states.filter((s)=>s.countryId===draft.delivery.countryId)}/>
        </div><p>L’indirizzo di consegna verrà aggiunto al cliente alla creazione dell’ordine.</p>
      </section>
      <section className="panel importBilling"><h2>Fatturazione</h2>
        <p>Indirizzo fisso per tutti gli ordini importati.</p>
        <p><strong>{IMPORT_INVOICE_ADDRESS.fullName}</strong><br/>{IMPORT_INVOICE_ADDRESS.address1}<br/>{IMPORT_INVOICE_ADDRESS.postcode} {IMPORT_INVOICE_ADDRESS.city}<br/>{IMPORT_INVOICE_ADDRESS.country}<br/>{IMPORT_INVOICE_ADDRESS.phone}</p>
        <p>{draft.invoiceAddress?`Indirizzo PrestaShop verificato · ID ${draft.invoiceAddressId}`:'Indirizzo da verificare su PrestaShop prima della creazione.'}</p>
      </section>
      </div>
      <section className="panel importProducts"><div className="panelHeader"><div><h2>Articoli e prezzi</h2><p>Controlla quantità e prezzi IVA inclusa. Le imposte saranno calcolate per la destinazione.</p></div><Button icon={RefreshCw} onClick={reloadDetails}>Aggiorna prezzi e disponibilità</Button></div>
        {draft.items.map((row,index)=><div className="importItem" key={index}><h3>Articolo {index+1}{row.name?` · ${row.name}`:''}</h3><div className="importFormGrid importProductFields">
          <Input label="ID prodotto PrestaShop (item_identifier)" value={row.identifier} inputMode="numeric" onChange={(v)=>item(index,{identifier:v,name:'',reference:'',combinationIds:[]})}/>
          <Input label="Quantità" value={row.quantity} type="number" min="1" step="1" onChange={(v)=>item(index,{quantity:v})}/>
          <Input label="Prezzo unitario IVA inclusa" value={row.priceIncl} inputMode="decimal" onChange={(v)=>item(index,{priceIncl:v})}/>
        </div><div className="importProductChecks"><OrderImportStock draft={draft} item={row}/><OrderImportCatalogPrice draft={draft} item={row} currency={currency}/></div><details className="importTechnicalDetails"><summary>Combinazione e dettaglio IVA</summary><div className="importFormGrid">
          <Input label="ID combinazione (0 se assente)" value={row.productAttributeId} inputMode="numeric" onChange={(v)=>item(index,{productAttributeId:v})}/>
          <Input label="Prezzo unitario IVA esclusa (destinazione)" value={netDisplay(row.priceExcl)} placeholder="IVA da verificare" readOnly/>
          <Input label="Aliquota IVA prodotto" value={row.taxRate==null?'Da verificare su PrestaShop':`${row.taxRate}%`} readOnly/>
        </div></details><p>{row.name?`Prodotto caricato automaticamente da PrestaShop${row.reference?` · ${row.reference}`:''}`:'Prodotto da verificare: controlla l’ID e usa Aggiorna cliente e prodotti.'}{row.combinationIds?.length?` · Combinazioni disponibili: ${row.combinationIds.join(', ')}`:''}</p>
        </div>)}
      </section>
      <section className="panel importShipping"><div className="panelHeader"><div><h2>Spedizione e dati ordine</h2><p>Euro e attesa bonifico sono precompilati dal negozio e restano modificabili.</p></div></div><div className="importFormGrid">
        <Input label="Spedizione IVA inclusa" value={draft.shippingIncl} inputMode="decimal" onChange={(v)=>update({shippingIncl:v})}/>
        <Select label="Corriere" value={draft.carrierMode==='automatic'?'auto':draft.carrierId} onChange={(v)=>update({carrierMode:v==='auto'?'automatic':'manual',carrierId:v==='auto'?'':v})} options={[{id:'auto',name:'Automatico PrestaShop'},...options.carriers]}/>
        <Select label="Stato finale richiesto dopo la creazione" value={draft.orderStateId} onChange={(v)=>update({orderStateId:v})} options={options.order_states}/>
        <Input label="Metodo di pagamento richiesto" value={draft.payment} onChange={(v)=>update({payment:v})}/>
      </div>
      <Input label="Messaggio ordine" value={draft.orderMessage} maxLength={2000} onChange={(v)=>update({orderMessage:v})}/>
      <p>Visibile nella sezione Spedizione dell’ordine su PrestaShop. Lascia vuoto per non mostrare alcun messaggio.</p>
      <details className="importTechnicalDetails"><summary>Lingua, valuta e dettagli tecnici</summary><div className="importFormGrid">
        <Select label="Valuta" value={draft.currencyId} onChange={(v)=>update({currencyId:v})} options={options.currencies}/>
        <Select label="Lingua ordine" value={draft.languageId} onChange={(v)=>update({languageId:v})} options={options.languages}/>
        <Input label="Spedizione IVA esclusa (destinazione e corriere)" value={netDisplay(draft.shippingExcl)} placeholder="Da determinare con il corriere" readOnly/>
        <Input label="Modulo di pagamento PrestaShop" value={draft.paymentModule||'Da verificare'} readOnly/>
        <Input label="Note" value={draft.notes} onChange={(v)=>update({notes:v})}/>
      </div></details>
        {draft.carrierMode==='automatic'?<p>PrestaShop sceglierà il corriere. La spedizione manterrà il prezzo IVA inclusa inserito.</p>:null}
      </section>
      <details className="panel importNotes"><summary>Note interne dell’ordine</summary><p style={{whiteSpace:'pre-wrap'}}>{buildImportNotes(draft)||'Nessuna nota.'}</p></details>
      <section className="panel importReview"><h2>Totale da importare</h2>
        {draft.sourceRounded!==''&&draft.sourceRounded!=null?<div className="importRounding">
          <h3>Arrotondamento smart</h3>
          <p>Prezzi unitari IVA inclusa all’euro più vicino. La spedizione assorbe la differenza per raggiungere il totale Arrotondato CSV, tenendo conto delle quantità.</p>
          <div className="importActions">{hasAppliedCsvRounding(draft)?<><span role="status">Arrotondamento applicato. Controlla i nuovi importi qui sotto.</span><Button icon={RotateCcw} onClick={()=>roundCsv(true)}>Annulla arrotondamento</Button></>:<Button icon={RefreshCw} onClick={()=>roundCsv()}>Applica arrotondamento CSV</Button>}</div>
        </div>:null}
        <OrderImportTotals totals={totals} sourceAmounts={draft.sourceAmounts} sourceTotal={draft.sourceTotal} sourceRounded={draft.sourceRounded} currency={currency}/>
        {validation?.errors?.length?<div className="alert alert-error" role="alert"><strong>Dati da correggere</strong><ul>{validation.errors.map((message,index)=><li key={index}>{message}</li>)}</ul></div>:null}

      </section>
      <div className={`importActions importFinalActions importStickyActions ${actionsDocked?'isDocked':''}`}>
        <div className="importStickyTotal"><span>Totale ordine IVA inclusa</span><strong>{price(totals?.total)}</strong></div>
        {validation?.errors?.length?<button type="button" className="importTextButton" onClick={()=>editorRef.current?.querySelector('.importReview .alert-error')?.scrollIntoView({block:'center'})}>Dati da correggere</button>:null}
        <Button icon={Save} onClick={()=>run(async()=>{const result=await api.current('/api/order-import/drafts',{method:'POST',body:JSON.stringify({draft})});setDraft(result.draft);setDirty(false);const list=await api.current('/api/order-import/drafts');setDrafts(list.drafts);setMessage('Bozza salvata sul server locale. Nessuna modifica su PrestaShop.');})}>Salva bozza locale</Button><Button icon={ClipboardCheck} className="btn btn-primary" onClick={verifyImport}>Verifica e continua</Button>
      </div>
      <span ref={stickyEndRef} className="importStickyEnd" aria-hidden="true"/>
    </fieldset>:null}
  </div>;
}
