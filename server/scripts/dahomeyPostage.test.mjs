import {test,before,after} from 'node:test';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {Postage} from '../services/dahomeyPostage.js';
import {fixture,parcelRequest,env} from './dahomeyPostageFixture.mjs';
const pg=new PGlite(),buyer=randomUUID(),other=randomUUID();
const db={query:(sql,args)=>args?pg.query(sql,args):pg.exec(sql)};
before(async()=>{
 await new Postage(db).initialize();
});
after(()=>pg.close());
function setup(){
 const f=fixture(),service=new Postage(db,f);service.live=false;
 const call=(action,data,who=buyer)=>service.handle(who,action,data);
 async function start(){
  const {id}=await call('quote',parcelRequest);
  await call('checkout',{id,rate:'rate_low'});return {id};
 }
 return {...f,call,service,start};
}
test('missing credentials and disabled payment modes never send addresses or start checkout',async()=>{
 for(const values of [{},{...env,DAHOMEY_POSTAGE_DISABLED:'1'},{...env,EASYPOST_API_KEY:''},{...env,STRIPE_SECRET_KEY:''}]){
  const f=fixture(),s=new Postage(db,{...f,env:values});
  assert.equal((await s.list(buyer)).enabled,false);
  await assert.rejects(s.handle(buyer,'quote',parcelRequest),{status:503});
  assert.equal(f.stats.calls,0);
 }
});
test('quotes are private, buyer cannot choose price and checkout does not buy unpaid labels',async()=>{
 const {call,stats,pay,shipments}=setup();
 await assert.rejects(call('quote',{...parcelRequest,parcel:{weight:-1}}),{status:400});
 assert.equal(stats.calls,0);
 const {id,rates}=await call('quote',parcelRequest);
 assert.deepEqual(rates.map(r=>r.cents),[625,1085]);
 const order={id,rate:'rate_low',cents:1},get={id};
 await assert.rejects(call('checkout',order,other),{status:409});
 await assert.rejects(call('checkout',{id,rate:'rate_fake'}),{status:409});
 const session=await call('checkout',order);
 assert.equal(new URL(session.url).origin,'https://checkout.stripe.com');
 await assert.rejects(call('checkout',order),{status:409});
 assert.deepEqual(await call('resume',get),session);
 assert.equal((await call('check',get)).orders[0].state,'pending');
 assert.equal(stats.buys,0);assert.equal((await call('status',{},other)).orders.length,0);
 for(const action of ['resume','check','label'])await assert.rejects(call(action,get,other),{status:404});
 pay();
 await Promise.all([call('check',get),call('check',get)]);
 const orders=(await call('status')).orders;
 assert.equal(orders[0].state,'ready');assert.equal(stats.buys,1);
 assert.equal(orders[0].tracking,'TRACK-FIXTURE-123');
 assert.ok(!JSON.stringify(orders).includes('https://'));
 assert.match(String(await call('label',get)),/^%PDF-/);
 await assert.rejects(call('label',get,other),{status:404});
 [...shipments.values()][0].postage_label.label_pdf_url='https://example.test/private';
 await assert.rejects(call('label',get),{status:502});
});
test('mismatched reference, price, mode or refunded payment cannot fund a label',async()=>{
 const {call,pay,start,stats}=setup();
 for(const change of [s=>s.amount_total++,s=>s.client_reference_id=other,s=>s.livemode=true,s=>s.payment_intent.latest_charge.amount_refunded=625,s=>s.payment_status='unpaid']){
  const order=await start();
  change(pay());await call('check',order);
  assert.equal(stats.buys,0);
  assert.equal((await call('status')).orders[0].state,'review');
 }
});
test('a lost purchase response is reconciled after restart without a second purchase',async()=>{
 const f=setup(),order=await f.start();f.pay();f.flags.lost=true;
 await f.call('check',order);assert.equal(f.stats.buys,1);
 await pg.query('UPDATE dh_postage_orders SET due=now() WHERE id=$1',[order.id]);
 const next=new Postage(db,f);next.live=false;await next.tick();
 assert.equal((await f.call('status')).orders[0].state,'ready');assert.equal(f.stats.buys,1);
});
test('failed carrier purchase refunds a verified charge once even if the buyer never returns',async()=>{
 const f=setup(),order=await f.start();f.pay();f.flags.decline=true;
 await pg.query('UPDATE dh_postage_orders SET due=now() WHERE id=$1',[order.id]);
 await f.service.tick();await f.service.tick();
 assert.equal((await f.call('status')).orders[0].state,'refunded');
 assert.equal(f.stats.buys,1);assert.equal(f.stats.refunds,1);
});
test('provider modes come from both APIs and mismatches never allow checkout',async()=>{
 for(const [paid,shipping,ok] of [[true,'production',true],[false,'test',true],[true,'test',false],[false,'production',false],[true,null,false],[undefined,'production',false]]){
  const s=new Postage(db,{env:{STRIPE_SECRET_KEY:'sample-stripe',EASYPOST_API_KEY:'sample-postage'},fetcher:async(url,options)=>{
   assert.equal(options.redirect,'error');
   assert.equal(options.body,undefined);
   return Response.json(url.includes('stripe.com')?{livemode:paid}:{shipments:[{mode:shipping}]});
  }});
  assert.equal(await s.checkProviders(),ok);
  assert.equal(s.live,ok?paid:null);
  if(!ok)await assert.rejects(s.handle(buyer,'quote',parcelRequest),{status:503});
 }
});
test('store client checks an unpurchased quote before the first sale, without creating or buying anything',async()=>{
 const events=[];
 const f=fixture();
 const getShippingClient=()=>({Shipment:{
  all:async input=>{events.push(input);return {shipments:input.purchased?[]:[{mode:'test'}]}},
  create:async data=>(await f.fetcher('https://api.easypost.com/v2/shipments',{headers:{Authorization:'Basic '+Buffer.from(env.EASYPOST_API_KEY+':').toString('base64')},body:JSON.stringify({shipment:data}),redirect:'error'})).json(),
  retrieve:async id=>f.shipments.get(id),
  buy:async (id,rateId)=>({...f.shipments.get(id),selected_rate:{id:rateId},tracking_code:'TRACK-SDK',postage_label:{label_url:'https://files.easypost.com/label.pdf'}})
 }});
 const s=new Postage(db,{env,getShippingClient,fetcher:(url,opt)=>url.endsWith('/balance')?Response.json({livemode:false}):f.fetcher(url,opt)});
 assert.equal(await s.checkProviders(),true);
 assert.deepEqual(events,[{purchased:false,page_size:5}]);
 assert.equal(f.shipments.size,0);
 const {id}=await s.handle(buyer,'quote',parcelRequest);
 await s.handle(buyer,'checkout',{id,rate:'rate_low'});
 f.pay();await s.handle(buyer,'check',{id});
 assert.equal((await s.list(buyer)).orders[0].tracking,'TRACK-SDK');
});
