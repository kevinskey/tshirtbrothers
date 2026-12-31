import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import pool from '../db.js';
import router from './embroidery.js';
import { embroideryDepositCents, embroideryRevision } from '../lib/embroideryCheckout.js';

const quote = {
  id: 7, status:'quoted', access_token:'test', quoted_at: new Date('2026-12-30T12:00Z'),
  quote_cents:55300, price_breakdown:[{key:'digitizing',retailCents:2500}],
};

test('quote revisions include the date, total and deposit after cleared credits', () => {
  const revision = embroideryRevision(quote);
  assert.equal(embroideryDepositCents(quote),28900);
  assert.notEqual(embroideryRevision({...quote, quoted_at:new Date('2026-12-31T12:00Z')}), revision);
  assert.notEqual(embroideryRevision({...quote, quote_cents:55299}), revision);
  const credited = {...quote, price_breakdown:JSON.stringify([
    ...quote.price_breakdown, {key:'digitizing_deposit',retailCents:-2500},
  ])};
  assert.equal(embroideryDepositCents(credited),27650);
  assert.notEqual(embroideryRevision(credited), revision);
});

test('old email cannot start the revised checkout and legacy links require price review', async t => {
  const original = {...quote,quote_cents:52800,price_breakdown:[]};
  const revised = {...original,quote_cents:63360};
  t.mock.method(pool,'query',async sql => {
    if (sql.includes('FROM shop_status')) return {rows:[{closed:false}]};
    assert.match(sql,/SELECT .*FROM embroidery_requests/);
    return {rows:[revised]};
  });
  const app=express();
  app.use(router);
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/embroidery/requests/7/accept?t=';
  assert.equal((await fetch(url+'incorrect')).status,404);
  const stale=await fetch(url+'test&rev='+embroideryRevision(original));
  assert.equal(stale.status,409);
  assert.match(await stale.text(),/revised/);
  const legacy=await fetch(url+'test');
  assert.equal(legacy.status,200);
  assert.match(legacy.headers.get('cache-control'),/no-store/);
  const html=await legacy.text();
  assert.ok(html.includes('$633.60') && html.includes('$316.80'));
  assert.ok(html.includes('?t=test&amp;rev='+embroideryRevision(revised)));
});
