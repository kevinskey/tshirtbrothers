import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimEmbroideryPayment } from './embroideryPayment.js';

const deposit = {
  id: 'cs_test_current', status: 'complete', currency: 'usd', amount_total: 28900,
  payment_status: 'paid', metadata: { embroideryRequestId: '23', embroideryDeposit: '1' },
};
const quote = { stripe_session_id: deposit.id, deposit_cents: 28900 };

test('a paid deposit must match the current session and amount in the same conditional write', async () => {
  const db = { async query(sql, args) {
    if (sql.startsWith('SELECT')) return { rows: [quote] };
    assert.match(sql, /WHERE id = \$1 AND stripe_session_id = \$2 AND deposit_cents = \$3/);
    assert.match(sql, /deposit_paid_at IS NULL/);
    const [id, session, cents] = args;
    assert.equal(id, '23');
    const current = session === quote.stripe_session_id && cents === quote.deposit_cents;
    return { rows: current ? [{ ...quote, status: 'accepted' }] : [] };
  } };
  for (const change of [
    { id:'cs_test_old', amount_total:23900 }, { id:'cs_test_old' }, { amount_total:23900 }, { amount_total:34900 },
  ]) {
    const result = await claimEmbroideryPayment(db, { ...deposit, ...change });
    assert.equal(result.outcome, 'reconcile');
    assert.equal(result.details.received_cents, change.amount_total ?? 28900);
    assert.equal(result.details.expected_cents, 28900);
  }
  const result = await claimEmbroideryPayment(db, deposit);
  assert.equal(result.outcome, 'claimed');
  assert.equal(result.request.status, 'accepted');
});

test('unpaid, incomplete, invalid and non-USD sessions never attempt a write', async () => {
  const db = { async query(sql) {
    assert.match(sql, /^SELECT/);
    return { rows: [quote] };
  } };
  for (const payment_status of [undefined, 'unpaid', 'no_payment_required']) {
    assert.equal((await claimEmbroideryPayment(db, { ...deposit, payment_status })).outcome, 'unpaid');
  }
  for (const change of [
    { currency:'cad' }, { currency:null }, { status:'open' }, { amount_total:0 },
    { amount_total:undefined }, { amount_total:2.5 }, { id:undefined },
  ]) {
    assert.equal((await claimEmbroideryPayment(db, { ...deposit, ...change })).outcome, 'reconcile');
  }
});

test('a completed replay is harmless, a different payment on the same request requires review', async () => {
  const db = { async query(sql) {
    return { rows: sql.startsWith('SELECT') ? [{ ...quote, deposit_paid_at: new Date() }] : [] };
  } };
  assert.equal((await claimEmbroideryPayment(db, deposit)).outcome, 'replay');
  assert.equal((await claimEmbroideryPayment(db, { ...deposit, id:'cs_test_other' })).outcome, 'reconcile');
  assert.equal((await claimEmbroideryPayment({query:async()=>({rows:[]})}, deposit)).outcome, 'reconcile');
});

test('standalone digitizing requires an active non-deposit session and the fee locked at checkout', async () => {
  const session = { ...deposit, amount_total:2500, metadata:{ embroideryRequestId:'23', embroideryDigitizationCents:'2500' } };
  const db = { async query(sql, args) {
    if (sql.startsWith('SELECT')) return { rows: [] };
    assert.match(sql, /stripe_session_id = \$2 AND deposit_cents IS NULL/);
    assert.match(sql, /digitization_paid_at IS NULL/);
    assert.deepEqual(args, ['23',session.id,2500]);
    return { rows: [{status:'paid'}] };
  } };
  assert.equal((await claimEmbroideryPayment(db, session)).outcome, 'claimed');
  assert.equal((await claimEmbroideryPayment(db, {...session, amount_total:2000})).outcome, 'reconcile');
  assert.equal((await claimEmbroideryPayment(db, {...session, metadata:{embroideryRequestId:'23'}})).outcome, 'reconcile');
});
