export async function findWirePaymentModule(client) {
  const result=await client.request('orders',{method:'GET',params:{display:'[id,module,date_add]','filter[module]':'[ps_wirepayment|bankwire]',sort:'[id_DESC]',limit:'0,1'},timeoutMs:20000});
  const value=result?.prestashop?.orders?.order;
  const row=Array.isArray(value)?value[0]:value;
  const module=String(row?.module?.['#text']??row?.module??'');
  return ['ps_wirepayment','bankwire'].includes(module)?{module,sourceOrderId:String(row.id?.['#text']??row.id??''),sourceDate:String(row.date_add?.['#text']??row.date_add??'')}:{module:'',sourceOrderId:'',sourceDate:''};
}
