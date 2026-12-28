// The TShirtBrothers EasyPost flow with a separate, account-bound checkout.
// A browser can choose a quoted rate. Only verified Stripe payments fund labels.
import {randomUUID} from 'node:crypto';
export class AccountError extends Error{constructor(message,status=400){super(message);this.status=status}}

const schema=`CREATE TABLE IF NOT EXISTS dh_postage_nonces (
 id uuid PRIMARY KEY, used_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS dh_postage_orders (
 id uuid PRIMARY KEY, buyer text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), live boolean NOT NULL,
 shipment text UNIQUE NOT NULL, rates jsonb NOT NULL, choice text,
 checkout text UNIQUE, payment text UNIQUE, tracking text,
 state text NOT NULL DEFAULT 'quoted', due timestamptz, attempted timestamptz,
 lease uuid
);
CREATE INDEX IF NOT EXISTS dh_postage_buyer ON dh_postage_orders(buyer,created_at DESC);
CREATE INDEX IF NOT EXISTS dh_postage_due ON dh_postage_orders(due) WHERE due IS NOT NULL;`;
const invalid=(message='Check the postage details.',status=400)=>{throw new AccountError(message,status)};
const uuid=id=>typeof id==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id);
const validId=(v,prefix)=>typeof v==='string'&&v.startsWith(prefix)&&/^[a-zA-Z0-9_-]{6,150}$/.test(v);
const text=(v,max=60)=>typeof v==='string'&&v.trim()&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v)?v.trim():invalid();
function address(raw){
 const {name,street1,street2,city,state,zip}=raw||{};
 if(!/^[A-Z]{2}$/.test(text(state,2).toUpperCase())||!/^\d{5}(-\d{4})?$/.test(text(zip,10)))invalid('Enter a two-letter state and US ZIP code.');
 return {name:text(name),street1:text(street1),street2:street2?text(street2):'',city:text(city),state:state.toUpperCase(),zip,country:'US'};
}
function parcel(raw){
 const result={};
 for(const [name,max] of [['weight',1120],['length',108],['width',108],['height',108]]){
  const n=raw?.[name];
  if(!Number.isFinite(n)||n<0.01||n>max)invalid('Check weight in ounces and dimensions in inches.');
  result[name]=n;
 }
 return result;
}
function rateOf(rate){
 if(!validId(rate?.id,'rate_')||rate.currency!=='USD'||!/^\d{1,4}\.\d{2}$/.test(rate.rate))return null;
 const cents=Number(rate.rate.replace('.',''));
 if(cents<50||cents>999999||!rate.carrier||!rate.service)return null;
 return {id:rate.id,cents,carrier:text(rate.carrier),service:text(rate.service),days:Number.isInteger(rate.delivery_days)?rate.delivery_days:null};
}
const chosen=row=>row.rates.find(r=>r.id===row.choice);
const checkoutUrl=url=>typeof url==='string'&&url.startsWith('https://checkout.stripe.com/')?url:invalid('Checkout is temporarily unavailable.',503);

