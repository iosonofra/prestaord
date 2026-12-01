import { applyImportedTax, taxContextKey } from '../shared/order-import-pricing.js';

const text=(v)=>String(v?.['#text']??v??'');
const array=(v)=>v==null?[]:Array.isArray(v)?v:[v];
const positive=(v)=>/^[1-9]\d*$/.test(String(v));

// Match the native TaxRulesTaxManager ordering and the most-specific rule's
// combination behavior. A behavior=0 rule terminates the matching rule list.
export function selectDestinationTaxRules(rules, delivery) {
  const postcode=String(delivery.postcode||'0').trim().toUpperCase();
  const state=String(delivery.stateId||'0');
  const fields=(rule)=>[text(rule.zipcode_from)||'0',text(rule.zipcode_to)||'0',Number(rule.id_state||0)];
  return rules.filter((r)=>{
    const from=(text(r.zipcode_from)||'0').toUpperCase();const to=(text(r.zipcode_to)||'0').toUpperCase();
    return text(r.id_country)===String(delivery.countryId) && ['0',state].includes(text(r.id_state)||'0') && ((postcode>=from&&postcode<=to)||(to==='0'&&(from==='0'||from===postcode)));
  }).sort((a,b)=>{const x=fields(a),y=fields(b);return y[0].localeCompare(x[0])||y[1].localeCompare(x[1])||y[2]-x[2];});
}

export async function resolveDestinationTaxes(input, client, {taxEnabled=null}={}) {
  const draft={...input,items:input.items.map(item=>({...item,taxInfo:null})),shippingTaxInfo:null};
  const issues=[];const cache=new Map();
  const contextKey=taxContextKey(draft);
  const get=async(resource)=>{if(!cache.has(resource))cache.set(resource,client.request(resource,{method:'GET',timeoutMs:20000}));return cache.get(resource);};
  async function resolveGroup(groupId) {
    if(taxEnabled===false || String(groupId)==='0')return {rate:0,taxIds:[]};
    if(taxEnabled!==true)throw new Error('Configurazione imposte non disponibile.');
    if(!positive(groupId)||!positive(draft.delivery?.countryId))throw new Error('Gruppo imposte o paese da verificare.');
    const group=(await get(`tax_rule_groups/${groupId}`)).prestashop?.tax_rule_group;
    if(!group || text(group.id)!==String(groupId))throw new Error('Gruppo imposte non disponibile.');
    if(text(group.active)!=='1')return {rate:0,taxIds:[]};
    const key=`rules:${groupId}:${draft.delivery.countryId}`;
    if(!cache.has(key))cache.set(key,client.request('tax_rules',{method:'GET',params:{display:'full','filter[id_tax_rules_group]':`[${groupId}]`,'filter[id_country]':`[${draft.delivery.countryId}]`,limit:'0,501'},timeoutMs:20000}));
    const rows=array((await cache.get(key)).prestashop?.tax_rules?.tax_rule);
    if(rows.length>500)throw new Error('Troppe regole fiscali: lettura incompleta.');
    const matching=selectDestinationTaxRules(rows.filter(r=>text(r.id_tax_rules_group)===String(groupId)),draft.delivery);
    const selected=[];for(const row of matching){selected.push(row);if(text(row.behavior)==='0')break;}
    const rates=[];const taxIds=[];
    for(const row of selected){const tid=text(row.id_tax);if(!positive(tid))throw new Error('Imposta non valida.');const tax=(await get(`taxes/${tid}`)).prestashop?.tax;const rate=Number(text(tax?.rate));if(!tax||text(tax.id)!==tid||!text(tax.rate)||!Number.isFinite(rate)||rate<0)throw new Error('Aliquota non disponibile.');rates.push(rate);taxIds.push(tid);}
    const behavior=text(selected[0]?.behavior)||'0';
    if(!['0','1','2'].includes(behavior))throw new Error('Combinazione imposte non riconosciuta.');
    const rate=behavior==='2'?(rates.reduce((factor,r)=>factor*(1+r/100),1)-1)*100:rates.reduce((sum,r)=>sum+r,0);
    return {rate:Math.round(rate*1e8)/1e8,taxIds};
  }
  if(!positive(draft.delivery?.countryId))return {draft:applyImportedTax(draft),issues:['Seleziona il paese per calcolare le imposte.']};
  for(const item of draft.items){
    try{
      if(Number(item.ecotax||0)>0)throw new Error('Ecotassa da gestire separatamente.');
      const result=await resolveGroup(item.taxRulesGroupId);
      item.taxInfo={...result,status:'resolved',productId:item.productId,taxRulesGroupId:item.taxRulesGroupId,contextKey};
    }catch(error){issues.push(`IVA prodotto ${item.productId}: ${error.message}`);}
  }
  if(draft.carrierMode==='manual'&&positive(draft.carrierId)){
    try{
      const carrier=(await get(`carriers/${draft.carrierId}`)).prestashop?.carrier;
      if(!carrier||text(carrier.id)!==String(draft.carrierId)||text(carrier.active)!=='1'||text(carrier.deleted)==='1')throw new Error('Corriere non disponibile.');
      const result=await resolveGroup(text(carrier.id_tax_rules_group));
      draft.shippingTaxInfo={...result,status:'resolved',carrierId:draft.carrierId,contextKey};
    }catch(error){issues.push(`IVA spedizione: ${error.message}`);}
  }
  return {draft:applyImportedTax(draft),issues};
}
