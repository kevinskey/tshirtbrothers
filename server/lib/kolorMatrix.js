// Server-only supplier configuration. Prices are pre-allowance USD.
// Only enabled, costed stock can contribute to automatic quotes.
export const KOLOR_MATRIX_DEFAULTS = {
  available: true,
  dtfAvailable: false,
  pickupFee: 5,
  purchasePct: 8.9,
  discounts: [
    {threshold:250,percent:5}, {threshold:500,percent:10},
    {threshold:750,percent:15}, {threshold:1000,percent:20},
  ],
  g22: {enabled:true, costs:[6,8,12], oneFootRush:9, available:[true,true,true]},
  g34: {enabled:false, costs:[null,null,null], oneFootRush:null, available:[true,true,true]},
  supplies: {
    screen:{cost:75,available:true}, vinyl:{cost:3.5,available:true},
    glitter:{cost:5,available:true}, paper:{cost:7.48,available:true},
  },
  // Zero keeps the shop's existing material cost. HTV is square inches
  // per cut, paper is sheets per item, screen links a new frame per ink.
  allocations:{screen:1,small:0,large:0,name:0,number:0,pair:0,glitter:0,poly:0,mug:0,tumbler:0},
};

const cents = n => Math.round(n * 100 + 1e-7);
export const outsourced = id => id === 'g22' || id === 'g34';
const tiers = ['standard','rush','hot_rush'];

// Read-only conversion of a pre-supplier revision. Leave the original
// immutable JSON and revision number intact until an admin explicitly saves.
export function upgradeSupplierConfig(config) {
  if (!config || Object.hasOwn(config,'kolormatrix')) return config;
  const copy = structuredClone(config);
  const {g22,g34,screen} = copy.services ?? {};
  if (![g22,g34].every(s=>Array.isArray(s?.supplierCosts) && s.supplierCosts.length===3)) return config;
  const km = copy.kolormatrix = structuredClone(KOLOR_MATRIX_DEFAULTS);
  km.pickupFee = Math.min(km.pickupFee,g22.handling,g34.handling);
  // Prior versions stored landed costs, so do not apply the allowance twice.
  for (const id of ['g22','g34']) {
    const s = copy.services[id];
    s.handling = +(s.handling-km.pickupFee).toFixed(8);
    const roll = km[id];
    roll.enabled = s.supplierCosts.some(n=>n != null);
    for(const [i,n] of s.supplierCosts.entries()) {
      if (n == null) {
        // Keep formerly unpriced speeds off on existing saved price books.
        roll.available[i] = false;
      } else {
        roll.costs[i] = +(n/(1+km.purchasePct/100)).toFixed(8);
        if (i===1) roll.oneFootRush = null;
      }
    }
    delete s.supplierCosts;
  }
  if (screen?.setupCost !== 81.68) km.allocations.screen = 0;
  return copy;
}

export function supplierCost(km, service, glitter = false) {
  const allocations = km.allocations;
  const key = glitter && allocations.glitter > 0 && ['small','large','name','number','pair'].includes(service)
    ? 'glitter' : service;
  if (!Object.hasOwn(allocations,key) || !allocations[key]) return {};
  const supply = key === 'screen' || key === 'glitter' ? key
    : ['poly','mug','tumbler'].includes(key) ? 'paper' : 'vinyl';
  const stock = km.supplies[supply];
  if (!km.available || !stock.available) return {blocked:true};
  const cost = stock.cost * (1+km.purchasePct/100);
  if (supply === 'screen') return {screenCost:cents(cost)/100};
  if (supply === 'paper') return {paper:cost * allocations[key] / 100};
  return {vinyl:cost * allocations[key] / (20*12)};
}

// The supplier's purchase threshold is based on eligible film in a single
// purchase, never on retail receipts. Only the highest earned tier applies.
export function filmPurchase(km, lines) {
  let subtotalCents = 0;
  let paused = !km.available || !km.dtfAvailable;
  let sheetCount = 0;
  for(const {service,feet,speed,count=1} of lines) {
    const tier = tiers.indexOf(speed);
    if (!outsourced(service) || tier<0 || !Number.isInteger(feet) || feet<1 || feet>20 ||
        !Number.isInteger(count) || count<1 || count>1000)
      return {error:'Choose a width, turnaround, 1–20 whole feet and 1–1,000 sheets.'};
    const roll = km[service];
    const rate = (feet===1 && tier===1 ? roll.oneFootRush : null) ?? roll.costs[tier];
    if (rate === null) return {error:'Enter a supplier cost for this width and turnaround.'};
    if (!roll.enabled || !roll.available[tier]) paused = true;
    subtotalCents += cents(feet*rate)*count;
    sheetCount += count;
  }
  const discountPct = km.discounts.reduce((pct,step) =>
    cents(step.threshold)<=subtotalCents ? step.percent : pct, 0);
  const discountCents = Math.round(subtotalCents * discountPct/100 + 1e-7);
  const net = subtotalCents - discountCents;
  const allowanceCents = Math.round(net*km.purchasePct/100 + 1e-7);
  const pickupCents = cents(km.pickupFee);
  const totalCents = net + allowanceCents + pickupCents;
  return {paused,sheetCount,subtotalCents,discountPct,discountCents,allowanceCents,pickupCents,totalCents};
}
