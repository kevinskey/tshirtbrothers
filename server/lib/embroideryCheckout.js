// A paid Checkout can precede its webhook. Only replace a link once Stripe
// confirms it cannot collect money, or its payment is already accounted for.
export async function retireCheckout(sessions, row) {
  const id = row.stripe_session_id;
  if (!id) return true;
  const previous = await sessions.retrieve(id);
  if (previous.status === 'expired') return true;
  if (previous.status === 'complete') {
    return !!row.digitization_paid_at && previous.metadata?.embroideryDeposit !== '1';
  }
  if (previous.status !== 'open') return false;
  try {
    return (await sessions.expire(id)).status === 'expired';
  } catch (error) {
    // Payment may have completed between retrieval and expiration.
    if (error.code === 'checkout_session_not_expirable') return false;
    throw error;
  }
}

// Never hand out a new link if a payment, another checkout, or a quote
// revision won the race while Stripe was creating this session.
export async function attachCheckout(db, sessions, row, session, depositCents = null) {
  const saved = await db.query(
    `UPDATE embroidery_requests SET stripe_session_id = $1, deposit_cents = $2, updated_at = NOW()
     WHERE id = $3 AND xmin::text = $4 AND deposit_paid_at IS NULL RETURNING id`,
    [session.id, depositCents, row.id, row.row_version],
  );
  if (saved.rows.length) return true;
  await sessions.expire(session.id);
  return false;
}

// Digitizing is due in full, including credits, plus half the remaining work.
// Use the same calculation for email, legacy links and Stripe Checkout.
export function embroideryDepositCents(request) {
  const lines = Array.isArray(request.price_breakdown)
    ? request.price_breakdown : JSON.parse(request.price_breakdown || '[]');
  const setup = Math.max(0, lines
    .filter(line => ['digitizing', 'digitizing_deposit'].includes(line.key))
    .reduce((sum, line) => sum + Number(line.retailCents || 0), 0));
  return setup + Math.round(Math.max(0, request.quote_cents - setup) / 2);
}

// The access token authenticates the customer. This value identifies the
// approved quote and stays stable when a checkout opens or expires.
export function embroideryRevision(request) {
  return [new Date(request.quoted_at).getTime(), request.quote_cents, embroideryDepositCents(request)].join('-');
}
