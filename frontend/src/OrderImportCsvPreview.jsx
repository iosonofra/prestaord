import React, { useEffect, useState } from 'react';

export default function OrderImportCsvPreview({source,fileName}) {
  const [rowIndex,setRowIndex]=useState(0);
  useEffect(()=>setRowIndex(0),[source]);
  if(!Array.isArray(source?.headers)||!Array.isArray(source?.rows)||!source.rows.length)return null;
  const current=source.rows[rowIndex]||source.rows[0];
  return <details className="panel importCsvPreview">
    <summary><h2>Campi CSV caricati</h2><span>{source.headers.length} campi · {source.rows.length} {source.rows.length===1?'riga':'righe'}</span></summary>
    <p>{fileName?<strong>{fileName} · </strong>:null}Valori originali letti dal file. Le modifiche all’ordine non cambiano questa anteprima.</p>
    {source.rows.length>1?<label className="field"><span>Riga CSV da visualizzare</span><select value={rowIndex} onChange={event=>setRowIndex(Number(event.target.value))}>{source.rows.map((row,index)=><option key={index} value={index}>Riga {index+1} · {row[source.headers.indexOf('item_identifier')]||'Articolo'}</option>)}</select></label>:null}
    <dl className="importCsvFields">{source.headers.map((name,index)=><div key={name}><dt>{name}</dt><dd>{current[index]||<span className="importCsvEmpty">Vuoto</span>}</dd></div>)}</dl>
    {source.summaries&&Object.keys(source.summaries).length>0?<dl className="importCsvSourceTotals">{Object.entries(source.summaries).map(([name,value])=><div key={name}><dt>{name}</dt><dd>{value||'Vuoto'}</dd></div>)}</dl>:null}
  </details>;
}
