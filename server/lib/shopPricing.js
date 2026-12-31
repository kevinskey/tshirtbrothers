import { filmPurchase, outsourced, supplierCost } from './kolorMatrix.js';
import { DEFAULT_PRICING } from './shopPricingDefaults.js';

export const QUANTITIES = [1, 6, 12, 24, 50, 100];
export const SPEEDS = ['standard', 'rush', 'hot_rush'];
const cents = n => Math.round(n * 100 + 1e-7);
const manual = reason => ({ quoteRequired: true, reason });
const roll = id => ['g12', 'g22', 'g34'].includes(id);
const sewing = id => ['stitch', 'cap', 'polo'].includes(id);
const vinyl = id => ['large', 'small', 'pair', 'name', 'number'].includes(id);

export class PricingInputError extends Error {}
function requireValue(ok, message) {
  if (!ok) throw new PricingInputError(message);
}
function amount(n, name, max = 100000, min = 0, whole = false) {
  requireValue(Number.isFinite(n) && n >= min && n <= max && (!whole || Number.isInteger(n)),
    name + ' must be ' + (whole ? 'a whole number ' : '') + 'between ' + min + ' and ' + max + '.');
  return n;
}
function sameFields(value, example, label) {
  requireValue(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === Object.keys(example).length &&
    Object.keys(example).every(k => Object.hasOwn(value,k)), 'Missing or unknown fields in ' + label + '. Reload settings.');
}
function ratesAreValid(rates, template, label, perFoot = false) {
  requireValue(Array.isArray(rates) && rates.length === template.length, label + ' has missing rates.');
  let prev = 0;
  for (const [i, n] of rates.entries()) {
    if (template[i] === null) {
      requireValue(n === null, 'Screen printing starts at 24.');
      continue;
    }
    amount(n, label + ' rate', 100000, 0.01);
    const total = cents(n * (perFoot ? 1 : QUANTITIES[i]));
    requireValue(total >= prev, label + (perFoot ? ' rush pricing cannot be lower than slower service.' :
      ' order total would decrease at ' + QUANTITIES[i] + ' pieces.'));
    prev = total;
  }
}

function validateSupplier(km) {
  const template = DEFAULT_PRICING.kolormatrix;
  const bool = v => requireValue(typeof v === 'boolean', 'Check supplier availability.');
  const cost = v => { if (v !== null) amount(v,'Supplier rate',100000,0.0001); };
  sameFields(km,template,'supplier');
  bool(km.available);
  bool(km.dtfAvailable);
  amount(km.pickupFee,'Pickup fee');
  amount(km.purchasePct,'Purchase allowance',100);
  requireValue(Array.isArray(km.discounts) && km.discounts.length <= 12, 'Include at most 12 discount tiers.');
  let threshold = 0, percent = 0;
  for (const tier of km.discounts) {
    sameFields(tier,template.discounts[0],'discount tier');
    amount(tier.threshold,'Discount minimum',1000000,0.01);
    amount(tier.percent,'Discount',100);
    requireValue(cents(tier.threshold)>threshold && tier.percent>percent && tier.percent<100,
      'Enter increasing dollar thresholds and increasing discounts below 100%.');
    threshold = cents(tier.threshold);
    percent = tier.percent;
  }
  for(const key of ['g22','g34']) {
    const w = km[key];
    sameFields(w,template[key],key);
    bool(w.enabled);
    cost(w.oneFootRush);
    requireValue([w.costs,w.available].every(a=>Array.isArray(a) && a.length===3),'Each width needs three speeds.');
    for (const rate of w.costs) cost(rate);
    for (const flag of w.available) bool(flag);
  }
  sameFields(km.supplies,template.supplies,'supplies');
  for(const [key,item] of Object.entries(km.supplies)) {
    sameFields(item,template.supplies[key],key);
    bool(item.available);
    amount(item.cost,key+' cost',100000,0.0001);
  }
  sameFields(km.allocations,template.allocations,'material usage');
  for(const [key,v] of Object.entries(km.allocations)) {
    amount(v,key+' usage',key==='screen'?1:1000,0,key==='screen');
  }
}

