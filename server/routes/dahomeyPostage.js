// A dedicated signed endpoint, separate from store administrator routes.
// Only the DaHomey server holds the signing key. No store credentials cross sites.
import {createPublicKey,verify} from 'node:crypto';
import {Postage,AccountError} from '../services/dahomeyPostage.js';

const productionKey='MCowBQYDK2VwAyEAkEiUfJ2SdF8R/NMp9QenbXBgHF2DmKrzpMa5aWFWoIs=';
const operations=new Set(['status','check','resume','label','quote','checkout','health']);
const audience='tshirtbrothers.com/api/dahomey/postage/v1';
export function acceptSigned(raw,signature,key,now=Date.now()){
 if(!Buffer.isBuffer(raw)||raw.length>8192||typeof signature!=='string'||!/^[\w-]{86}$/.test(signature))return null;
 try{
  if(!verify(null,raw,key,Buffer.from(signature,'base64url')))return null;
  const o=JSON.parse(raw.toString());
  if(o.aud!==audience||!Number.isSafeInteger(o.time)||Math.abs(o.time-now)>60000||
   typeof o.nonce!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(o.nonce)||
   !operations.has(o.action)||typeof o.buyer!=='string'||!/^[a-f0-9]{64}$/.test(o.buyer))return null;
  return o;
 }catch{return null}
}

export function createPostageRoute(db,{publicKey=productionKey,getShippingClient,service=new Postage(db,{getShippingClient})}={}){
 const key=createPublicKey({key:Buffer.from(publicKey,'base64'),format:'der',type:'spki'});
 let ready;
 function initialize(){
  return ready??=service.initialize().catch(()=>{ready=null;throw Error('Storage unavailable')});
 }
 async function tick(){
  if(!service.enabled)return;
  try{await initialize();if((await health()).ok)await service.tick()}catch{console.warn('DaHomey postage worker deferred')}
 }
 let probe,until=0;
 async function health(){
  if(!service.enabled)return {ok:false,mode:'off',reason:service.reason};
  if(!probe||Date.now()>until){
   until=Date.now()+300000;
   probe=service.checkProviders().catch(()=>false);
  }
  const ok=await probe;
  return {ok,mode:ok?(service.live?'live':'test'):'off',reason:service.reason};
 }
 async function handle(req,res){
  res.set('Cache-Control','private, no-store');
  const request=acceptSigned(req.body,req.get('X-DaHomey-Signature'),key);
  if(!request)return res.status(403).json({error:'Signed request required.'});
  try{
   await initialize();
   const {nonce,action,buyer,data}=request;
   const used=await db.query('INSERT INTO dh_postage_nonces (id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id',[nonce]);
   if(!used.rows.length)return res.status(409).json({error:'Request already processed.'});
   if(action==='health')return res.json(await health());
   if(!(await health()).ok) return action==='status'?res.json({enabled:false,orders:[]}):res.status(503).json({error:'Postage is temporarily unavailable.'});
   const result=await service.handle(buyer,action,data);
   if(action==='label')return res.type('application/pdf').attachment('DaHomey-label.pdf').send(result);
   return res.json(result);
  }catch(err){
   if(err instanceof AccountError)return res.status(err.status).json({error:err.message});
   return res.status(503).json({error:'Postage is temporarily unavailable.'});
  }
 }
 return {handle,tick};
}