class OrderMismatch extends Error{}
class ProviderError extends Error{
 constructor(status){super('Postage provider unavailable');this.status=status}
}
export class Postage{
 constructor(db,{env=process.env,fetcher=fetch,getShippingClient}={}){
  this.db=db;this.fetcher=fetcher;this.getShippingClient=getShippingClient;
  this.stripe=(env.STRIPE_SECRET_KEY||'').trim();
  this.easy=(env.EASYPOST_API_KEY||'').trim();
  this.origin='https://dahomey.app';
  this.enabled=Boolean(db&&env.DAHOMEY_POSTAGE_DISABLED!=='1'&&this.stripe&&this.easy);
  this.live=null;
  this.reason=!this.stripe?'stripe-setup':!this.easy?'shipping-setup':'disabled';
 }
 async initialize(){
  if(!this.db)return false;
  await this.db.query(schema);
  return true;
 }
 async request(url,headers,body){
  const r=await this.fetcher(url,{method:body?'POST':'GET',headers,body,redirect:'error',signal:AbortSignal.timeout(18000)});
  if(!r.ok)throw new ProviderError(r.status);
  return r.json();
 }
 async easyPost(path,body){
  if(this.getShippingClient){
   // Use the same client and account as store shipping. No administrator
   // token, store order ID or store fulfillment endpoint is involved.
   const {Shipment}=this.getShippingClient();
   try{
    if(path==='')return await Shipment.create(body.shipment);
    const id=path.split('/')[1];
    if(path.endsWith('/buy'))return await Shipment.buy(id,body.rate.id);
    return await Shipment.retrieve(id);
   }catch(err){throw new ProviderError(err.statusCode||502)}
  }
  return this.request('https://api.easypost.com/v2/shipments'+path,{
   Authorization:'Basic '+Buffer.from(this.easy+':').toString('base64'),'Content-Type':'application/json'
  },body?JSON.stringify(body):undefined);
 }
 stripeApi(path,values,key){
  const headers={Authorization:'Bearer '+this.stripe,'Stripe-Version':'2024-06-20'};
  if(values){headers['Content-Type']='application/x-www-form-urlencoded';headers['Idempotency-Key']=key}
  return this.request('https://api.stripe.com/v1/'+path,headers,values?new URLSearchParams(values):undefined);
 }
 async shippingMode(){
  const client=this.getShippingClient();
  // EasyPost defaults to purchased shipments only. A new account may have
  // quotes but no purchases. Never create or buy a shipment from a probe.
  for(const purchased of [false,true]){
   try{
    const page=await client.Shipment.all({purchased,page_size:5});
    const first=(page.shipments||page)[0];
    if(!first)continue;
    const mode=first.mode||first.rates?.[0]?.mode||first.parcel?.mode;
    if(mode)return mode;
    if(first.id)return (await client.Shipment.retrieve(first.id)).mode;
   }catch{}
  }
  try{
   const page=await client.Address.all({page_size:5});
   return (page.addresses||page)[0]?.mode;
  }catch{return null}
 }
 async checkProviders(){
  // Provider responses are authoritative. Keep only mode flags. A key name
  // or prefix cannot establish whether a label or charge would be real.
  const get=async(url,authorization,field)=>{
   try{
    const r=await this.fetcher(url,{headers:{Authorization:authorization},redirect:'error',signal:AbortSignal.timeout(9000)});
    if(!r.ok){await r.body?.cancel();return null}
    return field(await r.json());
   }catch{return null}
  };
  const [paid,shipping]=await Promise.all([
   get('https://api.stripe.com/v1/balance','Bearer '+this.stripe,d=>d.livemode),
   this.getShippingClient?this.shippingMode():get('https://api.easypost.com/v2/shipments?purchased=false&page_size=5','Basic '+Buffer.from(this.easy+':').toString('base64'),d=>d.shipments?.[0]?.mode)
  ]);
  this.live=null;
  if(typeof paid!=='boolean'){this.reason='stripe-check';return false}
  if(!['test','production'].includes(shipping)){this.reason='shipping-check';return false}
  if(paid!==(shipping==='production')){
   this.reason=paid?'shipping-test':'stripe-test';
   return false;
  }
  this.live=paid;
  this.reason='ready';
  return true;
 }
 async quote(buyer,data){
  const shipment={from_address:address(data.from),to_address:address(data.to),parcel:parcel(data.parcel),options:{label_format:'PDF'}};
  const result=await this.easyPost('',{shipment});
  if(!validId(result?.id,'shp_')||result.mode!==(this.live?'production':'test'))invalid('Check postage provider settings.',503);
  const rates=(result.rates||[]).map(rateOf).filter(Boolean).sort((a,b)=>a.cents-b.cents);
  if(!rates.length)invalid('No US rates found. Check both addresses and package measurements.');
  const id=randomUUID();
  await this.db.query('INSERT INTO dh_postage_orders(id,buyer,live,shipment,rates) VALUES($1,$2,$3,$4,$5)',[id,buyer,this.live,result.id,JSON.stringify(rates)]);
  return {id,rates};
 }
 async checkout(buyer,{id,rate}){
  if(!uuid(id)||!validId(rate,'rate_'))invalid();
  const row=(await this.db.query(`UPDATE dh_postage_orders SET choice=$3
    WHERE id=$1 AND buyer=$2 AND live=$4 AND state='quoted' AND (choice IS NULL OR choice=$3)
    AND created_at>now()-interval '10 minutes' AND EXISTS (SELECT 1 FROM jsonb_array_elements(rates) r WHERE r->>'id'=$3)
    RETURNING *`,[id,buyer,rate,this.live])).rows[0];
  if(!row)invalid('Quote expired or already used. Check your labels before starting again.',409);
  const pick=chosen(row),target=this.origin+'/#app=post-office&folder=postage';
  const session=await this.stripeApi('checkout/sessions',{
   mode:'payment','payment_method_types[0]':'card',client_reference_id:id,'metadata[postage]':id,
   'payment_intent_data[metadata][postage]':id,success_url:target,cancel_url:target,
   expires_at:String(Math.floor(new Date(row.created_at).getTime()/1000)+2700),
   'line_items[0][quantity]':'1','line_items[0][price_data][currency]':'usd',
   'line_items[0][price_data][unit_amount]':String(pick.cents),
   'line_items[0][price_data][product_data][name]':'DaHomey Post Office · '+pick.carrier+' '+pick.service
  },'postage-'+id);
  if(!validId(session?.id,'cs_')||session.livemode!==this.live)invalid('Checkout is temporarily unavailable.',503);
  const url=checkoutUrl(session.url);
  const saved=await this.db.query(`UPDATE dh_postage_orders SET checkout=$2,state='pending',due=now()+interval '30 seconds'
   WHERE id=$1 AND state='quoted' RETURNING id`,[id,session.id]);
  if(!saved.rows.length)invalid('Checkout already opened. Review your labels.',409);
  return {url};
 }
 async session(row){
  const s=await this.stripeApi('checkout/sessions/'+row.checkout+'?expand%5B%5D=payment_intent.latest_charge');
  if(s.id!==row.checkout||s.client_reference_id!==row.id||s.metadata?.postage!==row.id||s.livemode!==this.live||s.mode!=='payment'||s.currency!=='usd'||s.amount_total!==chosen(row).cents)throw new OrderMismatch('Checkout mismatch');
  return s;
 }
 async save(row,state,wait=null,tracking=null){
  const result=await this.db.query(`UPDATE dh_postage_orders SET state=$3,tracking=$4,payment=$5,
   due=$6,lease=NULL WHERE id=$1 AND lease=$2 RETURNING id`,
   [row.id,row.lease,state,tracking,row.payment,wait===null?null:new Date(Date.now()+wait)]);
  if(!result.rows.length)throw new Error('Claim expired');
 }
 async refund(row){
  // Confirmed failure only. Retry a timed-out refund using the same Stripe key.
  const r=await this.stripeApi('refunds',{payment_intent:row.payment,'metadata[postage]':row.id},'refund-'+row.id);
  if(r.payment_intent!==row.payment||r.currency!=='usd'||r.amount!==chosen(row).cents||r.status!=='succeeded')return this.save(row,'review');
  return this.save(row,'refunded');
 }
 async shipment(row){
  const s=await this.easyPost('/'+row.shipment);
  if(s.id!==row.shipment||s.mode!==(this.live?'production':'test'))throw new OrderMismatch('Shipment mismatch');
  return s;
 }
 async finish(row,s){
  if(s.id!==row.shipment||!s.postage_label||!s.tracking_code||s.selected_rate?.id!==row.choice)return this.save(row,'review');
  return this.save(row,'ready',null,text(s.tracking_code,130));
 }
 async advance(row){
  if(row.state==='refunding'){
   if(Date.now()-new Date(row.created_at).getTime()>86400000)return this.save(row,'review');
   return this.refund(row);
  }
  if(row.state==='buying'){
   // A lost response could mean a real charge. Inspect, never submit a second buy.
   const s=await this.shipment(row);
   if(s.postage_label)return this.finish(row,s);
   return this.save(row,'review');
  }
  const s=await this.session(row);
  if(s.status==='expired')return this.save(row,'expired');
  if(s.status==='open')return this.save(row,'pending',60000);
  const p=s.payment_intent,charge=p?.latest_charge,cents=chosen(row).cents;
  if(s.status!=='complete'||s.payment_status!=='paid'||!validId(p?.id,'pi_')||
     p.status!=='succeeded'||p.metadata?.postage!==row.id||p.amount_received!==cents||
     p.currency!=='usd'||p.livemode!==this.live||charge?.payment_intent!==p.id||
     !charge.paid||!charge.captured||charge.amount_captured!==cents||charge.amount_refunded!==0||charge.disputed!==false)
   return this.save(row,'review');
  row.payment=p.id;
  const shipment=await this.shipment(row);
  if(shipment.postage_label)return this.finish(row,shipment);
  const rate=rateOf(shipment.rates?.find(r=>r.id===row.choice));
  if(!rate||rate.cents!==cents||rate.carrier!==chosen(row).carrier||rate.service!==chosen(row).service)
   return this.save(row,'refunding',0);
  // Commit the one-way transition before spending money. Only this lease can spend.
  const claimed=await this.db.query(`UPDATE dh_postage_orders SET state='buying',payment=$3,attempted=now(),
    due=now()+interval '2 minutes' WHERE id=$1 AND lease=$2 AND state='pending' AND attempted IS NULL RETURNING id`,
    [row.id,row.lease,p.id]);
  if(!claimed.rows.length)return;
  let bought;
  try{bought=await this.easyPost('/'+row.shipment+'/buy',{rate:{id:row.choice}})}
  catch(err){
   if(err instanceof ProviderError&&[400,402,403,422].includes(err.status)){
    const verify=await this.shipment(row);
    if(verify.postage_label)return this.finish(row,verify);
    return this.save(row,'refunding',0);
   }
   throw err;
  }
  return this.finish(row,bought);
 }
 async process(id,buyer){
  const args=[randomUUID()];
  const scope=buyer?' AND id=$2 AND buyer=$3 AND lease IS NULL':' AND due<=now()';
  if(buyer)args.push(id,buyer);
  args.push(this.live);
  const row=(await this.db.query(`UPDATE dh_postage_orders SET lease=$1,due=now()+interval '2 minutes'
   WHERE id=(SELECT id FROM dh_postage_orders WHERE state IN ('pending','buying','refunding')
   AND live=$`+args.length+scope+` ORDER BY due LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`,args)).rows[0];
  if(!row)return false;
  try{await this.advance(row)}catch(e){
   if(e instanceof OrderMismatch||Date.now()-new Date(row.created_at).getTime()>86400000){
    await this.save(row,'review');return true;
   }
   // The original state and lease timeout are durable across a process restart.
   console.warn('Postage reconciliation deferred',row.id);
  }
  return true;
 }
 async tick(){
  if(!this.enabled||typeof this.live!=='boolean'||this.busy)return;
  this.busy=true;
  try{
   await this.db.query("DELETE FROM dh_postage_nonces WHERE used_at<now()-interval '5 minutes'");
   await this.db.query(`DELETE FROM dh_postage_orders WHERE state IN ('quoted','expired') AND created_at<now()-interval '1 day'`);
   for(let i=0;i<12&&await this.process();i++){}
  }finally{this.busy=false}
 }
 async list(buyer){
  if(!this.enabled||typeof this.live!=='boolean')return {enabled:false,orders:[]};
  const orders=(await this.db.query(`SELECT * FROM dh_postage_orders WHERE buyer=$1 AND live=$2
   AND state NOT IN ('quoted','expired') ORDER BY created_at DESC LIMIT 50`,[buyer,this.live])).rows.map(r=>{
   const {cents,carrier,service}=chosen(r);
   return {id:r.id,state:r.state,created:r.created_at,cents,carrier,service,tracking:r.tracking};
  });
  return {enabled:true,test:!this.live,orders};
 }
 async label(row){
  const s=await this.shipment(row),label=s.postage_label;
  if(!label||s.tracking_code!==row.tracking||s.selected_rate?.id!==row.choice)invalid('Label unavailable.',409);
  const url=new URL(label.label_pdf_url||label.label_url);
  if(url.protocol!=='https:'||url.username||url.password||url.port||
     !/^(files\.easypost\.com|easypost-files\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com)$/.test(url.hostname))invalid('Printing is unavailable. Contact support.',502);
  const r=await this.fetcher(url,{redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!r.ok||Number(r.headers.get('Content-Length'))>5242880)invalid('Label unavailable.',502);
  const chunks=[];let size=0;
  for await(const chunk of r.body){
   size+=chunk.length;if(size>5242880)invalid('Label too large.',502);chunks.push(chunk);
  }
  const data=Buffer.concat(chunks);
  if(data.subarray(0,5).toString()!=='%PDF-')invalid('Label is not a PDF.',502);
  return data;
 }
 async handle(buyer,action,data){
  try{
   if(action==='status')return await this.list(buyer);
   if(!this.enabled||typeof this.live!=='boolean')invalid('Postage checkout is not configured.',503);
   if(!data||typeof data!=='object'||Array.isArray(data))invalid();
   if(action==='quote')return await this.quote(buyer,data);
   if(action==='checkout')return await this.checkout(buyer,data);
   if(!uuid(data.id))invalid();
   const row=(await this.db.query('SELECT * FROM dh_postage_orders WHERE buyer=$1 AND id=$2 AND live=$3',[buyer,data.id,this.live])).rows[0];
   if(!row)invalid('Order unavailable.',404);
   if(action==='check'){await this.process(row.id,buyer);return await this.list(buyer)}
   if(action==='resume'&&row.state==='pending'){
    const session=await this.session(row);
    if(session.status==='open')return {url:checkoutUrl(session.url)};
    invalid('Checkout closed. Refresh your labels.',409);
   }
   if(action==='label'&&row.state==='ready')return await this.label(row);
   invalid('Order unavailable.',404);
  }catch(e){
   if(e instanceof AccountError)throw e;
   if(action==='quote'&&e instanceof ProviderError&&[400,422].includes(e.status))invalid('Check your addresses and package measurements.');
   invalid('Postage service unavailable. Check your labels before trying again.',502);
  }
 }
}