// A complete, versioned document prevents a partially saved price list or a
// newly added service silently inheriting unrelated cost/margin assumptions.
export function validatePricing(config) {
  sameFields(config, DEFAULT_PRICING, 'pricing');
  sameFields(config.services, DEFAULT_PRICING.services, 'services');
  sameFields(config.rules, DEFAULT_PRICING.rules, 'rules');
  validateSupplier(config.kolormatrix);
  const rules = config.rules;
  for (const [k,v] of Object.entries(rules)) {
    if (['spm', 'includedStitches'].includes(k)) amount(v,k,100000,1,true);
    else if (['card','sameDay','nextDay'].includes(k)) amount(v,k,100);
    else amount(v,k,100000,k === 'digitize' ? 1 : k === 'pressOnly' ? 0.01 : 0);
  }
  requireValue(rules.sameDay >= rules.nextDay, 'Same-day rush cannot be below next-day rush.');
  requireValue(rules.artMax >= rules.artMin, 'Check the artwork price range.');
  ratesAreValid(config.backRates, DEFAULT_PRICING.backRates, 'Second print');
  for (const [id, service] of Object.entries(config.services)) {
    const template = DEFAULT_PRICING.services[id];
    sameFields(service,template,id);
    requireValue(service.name === template.name, 'Service labels cannot change.');
    ratesAreValid(service.rates,template.rates,id,roll(id));
    for (const k of ['blank','setupCost','handling']) amount(service[k],id + ' ' + k);
    for (const k of ['minutes','setupMinutes']) amount(service[k],id + ' ' + k,10000);
    for (const k of ['waste','target']) amount(service[k],id + ' ' + k,100);
    amount(service.minimum,id + ' minimum');
    requireValue(service.target + rules.card < 100, id + ' margin and card rate must total less than 100%.');
    if (outsourced(id)) requireValue(service.material === null,'Set wide roll costs under KolorMatrix.');
    else amount(service.material,id + ' material');
  }
  return config;
}

// Interpolate ORDER totals, rather than abruptly changing the price on all
// previous pieces when a buyer crosses a tier.
export function quantityTotal(rates, q) {
  if (q >= 100) return q * rates[5];
  const i = QUANTITIES.findIndex(n => q <= n);
  const upper = QUANTITIES[i] * rates[i];
  if (q === QUANTITIES[i]) return upper;
  const low = QUANTITIES[i-1];
  const lower = low * rates[i-1];
  return lower + (upper - lower) * (q - low) / (QUANTITIES[i] - low);
}

