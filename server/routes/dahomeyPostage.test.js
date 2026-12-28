import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomUUID,sign} from 'node:crypto';
import express from 'express';
import {createPostageRoute} from './dahomeyPostage.js';

test('DaHomey authenticates the full body, rejects stale and replayed requests and scopes actions',async()=>{
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 const seen=new Set(),calls=[];
 const db={query:async(_sql,[nonce])=>{
  if(seen.has(nonce))return {rows:[]};
  seen.add(nonce);return {rows:[{id:nonce}]};
 }};
 const service={enabled:true,live:false,initialize:async()=>true,checkProviders:async()=>true,handle:async(...args)=>{calls.push(args);return {orders:[]}}};
 const app=express();
 const path='/api/dahomey/postage/v1';
 const route=createPostageRoute(db,{publicKey:publicKey.export({type:'spki',format:'der'}).toString('base64'),service});
 app.post(path,express.raw({type:'application/json'}),route.handle);
 const server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s))});
 try{
  const msg={aud:'tshirtbrothers.com'+path,time:Date.now(),nonce:randomUUID(),buyer:'b'.repeat(64),action:'status',data:{}};
  const post=async(message,signed=message)=>{
   const signature=sign(null,Buffer.from(JSON.stringify(signed)),privateKey).toString('base64url');
   return fetch('http://127.0.0.1:'+server.address().port+path,{method:'POST',headers:{'Content-Type':'application/json','X-DaHomey-Signature':signature},body:JSON.stringify(message)});
  };
  for(const change of [{aud:'wrong'},{time:Date.now()-90000},{action:'buy'},{buyer:'bad'}]){
   assert.equal((await post({...msg,...change})).status,403);
  }
  assert.equal((await post({...msg,action:'quote'},msg)).status,403);
  assert.equal(seen.size,0);
  assert.equal((await post(msg)).status,200);
  assert.equal((await post(msg)).status,409);
  assert.deepEqual(calls,[[msg.buyer,'status',{}]]);
 }finally{await new Promise(r=>server.close(r))}
});
