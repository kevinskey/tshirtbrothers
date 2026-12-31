// Claim only the Checkout still attached to the request. The conditional
// UPDATE arbitrates concurrent revisions and duplicate event deliveries.
export async function claimEmbroideryPayment(db, session) {
  if (session.payment_status !== 'paid') return { outcome: 'unpaid' };

  const { embroideryRequestId: id, embroideryDeposit, embroideryDigitizationCents } = session.metadata;
  const deposit = embroideryDeposit === '1';
  const amount = session.amount_total;
  const complete = session.status === 'complete' && session.currency === 'usd'
    && typeof session.id === 'string' && session.id.length > 0
    && Number.isSafeInteger(amount) && amount > 0 && amount <= 2147483647;
  // A standalone digitizing link locks its fee in server-set metadata.
  // Do not infer a historical price from today's pricing settings.
  const matchesFee = deposit || embroideryDigitizationCents === String(amount);
  if (complete && matchesFee) {
    const sql = deposit
      ? `UPDATE embroidery_requests
           SET status = 'accepted', deposit_paid_at = NOW(),
               digitization_paid_at = COALESCE(digitization_paid_at, NOW()), updated_at = NOW()
         WHERE id = $1 AND stripe_session_id = $2 AND deposit_cents = $3
           AND deposit_paid_at IS NULL AND status IN ('quoted', 'paid')
         RETURNING *`
      : `UPDATE embroidery_requests
           SET status = 'paid', digitization_paid_at = NOW(),
               digitization_paid_cents = $3, updated_at = NOW()
         WHERE id = $1 AND stripe_session_id = $2 AND deposit_cents IS NULL
           AND status IN ('awaiting_payment','ready_to_quote')
           AND digitization_paid_at IS NULL AND deposit_paid_at IS NULL
         RETURNING *`;
    const { rows } = await db.query(sql, [id, session.id, amount]);
    if (rows[0]) return { outcome: 'claimed', request: rows[0] };
  }

  // An unmatched payment must remain visible to the shop. Only suppress
  // an actual replay of the same previously credited payment.
  const { rows: [current] } = await db.query(
    `SELECT stripe_session_id, deposit_cents, deposit_paid_at, digitization_paid_at, digitization_paid_cents
       FROM embroidery_requests WHERE id = $1`, [id]);
  const expected = deposit ? current?.deposit_cents : embroideryDigitizationCents;
  const credited = deposit ? current?.deposit_paid_at && current.deposit_cents === amount
    : current?.digitization_paid_at && current.digitization_paid_cents === amount;
  if (complete && current?.stripe_session_id === session.id && credited) return { outcome: 'replay' };
  return {
    outcome: 'reconcile',
    details: {
      request_id: id, kind: deposit ? 'deposit' : 'digitization',
      session_id: session.id, current_session_id: current?.stripe_session_id ?? null,
      received_cents: amount, currency: session.currency, expected_cents: expected == null ? null : Number(expected),
    },
  };
}