// Internal inputs only. Public route adapters whitelist buyer choices and
// resolve garment prices, cost deltas, and digitization status server-side.
export function quote(config, job) {
  const { service:id, quantity:q, speed='standard' } = job;
  requireValue(typeof id === 'string' && Object.hasOwn(config.services,id), 'Choose a service.');
  const s = config.services[id], r = config.rules;
  amount(q,'Quantity',1000000,1,true);
  requireValue(SPEEDS.includes(speed), 'Invalid turnaround.');
  const tier = SPEEDS.indexOf(speed);
  if (roll(id) && q > 20) return manual('Ask us about sheets over 20 feet.');
  if (!roll(id) && q >= 250) return manual('Please request a custom quote for 250 or more items.');
  if (id === 'screen' && q < 24) return manual('Screen printing starts at 24. Try DTF for a smaller order.');
  const km = config.kolormatrix;
  const supplies = supplierCost(km,id,job.glitter === true);
  const order = (feet, level = tier) => filmPurchase(km,[{service:id,feet,speed:SPEEDS[level]}]);
  const film = outsourced(id) ? order(q) : null;
  if (supplies.blocked || film?.error || film?.paused)
    return manual('Please confirm availability and price with our team for this order.');
  const material = (supplies.vinyl ?? s.material ?? 0) + (supplies.paper ?? 0);
  const screens = id === 'screen' ? amount(job.colors ?? 1,'Screen count',60,1,true) : 1;
  const stitchCount = sewing(id) ? amount(job.stitches ?? r.includedStitches,'Stitches',500000,1,true) : 0;
  const units = sewing(id) && job.digitize !== false ? 1 : 0;
  const stitchExtra = Math.ceil(Math.max(0, stitchCount - r.includedStitches)/1000) * r.stitchIncrement;
  const base = cents(roll(id) ? s.rates[tier] * q : quantityTotal(s.rates,q));
  // Only product choices cross the public API. Add-on rates come from the shop.
  const options = vinyl(id)
    ? (amount(job.vinylColors ?? 1,'Vinyl colors',6,1,true)-1)*r.extraColor
    : (id === 'mug' || id === 'tumbler') && job.personalize === true ? r.giftName : 0;
  const extraPerUnit = (screens-1)*r.screenPrint + stitchExtra + options + amount(job.extra ?? 0,'Extra price');
  const extras = cents(q * extraPerUnit);
  const min = vinyl(id) && job.standalone === false ? 0 : cents(s.minimum);
  // Glitter is an upgrade per piece, even for standalone orders at the minimum.
  const glitterCents = vinyl(id) && job.glitter === true ? cents(q * r.glitter) : 0;
  // The non-glitter price may itself be set by a margin floor. Preserve
  // that base before adding glitter, then check the actual glitter costs
  // below. Independently stocked glitter can still sell if plain HTV is off.
  const plain = glitterCents ? quote(config, {...job, glitter:false}) : null;
  const plainBase = plain && !plain.quoteRequired
    ? plain.totalCents - plain.rushCents - plain.setupCents : 0;
  const production = Math.max(min, base + extras, plainBase) + glitterCents;
  const rushCents = roll(id) ? 0 : Math.round(production * [0,r.nextDay,r.sameDay][tier] / 100 + 1e-7);
  const setupCents = cents(amount(job.once ?? 0,'One-time price') + (screens-1)*r.screenSetup + units*r.digitize);
  const listCents = production + rushCents + setupCents;
  const perUnit = s.blank + material + amount(job.extraCost ?? 0,'Extra cost') + (screens-1)*r.screenInk;
  const minutes = s.minutes + (screens-1)*r.screenMinutes + amount(job.extraMinutes ?? 0,'Extra minutes');
  const hours = q * stitchCount / r.spm / 60;
  const other = (supplies.screenCost ?? s.setupCost) * screens + s.handling + amount(job.onceCost ?? 0,'One-time cost')
    + units*r.digitizeCost;
  const rushCost = tier ? amount(job.rushCost ?? 0,'Rush cost') : 0;
  const cost = (quantity, purchase, level = tier) => {
    // Film is an order amount. Pickup is a single charge and never receives
    // a volume discount, purchase allowance or spoilage factor.
    const filmCost = purchase ? (purchase.totalCents-purchase.pickupCents)/100 : 0;
    const materials = (perUnit*quantity + filmCost)*(1+s.waste/100);
    const labor = (minutes*quantity + s.setupMinutes) * r.labor/60;
    return cents(materials + labor + hours*r.machine + other + (level ? rushCost : 0)) + (purchase?.pickupCents ?? 0);
  };
  const costCents = cost(q,film);
  const floor = n => Math.ceil((n + 100*r.fixed) / (1-(r.card+s.target)/100) - 1e-7);
  const floorCents = floor(costCents);
  let totalCents = Math.max(floorCents, listCents);
  // Discounts and one-foot exceptions can invert the final price across
  // speeds or lengths. Compare all eligible shorter/slower options (at
  // most 3 × 20) without changing the actual purchase or its cost.
  if (roll(id)) {
    for (let level = 0; level <= tier; level++) {
      for (let feet = film ? 1 : q; feet <= q; feet++) {
        if (level === tier && feet === q) continue;
        const prev = film ? order(feet,level) : null;
        if (prev?.error || prev?.paused) continue;
        const previousList = Math.max(min,cents(s.rates[level]*feet) + cents(feet*extraPerUnit)) + setupCents;
        totalCents = Math.max(totalCents, previousList, floor(cost(feet,prev,level)));
      }
    }
  }
  if (!Number.isSafeInteger(totalCents) || totalCents > 99999999) return manual('Please contact us for a custom price.');
  const feeCents = cents(totalCents*r.card/10000 + r.fixed);
  const contributionCents = totalCents - costCents - feeCents;
  return {totalCents, listCents, costCents, floorCents, feeCents, contributionCents,
    ...(film && {purchase:film}),
    marginPct: Math.round(contributionCents/totalCents * 10000)/100,
    setupCents, rushCents, machineHours: hours};
}

