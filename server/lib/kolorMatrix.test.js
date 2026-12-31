import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filmPurchase, upgradeSupplierConfig } from './kolorMatrix.js';
import { DEFAULT_PRICING } from './shopPricingDefaults.js';
import { quote, priceDecorated, validatePricing, PricingInputError } from './shopPricing.js';
import { readPricing, savePricing } from '../services/shopPricing.js';

const fresh = () => structuredClone(DEFAULT_PRICING);
function legacy(){
  const old = fresh();
  delete old.kolormatrix;
  old.services.g22.supplierCosts=[6.534,null,null];
  old.services.g34.supplierCosts=[null,null,null];
  for (const roll of ['g22','g34']) old.services[roll].handling=9;
  return old;
}

test('old price books upgrade on read without a mutation, duplicate pickup charge or lost overrides',async()=>{
  const saved = legacy();
  saved.services.screen.setupCost = 24;
  saved.services.g22.rates[1]=14;
  saved.services.g34.supplierCosts=[10.89,null,null];
  saved.services.g34.handling=12;
  saved.rules.labor=30;
  const original=structuredClone(saved);
  const db={query:async sql=>{
    assert.match(sql,/^SELECT/);
    return {rows:[{version:15, config:saved}]};
  }};
  const {config,version}=await readPricing(db);
  assert.deepEqual(original,saved);
  assert.equal(version,15);
  assert.equal(config.rules.labor,30);
  assert.equal(config.services.g22.rates[1],14);
  assert.equal(config.kolormatrix.allocations.screen,0);
  assert.equal(config.kolormatrix.g34.costs[0],10);
  assert.equal(config.kolormatrix.g22.costs[0],6);
  assert.equal(config.services.g34.handling+config.kolormatrix.pickupFee,12);
  assert.equal(config.services.g22.handling+config.kolormatrix.pickupFee,9);
  config.kolormatrix.dtfAvailable=true;
  assert.equal(quote(config,{service:'g22',quantity:5}).totalCents,6265);
  assert.equal(quote(config,{service:'g22',quantity:5,speed:'rush'}).quoteRequired,true);
  assert.equal(upgradeSupplierConfig(config),config);
  await assert.rejects(savePricing(15,saved,1,db),PricingInputError);
});

test('low handling and custom landed rush costs survive an upgrade',()=>{
  const old=legacy();
  old.services.g22.handling=1.5;
  old.services.g22.supplierCosts[1]=8.712;
  const upgraded=validatePricing(upgradeSupplierConfig(old));
  const km=upgraded.kolormatrix;
  assert.equal(km.pickupFee,1.5);
  assert.equal(km.g22.oneFootRush,null);
  assert.equal(km.g22.costs[1],8);
  assert.equal(upgraded.services.g22.handling,0);
  assert.equal(upgraded.services.g34.handling,7.5);
});

test('volume discount at each boundary uses one eligible film subtotal before the allowance and one pickup',()=>{
  const km=fresh().kolormatrix;
  km.g22.costs[0]=1;
  for(const [count,pct] of [[249,0],[250,5],[499,5],[500,10],[749,10],[750,15],[999,15],[1000,20]]){
    const line={service:'g22',speed:'standard',feet:1,count};
    const value=filmPurchase(km,[line]);
    assert.equal(value.discountPct,pct);
    assert.equal(value.discountCents,count*pct);
    assert.equal(value.totalCents,Math.round((count*100-count*pct)*1.089+1e-7)+500);
  }
  km.discounts=[];
  km.pickupFee=0;
  km.purchasePct=0;
  assert.equal(filmPurchase(km,[{service:'g22',speed:'standard',feet:1,count:1000}]).totalCents,100000);
});

test('linked material cost follows the chosen units and only affects the relevant service',()=>{
  const config=fresh();
  const km=config.kolormatrix;
  const price=(service,extras={})=>quote(config,{service,quantity:24,...extras});
  const tee=price('dtf');
  const original=price('small');
  assert.equal(price('screen').totalCents,34392);
  km.supplies.screen.cost=85;
  assert.ok(price('screen').totalCents>34392);
  km.supplies.screen.available=false;
  assert.equal(price('screen').quoteRequired,true);
  km.allocations.screen=0;
  assert.equal(price('screen').totalCents,34392);
  km.purchasePct=0;
  km.allocations.small=240;
  assert.equal(price('small').costCents,Math.round((24*3.5*1.04+24*3*0.4+3)*100));
  km.allocations.glitter=120;
  assert.equal(price('small',{glitter:true}).costCents,Math.round((24*2.5*1.04+24*3*0.4+3)*100));
  const mug=price('mug');
  km.allocations.mug=1;
  km.supplies.paper.cost=100;
  assert.ok(Math.abs(price('mug').costCents-mug.costCents-2496)<=1);
  km.supplies.paper.available=false;
  assert.equal(price('mug').quoteRequired,true);
  assert.ok(price('poly').totalCents>0);
  km.available=false;
  assert.deepEqual(price('dtf'),tee);
  assert.equal(price('small').quoteRequired,true);
  km.allocations.small=0;
  assert.deepEqual(price('small'),original);
  km.allocations.large=75;
  assert.throws(()=>priceDecorated({quantity:24,garmentName:'T-shirt',garmentCost:3,methodName:'Vinyl'},config),
    e=>e.code==='MANUAL_QUOTE');
});

test('invalid supplier edits are rejected before any database write',()=>{
  for (const bad of [
    k=>k.available='false',k=>k.dtfAvailable=null,k=>k.pickupFee=-1,k=>k.purchasePct=101,
    k=>k.g22.available[0]=1,k=>k.g34.costs.pop(),k=>k.g22.oneFootRush=-1,k=>k.g22.costs[2]=undefined,
    k=>k.discounts[0].threshold=0,k=>k.discounts[0].threshold=500,k=>k.discounts[1].percent=5,
    k=>k.discounts[0].percent=-5,k=>k.discounts[3].percent=100,k=>k.discounts=Array(13).fill({}),
    k=>k.supplies.paper.cost=null,k=>k.allocations.mug=NaN,k=>k.allocations.screen=0.5,
    k=>k.supplies.vinyl.available='yes',k=>k.unexpected=123,k=>delete k.allocations,
  ]) {
    const config=fresh();
    bad(config.kolormatrix);
    assert.throws(()=>validatePricing(config),PricingInputError);
  }
});

