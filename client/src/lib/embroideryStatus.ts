export interface RequestStatus {
  id: number;
  status: string;
  has_stitch_file: boolean;
  digitization_paid_at: string | null;
  deposit_paid_at: string | null;
  deposit_cents: number | null;
  quote_cents: number | null;
}

export type Notice = { title: string; detail: string; tone: 'waiting' | 'confirmed' | 'attention' };

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

// The redirect is only a reason to poll. The request record confirms payment.
export function embroideryStatus(r: RequestStatus, checkout: string | null): Notice {
  const request = 'request #' + r.id;
  if (r.deposit_paid_at) {
    // The quote already includes any credit for a separate digitizing payment.
    const amounts = r.quote_cents != null && r.deposit_cents != null
      ? ' Quote total ' + usd.format(r.quote_cents / 100) + '. Deposit paid ' + usd.format(r.deposit_cents / 100)
        + '. Remaining balance ' + usd.format((r.quote_cents - r.deposit_cents) / 100) + '.'
      : '';
    return { title: 'Deposit received', tone: 'confirmed',
      detail: 'We received your deposit for ' + request + '.' + amounts + ' We’ll contact you about next steps.' };
  }

  if (checkout === 'deposit' || (checkout === 'digitizing' && !r.digitization_paid_at)) {
    return { title: 'Confirming your payment…', tone: 'waiting',
      detail: 'We’re waiting for payment confirmation for ' + request + '. Please don’t pay again.' };
  }

  if (r.status === 'quoted' && r.quote_cents != null) {
    return { title: 'Quote ready', tone: 'confirmed',
      detail: 'Your quote for ' + request + ' is ' + usd.format(r.quote_cents / 100)
        + '. Check your email for the details and deposit link.' };
  }

  if (r.digitization_paid_at) {
    return { title: 'Digitizing payment received', tone: 'confirmed',
      detail: 'We received the digitizing fee for ' + request + '. We’ll email you about your embroidery quote.' };
  }

  if (r.status === 'ready_to_quote') {
    return r.has_stitch_file
      ? { title: 'Stitch file received', tone: 'confirmed',
          detail: 'No digitizing fee applies to your supplied stitch file. We’ll review ' + request + ' and email your quote.' }
      : { title: 'Artwork received', tone: 'confirmed',
          detail: 'We’ll review ' + request + ' and email a quote including any digitizing fees. No payment was taken.' };
  }
  return { title: 'Embroidery request', tone: 'attention',
    detail: 'Please contact the shop for an update on ' + request + '.' };
}
