// Calculator selections are customer preferences only. The shop still
// verifies the artwork, stitch count, turnaround and final price.
export const turnaroundLabels = {
  standard: 'Standard',
  rush: 'Next business day',
  hot_rush: 'Same day',
};

export function embroideryLink(job: {
  service: string; quantity: number; speed: string; stitches?: number; digitize: boolean;
}) {
  return '/embroidery?' + new URLSearchParams({
    service: job.service, qty: String(job.quantity), speed: job.speed,
    stitches: String(job.stitches), digitize: job.digitize ? '1' : '0',
  });
}

export function embroideryEstimate(params: URLSearchParams) {
  const service = params.get('service');
  const quantity = params.get('qty') ?? '';
  const speed = params.get('speed');
  const stitches = params.get('stitches') ?? '';
  const digitize = params.get('digitize');
  if ((service !== 'cap' && service !== 'polo' && service !== 'stitch')
      || !/^[1-9]\d{0,2}$/.test(quantity) || Number(quantity) >= 250
      || (speed !== 'standard' && speed !== 'rush' && speed !== 'hot_rush')
      || !validStitchEstimate(stitches)
      || (digitize !== '0' && digitize !== '1')) return null;

  return {
    garmentMode: service === 'stitch' ? 'own' : 'tsb',
    artMode: digitize === '1' ? 'image' : 'stitch',
    item: {
      productName: service === 'cap' ? 'Stock cap' : service === 'polo' ? 'Stock polo' : null,
      placement: service === 'cap' ? 'hat_front' : 'left_chest',
      quantity,
    },
    speed, stitches,
  } as const;
}

export function validStitchEstimate(value: string) {
  return /^[1-9]\d{0,5}$/.test(value) && Number(value) <= 500000;
}

export function embroideryNotes(notes: string, speed: keyof typeof turnaroundLabels, stitches: string) {
  const count = stitches ? ' Estimated stitches per logo: ' + stitches + '.' : '';
  return ['Requested turnaround: ' + turnaroundLabels[speed] + '.' + count, notes.trim()].filter(Boolean).join('\n');
}
