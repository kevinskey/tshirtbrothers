import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
export const parcel={length:10,width:8,height:3,weight:16};
export const from={name:'Test Sender',street1:'1 First St',city:'Atlanta',state:'GA',zip:'30301'};
export const to={name:'Test Recipient',street1:'2 Second St',city:'Fairburn',state:'GA',zip:'30213'};
export const parcelRequest={from,to,parcel};
export const env={STRIPE_SECRET_KEY:'sk_test_fixture',EASYPOST_API_KEY:'EZTKfixture',PUBLIC_ORIGIN:'https://dahomey.app',POSTAGE_MODE:'test'};
export function fixture(){
 const shipments=new Map(),sessions=new Map();
 const stats={buys:0,calls:0,refunds:0},flags={};
 const fetcher=async(raw,options)=>{
  stats.calls++;
  const u=new URL(raw),path=u.pathname,params=options.body;
  assert.equal(options.redirect,'error');
  if(u.hostname==='files.easypost.com'){
   assert.equal(options.headers,undefined);
   return new Response('%PDF-1.4\nSynthetic label\n%%EOF');
  }
  if(u.hostname==='api.easypost.com'){
   assert.equal(options.headers.Authorization,'Basic '+Buffer.from(env.EASYPOST_API_KEY+':').toString('base64'));
   if(path==='/v2/shipments'){
    const {shipment}=JSON.parse(params);
    assert.equal(shipment.from_address.name,from.name);
    assert.equal(shipment.to_address.name,to.name);
    assert.equal(shipment.options.label_format,'PDF');
    assert.deepEqual(shipment.parcel,parcel);
    const rates=[{id:'rate_high',carrier:'USPS',currency:'USD',rate:'10.85',service:'Priority',delivery_days:2},
     {id:'rate_low',carrier:'USPS',currency:'USD',rate:'6.25',service:'GroundAdvantage',delivery_days:4},
     {id:'rate_bad',carrier:'USPS',currency:'CAD',rate:'1.00',service:'other'}];
    const id='shp_'+randomUUID();
    const s={id,mode:'test',rates};
    shipments.set(id,s);return Response.json(s);
   }
   const shipment=shipments.get(path.split('/')[3]);
   if(path.endsWith('/buy')){
    stats.buys++;
    const {rate}=JSON.parse(params);
    assert.equal(rate.id,'rate_low');
    if(flags.decline)return Response.json({error:'private carrier message'},{status:422});
    Object.assign(shipment,{selected_rate:rate,tracking_code:'TRACK-FIXTURE-123',postage_label:{label_pdf_url:'https://files.easypost.com/label.pdf'}});
    if(flags.lost)throw Error('Lost response');
   }
   return Response.json(shipment);
  }
  assert.equal(u.hostname,'api.stripe.com');
  assert.equal(options.headers.Authorization,'Bearer '+env.STRIPE_SECRET_KEY);
  if(path==='/v1/checkout/sessions'){
   const id='cs_test_'+randomUUID(),order=params.get('client_reference_id');
   assert.equal(options.headers['Idempotency-Key'],'postage-'+order);
   assert.equal(params.get('metadata[postage]'),order);
   assert.equal(params.get('payment_intent_data[metadata][postage]'),order);
   assert.equal(params.get('line_items[0][price_data][unit_amount]'),'625');
   assert.equal(params.get('success_url'),env.PUBLIC_ORIGIN+'/#app=post-office&folder=postage');
   const session={id,livemode:false,mode:'payment',currency:'usd',amount_total:625,client_reference_id:order,metadata:{postage:order},status:'open',payment_status:'unpaid',url:'https://checkout.stripe.com/c/pay/'+id};
   sessions.set(id,session);return Response.json(session);
  }
  if(path==='/v1/refunds'){
   stats.refunds++;assert.equal(options.headers['Idempotency-Key'],'refund-'+params.get('metadata[postage]'));
   return Response.json({payment_intent:params.get('payment_intent'),currency:'usd',amount:625,status:'succeeded'});
  }
  assert.equal(u.searchParams.get('expand[]'),'payment_intent.latest_charge');
  return Response.json(sessions.get(path.split('/').at(-1)));
 };
 function pay(){
  const s=[...sessions.values()].at(-1),id='pi_'+randomUUID();
  s.status='complete';s.payment_status='paid';
  s.payment_intent={id,status:'succeeded',metadata:s.metadata,amount_received:625,currency:'usd',livemode:false,
   latest_charge:{payment_intent:id,paid:true,captured:true,amount_captured:625,amount_refunded:0,disputed:false}};
  return s;
 }
 return {env,fetcher,stats,pay,flags,shipments,sessions};
}
