// Empty XML nodes may contain attributes but no #text. They are empty strings,
// never JavaScript object representations (for example shipping_number).
export function xmlText(value) {
  if(value==null)return '';
  if(typeof value==='object')return Object.hasOwn(value,'#text')?xmlText(value['#text']):'';
  return String(value);
}
