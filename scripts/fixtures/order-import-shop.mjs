import { XMLBuilder, XMLParser } from 'fast-xml-parser';

const builder=new XMLBuilder({ignoreAttributes:false,suppressBooleanAttributes:false});
const parser=new XMLParser({ignoreAttributes:false,parseTagValue:false});
const array=v=>v==null?[]:Array.isArray(v)?v:[v];
const singular={addresses:'address',countries:'country',currencies:'currency',order_states:'order_state',order_histories:'order_history',order_details:'order_detail',order_carriers:'order_carrier',order_payments:'order_payment',order_invoices:'order_invoice',order_slip:'order_slip',specific_prices:'specific_price',customer_threads:'customer_thread',customer_messages:'customer_message',tax_rules:'tax_rule',tax_rule_groups:'tax_rule_group',taxes:'tax',stock_availables:'stock_available'};

export const createInvoiceAddressFixture=()=>({id:'355199',id_customer:'314615',id_country:'8',id_state:'0',firstname:'SAS TSG',lastname:'LAB',address1:'8 RUE DU SENTIER',address2:'',postcode:'75002',city:'PARIS',phone:'+33632434017',deleted:'0',alias:'STOCKLY'});

export function createImportShopFixture() {
  const records={
    customers:[{id:'314615',firstname:'Cliente',lastname:'Esempio',email:'cliente@example.test',active:'1',deleted:'0',id_shop:'1',secure_key:'0123456789abcdef0123456789abcdef'}],
    addresses:[createInvoiceAddressFixture()],carts:[],specific_prices:[],order_histories:[],order_details:[],order_carriers:[],order_payments:[],order_invoices:[],order_slip:[],customer_threads:[],customer_messages:[],combinations:[],
    countries:[{id:'18',name:{language:'Svezia'},iso_code:'SE',active:'1',contains_states:'0'},{id:'8',name:{language:'Francia'},iso_code:'FR',active:'1',contains_states:'0'}],
    states:[],currencies:[{id:'1',name:'Euro',iso_code:'EUR',active:'1'}],languages:[{id:'1',name:'Italiano',iso_code:'it',active:'1'}],
    stock_availables:[{id:'901',id_product:'613823',id_product_attribute:'0',id_shop:'1',id_shop_group:'0',quantity:'6',out_of_stock:'0'},{id:'902',id_product:'612930',id_product_attribute:'0',id_shop:'1',id_shop_group:'0',quantity:'3',out_of_stock:'2'}],
    products:[{id:'613823',reference:'SKU613823',name:{language:'Articolo di esempio'},active:'1',available_for_order:'1',id_tax_rules_group:'28',customizable:'0',is_virtual:'0'},{id:'612930',reference:'SKU612930',name:{language:'Articolo francese di esempio'},active:'1',available_for_order:'1',id_tax_rules_group:'28',customizable:'0',is_virtual:'0'}],
    carriers:[{id:'2',name:'Corriere esempio',active:'1',deleted:'0',id_tax_rules_group:'28'}],
    order_states:[{id:'12',name:{language:'Pagamento accettato'},paid:'1',logable:'1',invoice:'0'},{id:'10',name:{language:'In attesa di pagamento con bonifico bancario'},paid:'0',logable:'0',invoice:'0'},{id:'3',name:{language:'In preparazione'},invoice:'0'}],
    configurations:[{id:'127',name:'PS_OS_BANKWIRE',value:'10'},{id:'129',name:'PS_OS_WS_PAYMENT',value:'12'},{id:'28',name:'PS_TAX',value:'1'},{id:'50',name:'PS_CARRIER_DEFAULT',value:'-1'}],
    tax_rule_groups:[{id:'28',active:'1'}],
    tax_rules:[{id:'1',id_tax_rules_group:'28',id_country:'18',id_state:'0',zipcode_from:'0',zipcode_to:'0',id_tax:'31',behavior:'0'},{id:'2',id_tax_rules_group:'28',id_country:'8',id_state:'0',zipcode_from:'0',zipcode_to:'0',id_tax:'32',behavior:'0'}],
    taxes:[{id:'31',rate:'25'},{id:'32',rate:'20'}],contacts:[{id:'1',name:{language:'Servizio clienti'}}],
    orders:[{id:'1',module:'bankwire',payment:'Bonifico bancario'}],
  };
  const calls=[];const failures=new Map();const disabled=new Set();let serial=100;let emails=0;
  const fixture={records,calls,failures,disabled,invoiceOnCreate:false,mismatchState:false,productPriceMultiplier:1,nativeShipping:30,trackingNumber:'',paymentFromNativeTotal:false,get emails(){return emails;}};
  const respond=(res,value,status=200)=>{res.statusCode=status;res.setHeader('Content-Type','application/xml');res.setHeader('Connection','close');res.end(builder.build({prestashop:value}));};
  fixture.handler=async(req,res)=>{
    const url=new URL(req.url,'http://fixture.test');const [resource='',resourceId]=url.pathname.replace(/^\/api\/?/,'').split('/');
    const entityName=singular[resource]||resource.replace(/s$/,'');
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const parsed=chunks.length?parser.parse(Buffer.concat(chunks).toString('utf8')):{};
    const body=parsed.prestashop?.[entityName]||{};
    calls.push({method:req.method,resource,resourceId,body,params:Object.fromEntries([...url.searchParams].filter(([key])=>key!=='ws_key'))});
    const failureKey=`${req.method}:${resource}`;const failure=failures.get(failureKey)?.shift();
    if(failure==='before')return respond(res,{errors:{error:'Simulated failure'}},500);
    if(!resource)return respond(res,{api:Object.fromEntries(Object.keys(records).map(r=>[r,Object.fromEntries(['get','post','put','delete'].map(method=>[`@_${method}`,disabled.has(`${r}:${method}`)?'false':'true']))]))});
    if(url.searchParams.get('schema')){
      const sample=records[resource]?.[0]||{};const keys=resource==='orders'?['id','id_customer','id_cart','id_address_delivery','id_address_invoice','id_currency','id_lang','id_carrier','module','payment','conversion_rate','current_state','reference','total_products','total_products_wt','total_paid','total_paid_real','total_paid_tax_incl','total_paid_tax_excl','total_shipping','total_shipping_tax_incl','total_shipping_tax_excl','carrier_tax_rate','total_discounts','total_wrapping','invoice_number','shipping_number','gift','gift_message','secure_key','date_add','date_upd']:Object.keys(sample);
      return respond(res,{[entityName]:Object.fromEntries(keys.map(k=>[k,'']))});
    }
    if(!records[resource])return respond(res,{errors:{error:'Unknown resource'}},404);
    let response;
    if(req.method==='GET'){
      if(disabled.has(`${resource}:get`))return respond(res,{errors:{error:'Permission denied'}},403);
      if(resourceId){const row=records[resource].find(r=>String(r.id)===resourceId);if(row&&resource==='products'&&url.searchParams.has('price[console_catalog_incl][use_tax]')){const rate=url.searchParams.get('price[console_catalog_incl][country]')==='18'?1.25:1.2;return respond(res,{product:{...row,console_catalog_incl:(200*rate).toFixed(6),console_catalog_excl:'200.000000'}});}return row?respond(res,{[entityName]:row}):respond(res,{errors:{error:'Not found'}},404);}
      let found=[...records[resource]];
      for(const [key,value]of url.searchParams){const match=key.match(/^filter\[(.+)\]$/);if(!match)continue;const needle=value.replace(/^%?\[/,'').replace(/\]%?$/,'');found=found.filter(row=>needle.split('|').includes(String(row[match[1]]??'')));}
      if(url.searchParams.get('sort')==='[id_DESC]')found.sort((a,b)=>Number(b.id)-Number(a.id));
      const limit=url.searchParams.get('limit');if(limit){const parts=limit.split(',').map(Number);found=parts.length===2?found.slice(parts[0],parts[0]+parts[1]):found.slice(0,parts[0]);}
      return respond(res,{[resource==='order_slip'?'order_slips':resource]:{[entityName]:found}});
    }
    if(req.method==='POST'){
      if(disabled.has(`${resource}:post`))return respond(res,{errors:{error:'Permission denied'}},403);
      if(resource==='customer_threads'&&String(body.token||'').length>12)return respond(res,{errors:{error:'customer_thread.token exceeds VARCHAR(12)'}},400);
      const row={...body,id:String(++serial)};
      if(resource==='orders'){
        const cart=records.carts.find(c=>c.id===String(body.id_cart));if(!cart)return respond(res,{errors:{error:'Cart missing'}},400);
        const address=records.addresses.find(a=>a.id===String(cart.id_address_delivery));
        const rate=address.id_country==='18'?25:20;const taxId=rate===25?'31':'32';let productsIncl=0;let productsExcl=0;
        const details=[];
        for(const item of array(cart.associations?.cart_rows?.cart_row)){
          const price=records.specific_prices.find(p=>p.id_cart===cart.id&&p.id_product===item.id_product&&p.id_product_attribute===item.id_product_attribute);
          if(!price)return respond(res,{errors:{error:'Specific price missing'}},400);
          const net=Number(price.price)*fixture.productPriceMultiplier;const gross=Math.round(net*(1+rate/100)*100)/100;const quantity=Number(item.quantity);
          productsIncl+=gross*quantity;productsExcl+=net*quantity;
          const detail={id:String(++serial),id_order:row.id,product_id:item.id_product,product_attribute_id:item.id_product_attribute,product_quantity:item.quantity,unit_price_tax_excl:net.toFixed(6),unit_price_tax_incl:gross.toFixed(6),total_price_tax_excl:(net*quantity).toFixed(6),total_price_tax_incl:(gross*quantity).toFixed(6),associations:{taxes:{tax:{id:taxId}}}};
          records.order_details.push(detail);details.push({id:detail.id,product_id:detail.product_id,product_attribute_id:detail.product_attribute_id,product_quantity:detail.product_quantity});
        }
        const nativeShipping=fixture.nativeShipping;
        Object.assign(row,{id_customer:cart.id_customer,id_address_delivery:cart.id_address_delivery,id_address_invoice:cart.id_address_invoice,id_carrier:cart.id_carrier==='0'?'2':cart.id_carrier,reference:`TEST${row.id}`,gift:cart.gift,gift_message:cart.gift_message,shipping_number:fixture.trackingNumber||{'@_notFilterable':'true'},secure_key:'fixture-secure-key',date_add:'2026-12-01 10:00:00',date_upd:'2026-12-01 10:00:00',current_state:fixture.mismatchState?'8':'12',invoice_number:fixture.invoiceOnCreate?'1':'0',total_paid:(productsIncl+nativeShipping).toFixed(2),total_paid_real:body.total_paid,total_products:(Math.round(productsExcl*100)/100).toFixed(6),total_products_wt:productsIncl.toFixed(2),total_paid_tax_incl:(productsIncl+nativeShipping).toFixed(2),total_paid_tax_excl:(productsExcl+nativeShipping/(1+rate/100)).toFixed(2),total_shipping:nativeShipping.toFixed(6),total_shipping_tax_incl:nativeShipping.toFixed(6),total_shipping_tax_excl:(nativeShipping/(1+rate/100)).toFixed(6),total_discounts:'0',total_wrapping:'0',associations:{order_rows:{order_row:details}}});
        records.order_carriers.push({id:String(++serial),id_order:row.id,id_carrier:row.id_carrier,id_order_invoice:'0',weight:'1',shipping_cost_tax_incl:row.total_shipping_tax_incl,shipping_cost_tax_excl:row.total_shipping_tax_excl,tracking_number:fixture.trackingNumber});emails++;
        records.order_payments.push({id:String(++serial),order_reference:row.reference,id_currency:body.id_currency,amount:fixture.paymentFromNativeTotal?row.total_paid:body.total_paid,payment_method:body.payment,conversion_rate:'1',transaction_id:'',date_add:'2026-12-01 10:00:00'});
      }
      if(resource==='order_histories'){
        const order=records.orders.find(o=>o.id===body.id_order);if(order)order.current_state=body.id_order_state;
        if(url.searchParams.get('sendemail')==='1')emails++;
      }
      records[resource].push(row);response={[entityName]:row};
    }else if(req.method==='PUT'){
      if(disabled.has(`${resource}:put`))return respond(res,{errors:{error:'Permission denied'}},403);
      const row=records[resource].find(r=>r.id===resourceId);if(!row)return respond(res,{errors:{error:'Not found'}},404);
      const oldState=row.current_state;
      // Native WS PUT is replacement: omitted optional scalar fields are nulled.
      for(const key of Object.keys(row))if(key!=='id'&&key!=='associations'&&!(key in body))row[key]='';
      const updates={...body};
      if(resource==='orders'&&'current_state' in body){
        if(String(body.current_state)==='0'){updates.current_state=oldState;}
        else {records.order_histories.push({id:String(++serial),id_order:row.id,id_order_state:String(body.current_state)});emails++;}
      }
      Object.assign(row,updates);
      if(resource==='orders'&&'shipping_number' in body){const carrier=records.order_carriers.find(c=>c.id_order===row.id);if(carrier)carrier.tracking_number=String(body.shipping_number||'');}
      response={[entityName]:row};
    }else return respond(res,{errors:{error:'Unsupported method'}},405);
    if(failure==='after-unreadable'){failures.set(`GET:${resource}`,['before']);return respond(res,{errors:{error:'Simulated response and verification lost after commit'}},500);}
    if(failure==='after')return respond(res,{errors:{error:'Simulated response lost after commit'}},500);
    return respond(res,response);
  };
  return fixture;
}