function needsReview(message) {
  throw Object.assign(new Error(message), { code: 'MANUAL_QUOTE' });
}

export function priceDecorated(i, config) {
  const { garmentName, methodName, quantity:q, numLocations:locations = 1,
    colorsPerLocation:colors = 1, blankRetail, garmentCost, sizeUpchargeTotal=0,
    standardDays=7, rushDays=0, qualityTier='Standard' } = i;
  const tee = garmentName === 'T-shirt';
  const service = methodName === 'DTF' ? 'dtf'
    : methodName === 'Screen Print' ? 'screen'
    : methodName === 'Vinyl' ? 'large'
    : methodName === 'Sublimation' ? 'poly'
    : methodName === 'Embroidery' ? (garmentName === 'Polo' ? 'polo' : garmentName === 'Hat' ? 'cap' : 'stitch') : null;
  if (!service) return null;
  if (service === 'poly' && !tee) needsReview('Sublimation requires a light polyester tee. Request a custom quote.');
  if (service === 'large' && !tee && garmentName !== 'Tank') needsReview('Request a custom vinyl quote for this garment.');
  if (service === 'screen' && locations > 1) needsReview('Request a screen printing quote for multiple locations.');
  if (locations > 6 || colors > 10) needsReview('Please request a quote for this design.');
  const s = config.services[service], rules = config.rules;
  const speed = rushDays >= standardDays ? 'hot_rush' : rushDays > 0 ? 'rush' : 'standard';
  const isStock = (tee && ['dtf','screen','poly'].includes(service)) || ['cap','polo'].includes(service);
  // Stock blanks are already included in the menu. Preserve margin on cost
  // increases and retain any higher, explicit catalog retail price.
  const rawCost = (qualityTier === 'Standard' && isStock && blankRetail == null) ? s.blank : Number(garmentCost);
  if (!Number.isFinite(rawCost) || rawCost < 0) needsReview('Please confirm garment availability with our team.');
  const blankDelta = Math.max(0,rawCost-s.blank);
  const costDelta = blankDelta + Math.max(0,sizeUpchargeTotal)/q;
  const grossUp = (1+s.waste/100)/(1-(s.target + rules.card)/100);
  let extra = Math.max(costDelta*grossUp, Number(blankRetail || 0)-s.blank*grossUp + Math.max(0,sizeUpchargeTotal)*grossUp/q, 0);
  let extraCost = costDelta, extraMinutes = 0, once = 0, onceCost = 0;
  if (locations > 1) {
    const supply = supplierCost(config.kolormatrix,service);
    const material = (supply.vinyl ?? s.material) + (supply.paper ?? 0);
    const more = locations-1;
    if (service === 'dtf' || service === 'poly') {
      extra += quantityTotal(config.backRates,q)/q + Math.max(0,more-1)*rules.smallLogo;
      extraCost += material*more;
      extraMinutes += s.minutes*more;
    } else if (service === 'large') {
      extra += more*quantityTotal(s.rates,q)/q;
      extraMinutes += more*s.minutes;
      extraCost += more*material;
    } else if (sewing(service)) {
      const unit = quote(config,{service:'stitch',quantity:q,stitches:i.stitches});
      if (unit.quoteRequired) needsReview(unit.reason);
      extra += (unit.totalCents-unit.setupCents)/100/q*more;
      once += unit.setupCents/100*more;
      onceCost += unit.costCents/100*more;
    }
  }
  const result = quote(config,{service,quantity:q,colors,stitches:i.stitches,speed,extra,extraCost,extraMinutes,once,onceCost,standalone:false});
  if (result.quoteRequired) needsReview(result.reason);
  return {total: result.totalCents/100, setup: result.setupCents/100, rushSurcharge: result.rushCents/100,
    turnaroundDays: speed === 'hot_rush' ? 0 : speed === 'rush' ? 1 : standardDays};
}

