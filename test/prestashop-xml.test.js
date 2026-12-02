import assert from 'node:assert/strict';
import test from 'node:test';
import { XMLParser } from 'fast-xml-parser';
import { xmlText } from '../shared/prestashop-xml.js';

test('un nodo XML con soli attributi rappresenta una stringa vuota',()=>{
  const parsed=new XMLParser({ignoreAttributes:false,parseTagValue:false}).parse('<shipping_number notFilterable="true"/>');
  assert.equal(xmlText(parsed.shipping_number),'');assert.equal(xmlText({}),'');
  assert.equal(xmlText({'#text':'0','@_xlink:href':'example'}),'0');
  assert.equal(xmlText({'#text':'TRACK123','@_notFilterable':'true'}),'TRACK123');
  assert.equal(xmlText('00123'),'00123');assert.equal(xmlText(null),'');
});
