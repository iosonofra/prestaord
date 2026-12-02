import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveDestinationTaxes, selectDestinationTaxRules } from '../src/orderImportTax.js';
import { applyImportedTax, importTotals, netFromGross } from '../shared/order-import-pricing.js';
import { normalizeImportDraft } from '../shared/order-import-model.js';
import { PrestashopClient } from '../src/prestashopClient.js';

const draft=()=>normalizeImportDraft({customerId:'314615',delivery:{countryId:'18',stateId:'',postcode:'53155',fullName:'Nome Cognome'},carrierMode:'manual',carrierId:'2',shippingIncl:'18.20',items:[{identifier:'613823',productId:'613823',taxRulesGroupId:'28',priceIncl:'217.57',quantity:'1'}]});
function clientFor(rate=25,rulesOverride) {
  const calls=[];
  return {calls,async request(resource,options={}){
    calls.push({resource,options});
    if(resource==='carriers/2')return {prestashop:{carrier:{id:'2',active:'1',id_tax_rules_group:'28'}}};
    if(resource==='tax_rule_groups/28')return {prestashop:{tax_rule_group:{id:'28',active:'1'}}};
    if(resource==='tax_rules')return {prestashop:{tax_rules:{tax_rule:rulesOverride??[{id:'1',id_tax_rules_group:'28',id_country:'18',id_state:'0',zipcode_from:'0',zipcode_to:'0',id_tax:'31',behavior:'0'}]}}};
    if(resource.startsWith('taxes/'))return {prestashop:{tax:{id:resource.split('/')[1],rate:String(rate)}}};
    throw new Error('Unsupported request');
  }};
}
test('scorpora il 25% svedese da prodotto e spedizione senza cambiare il totale incluso',async()=>{
  const client=clientFor();const result=await resolveDestinationTaxes(draft(),client,{taxEnabled:true});
  assert.deepEqual(result.issues,[]);assert.equal(result.draft.items[0].taxRate,25);
  assert.equal(result.draft.items[0].priceExcl,'174.056000');assert.equal(result.draft.shippingExcl,'14.560000');
  assert.equal(importTotals(result.draft).total,235.77);assert.equal(importTotals(result.draft).totalExcl,188.62);
  assert.equal(client.calls.filter(c=>c.resource==='tax_rules').length,1);
  assert.ok(client.calls.every(c=>c.options.method==='GET'));
});
test('corriere automatico non inventa un’aliquota; modificare paese, CAP o prodotto invalida il calcolo',async()=>{
  const d=draft();d.carrierMode='automatic';d.carrierId='';
  const result=await resolveDestinationTaxes(d,clientFor(),{taxEnabled:true});
  assert.equal(result.draft.shippingExcl,'');assert.equal(importTotals(result.draft).total,235.77);
  assert.equal(importTotals(result.draft).productsExcl,174.06);assert.equal(importTotals(result.draft).totalTax,null);
  for(const field of ['countryId','stateId','postcode']){
    const changed=applyImportedTax({...result.draft,delivery:{...d.delivery,[field]:'99'}});
    assert.equal(changed.items[0].priceExcl,'');assert.equal(importTotals(changed).total,235.77);
  }
  const changed=normalizeImportDraft({...result.draft,items:[{...result.draft.items[0],identifier:'999'}]});
  assert.equal(changed.items[0].priceExcl,'');
  assert.equal(netFromGross('122',undefined),'');
});
test('rispetta la priorità delle regole per CAP e provincia',()=>{
  const common={id_country:'18',id_tax_rules_group:'28',id_state:'0',zipcode_from:'0',zipcode_to:'0',id_tax:'1',behavior:'0'};
  const rules=[{...common,id:'1'},{...common,id:'2',id_state:'5'},{...common,id:'3',zipcode_from:'53000',zipcode_to:'53999'},{...common,id:'4',zipcode_from:'53155'},{...common,id:'5',id_country:'10'}];
  assert.deepEqual(selectDestinationTaxRules(rules,{countryId:'18',stateId:'5',postcode:'53155'}).map(r=>r.id),['4','3','2','1']);
});
test('supporta imposte combinate, consecutive e comportamento di arresto',async()=>{
  const base={id_tax_rules_group:'28',id_country:'18',id_state:'0',zipcode_from:'0',zipcode_to:'0',behavior:'1'};
  for(const [behavior,expected]of [['1',20],['2',21],['0',10]]){
    const client=clientFor(10,[{...base,id_tax:'1',behavior},{...base,id_tax:'2',behavior:'1'}]);
    const result=await resolveDestinationTaxes(draft(),client,{taxEnabled:true});
    assert.equal(result.draft.items[0].taxRate,expected);
  }
});
test('distingue aliquota zero verificata da lettura fiscale mancante',async()=>{
  const zero=await resolveDestinationTaxes(draft(),clientFor(25,[]),{taxEnabled:true});
  assert.equal(zero.draft.items[0].taxRate,0);assert.equal(zero.draft.items[0].priceExcl,'217.570000');
  const unknown=await resolveDestinationTaxes(draft(),clientFor(),{taxEnabled:null});
  assert.equal(unknown.draft.items[0].taxRate,null);assert.ok(unknown.issues.length);
  const disabled=await resolveDestinationTaxes(draft(),clientFor(),{taxEnabled:false});
  assert.equal(disabled.draft.items[0].taxRate,0);
  const client=clientFor();client.request=async()=>{throw new Error('offline');};
  const failed=await resolveDestinationTaxes(draft(),client,{taxEnabled:true});
  assert.equal(failed.draft.items[0].priceExcl,'');assert.equal(importTotals(failed.draft).total,235.77);
});
test('il parser XML conserva zeri iniziali dei CAP e identificativi lunghi',async()=>{
  const previous=globalThis.fetch;
  try{
    globalThis.fetch=async()=>new Response('<prestashop><tax_rule><zipcode_from>00100</zipcode_from><zipcode_to>00999</zipcode_to><description>1384086466143330947</description></tax_rule></prestashop>',{status:200});
    const c=new PrestashopClient({baseUrl:'https://fixture.test',apiKey:'fixture'});
    const row=(await c.request('tax_rules/1')).prestashop.tax_rule;
    assert.equal(row.zipcode_from,'00100');assert.equal(row.zipcode_to,'00999');assert.equal(row.description,'1384086466143330947');
  }finally{globalThis.fetch=previous;}
});
