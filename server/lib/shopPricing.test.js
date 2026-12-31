import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PRICING as defaults } from './shopPricingDefaults.js';
import { quote, validatePricing, PricingInputError, SPEEDS } from './shopPricing.js';
import { priceShopEmbroidery } from './shopEmbroidery.js';
import { menu } from '../routes/shopPricing.js';

test('pricing worksheet reference orders, interpolation, floors and minimums', () => {
  validatePricing(defaults);
  const total = (service,quantity,options={}) => quote(defaults,{service,quantity,...options}).totalCents;
  assert.equal(total('dtf',24),31200);
  assert.equal(total('dtf',24,{speed:'rush'}),37440);
  assert.equal(total('dtf',24,{speed:'hot_rush'}),40560);
  assert.equal(total('dtf',18),24600);
  assert.equal(total('screen',24),34392);
  assert.equal(total('screen',50),53786);
  assert.equal(total('screen',100),91085);
  assert.equal(total('mug',12),14400);
  assert.equal(total('polo',12),37300);
  assert.equal(total('cap',12),31300);
  assert.equal(total('polo',12,{digitize:false}),34800);
  assert.equal(total('polo',12,{stitches:8001}),39100);
  assert.equal(quote(defaults,{service:'g22',quantity:5}).quoteRequired,true);
  const running = structuredClone(defaults);
  running.kolormatrix.dtfAvailable = true;
  assert.equal(quote(running,{service:'g22',quantity:5}).totalCents,6265);
  assert.equal(total('small',1),1000);
  assert.equal(total('x11',1),1000);
  assert.equal(total('pair',12),10800);
  assert.equal(total('pair',12,{vinylColors:2,glitter:true}),19200);
  assert.equal(total('mug',12,{personalize:true}),18000);
  assert.equal(total('screen',50,{colors:2}),71344);
});

test('every automatic quantity and speed meets its margin and never decreases the order total',()=>{
  for (const [service,s] of Object.entries(defaults.services)) for (const speed of SPEEDS) {
    let prev=0;
    const roll=service.startsWith('g');
    for(let quantity=1;quantity<=(roll?21:250);quantity++) {
      const price=quote(defaults,{service,quantity,speed});
      if ((roll?quantity>20:quantity>=250) || (service==='screen' && quantity<24) || ['g22','g34'].includes(service)) {
        assert.equal(price.quoteRequired,true);
        continue;
      }
      assert.ok(price.totalCents>=prev,service+' '+quantity);
      assert.ok(price.totalCents>=price.listCents && price.totalCents>=price.floorCents);
      assert.ok(price.contributionCents+0.5>=price.totalCents*s.target/100);
      prev=price.totalCents;
    }
  }
});
test('bad configuration, invalid choices and unsafe discounts are rejected',()=>{
  for (const change of [p=>p.rules.card=60,p=>p.services.dtf.blank=-1,p=>p.kolormatrix.g34.costs[1]=0,
    p=>p.services.dtf.rates[3]=2,p=>p.services.name.target=NaN,p=>delete p.services.polo,
    p=>p.rules.sameDay=1,p=>p.rules.spm=0,p=>p.services.g22.rates[2]=1]) {
    const config=structuredClone(defaults); change(config);
    assert.throws(()=>validatePricing(config),PricingInputError);
  }
  for (const job of [{quantity:-1},{quantity:1.1},{speed:'unknown'},{service:'__proto__'},{service:'screen',colors:0}]) {
    assert.throws(()=>quote(defaults,{service:'dtf',quantity:24,...job}),PricingInputError);
  }
});
test('public menu reflects the active version and excludes internal costs',()=>{
  const config=structuredClone(defaults);
  config.services.dtf.rates[3]=14;
  const result=menu({config,version:7});
  assert.equal(result.services.length,19);
  assert.equal(result.services.find(s=>s.id==='dtf').totals[3],33600);
  assert.equal(result.version,7);
  assert.doesNotMatch(JSON.stringify(result),/target|material|blank|cost|margin|labor|supplier|machine/i);
});
test('admin embroidery bills one garment, per-design setup and only cleared payment credits',()=>{
  const config=structuredClone(defaults);
  const job={shopService:'polo',quantity:12,stitchCount:8000};
  const run = overrides=>priceShopEmbroidery(config,{...job,...overrides});
  assert.equal(run({}).totalCents,37300);
  assert.equal(run({skipDigitizing:true}).totalCents,34800);
  assert.equal(run({rush:'next_day'}).totalCents,44260);
  assert.ok(run({garmentCentsPerPiece:1000}).error);
  assert.ok(run({extraLines:[{label:'Discount',amountCents:-30000}]}).error);
  config.rules.digitize=32;
  const data=run({designs:[job,{quantity:12,stitchCount:8000,estimated:true}],depositCents:2500});
  assert.equal(data.totalCents,34800+14400+6400-2500);
  assert.deepEqual(data.lines.map(l=>l.key),['stitching','stitching','digitizing','digitizing_deposit']);
  assert.match(data.lines[1].label,/estimated/);
  assert.equal(run({shopService:'stitch',skipDigitizing:true,garmentCostCentsPerPiece:800,garmentCentsPerPiece:2000}).totalCents,38400);
  assert.equal(run({shopService:'cap',personalizations:[{count:2,sizeInches:'1'}]}).totalCents,40000);
});

test('final sheet prices retain speed and length ordering after supplier discounts', () => {
  const config = structuredClone(defaults);
  const km = config.kolormatrix;
  km.dtfAvailable = true;
  km.g22.costs = [6,12.4,12.5];
  validatePricing(config);
  const sheet = (speed,quantity = 20) => quote(config,{service:'g22',quantity,speed});
  const hot = sheet('hot_rush');
  assert.equal(sheet('rush').totalCents,41698);
  assert.equal(hot.purchase.discountPct,5);
  assert.equal(hot.floorCents,39992);
  assert.equal(hot.totalCents,41698);
  assert.equal(hot.contributionCents,hot.totalCents-hot.costCents-hot.feeCents);
  km.g22.available[1] = false;
  assert.equal(sheet('hot_rush').totalCents,39992);
  km.g22.available[1] = true;
  km.g22.costs[1] = null;
  km.g22.oneFootRush = 50;
  assert.equal(sheet('rush',2).quoteRequired,true);
  assert.equal(sheet('hot_rush',2).totalCents,sheet('rush',1).totalCents);
});

test('glitter is added per piece after the vinyl minimum and before rush', () => {
  const price = (options={}) => quote(defaults,{service:'name',quantity:1,...options}).totalCents;
  assert.equal(price(),1000);
  assert.equal(price({glitter:true}),1500);
  assert.equal(price({glitter:true,speed:'rush'}),1800);
  assert.equal(price({quantity:2,glitter:true}),price({quantity:2})+1000);
  assert.equal(price({standalone:false,glitter:true}),1355);
});
