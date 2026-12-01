import { XMLParser } from 'fast-xml-parser';

const parser=new XMLParser({ignoreAttributes:false,parseTagValue:false});
const text=v=>String(v?.['#text']??v??'');
const array=v=>v==null?[]:Array.isArray(v)?v:[v];

export function getImportFailure(error,client,resource) {
  const redact=value=>{
    let result=String(value||'');
    if(client?.apiKey)result=result.split(String(client.apiKey)).join('[chiave omessa]');
    return result.replace(/([?&](?:ws_key|secure_key|token|password)=)[^&\s"'<>]*/gi,'$1[omesso]').replace(/\b[a-f0-9]{32,64}\b/gi,'[omesso]').replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,'[email omessa]').trim().slice(0,1600);
  };
  let codes=[];let message='';
  if(typeof error?.body==='string'){
    try {const entries=array(parser.parse(error.body)?.prestashop?.errors?.error);codes=entries.map(e=>Number(text(e.code))).filter(Number.isFinite);message=entries.map(e=>text(e.message)||text(e)).filter(Boolean).join(' · ');}catch{}
    if(!message)message=error.body.replace(/<script[\s\S]*?<\/script>/gi,'').replace(/<style[\s\S]*?<\/style>/gi,'').replace(/<[^>]*>/g,' ').replace(/\s+/g,' ');
  }
  const status=Number(error?.status)||null;
  return {at:new Date().toISOString(),resource,httpStatus:status,codes,message:redact(message||error?.message||'Risposta priva di ID risorsa.'),classification:status===400&&codes.some(c=>[41,85,90,91,93].includes(c))?'validation_rejected':'unconfirmed'};
}
