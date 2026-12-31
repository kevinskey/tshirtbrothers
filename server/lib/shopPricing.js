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

// A complete, versioned document prevents a partially saved price list or a
// newly added service silently inheriting unrelated cost/margin assumptions.
export function validatePricing(config) {
  sameFields(config, DEFAULT_PRICING, 'pricing');
  sameFields(config.services, DEFAULT_PRICING.services, 'services');
  sameFields(config.rules, DEFAULT_PRICING.rules, 'rules');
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
    if (template.supplierCosts) {
      requireValue(service.material === null && Array.isArray(service.supplierCosts) &&
        service.supplierCosts.length === 3, id + ' needs three supplier tiers.');
      for (const v of service.supplierCosts) if (v !== null) amount(v,id+' supplier cost',100000,0.0001);
    } else amount(service.material,id + ' material');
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
  const material = s.supplierCosts ? s.supplierCosts[tier] : s.material;
  if (material === null) return manual('Please confirm availability and price with our team for this width and turnaround.');
  const screens = id === 'screen' ? amount(job.colors ?? 1,'Screen count',60,1,true) : 1;
  const stitchCount = sewing(id) ? amount(job.stitches ?? r.includedStitches,'Stitches',500000,1,true) : 0;
  const units = sewing(id) && job.digitize !== false ? 1 : 0;
  const stitchExtra = Math.ceil(Math.max(0, stitchCount - r.includedStitches)/1000) * r.stitchIncrement;
  const base = cents(roll(id) ? s.rates[tier] * q : quantityTotal(s.rates,q));
  // Only product choices cross the public API. Add-on rates come from the shop.
  const options = vinyl(id)
    ? (amount(job.vinylColors ?? 1,'Vinyl colors',6,1,true)-1)*r.extraColor + (job.glitter === true ? r.glitter : 0)
    : (id === 'mug' || id === 'tumbler') && job.personalize === true ? r.giftName : 0;
  const extras = cents(q * ((screens-1)*r.screenPrint + stitchExtra + options + amount(job.extra ?? 0,'Extra price')));
  const min = vinyl(id) && job.standalone === false ? 0 : cents(s.minimum);
  const production = Math.max(min, base + extras);
  const rushCents = roll(id) ? 0 : Math.round(production * [0,r.nextDay,r.sameDay][tier] / 100 + 1e-7);
  const setupCents = cents(amount(job.once ?? 0,'One-time price') + (screens-1)*r.screenSetup + units*r.digitize);
  const listCents = production + rushCents + setupCents;
  const materials = (s.blank + material + amount(job.extraCost ?? 0,'Extra cost') + (screens-1)*r.screenInk)*q*(1+s.waste/100);
  const labor = ((s.minutes + (screens-1)*r.screenMinutes + amount(job.extraMinutes ?? 0,'Extra minutes'))*q + s.setupMinutes) * r.labor/60;
  const hours = q * stitchCount / r.spm / 60;
  const other = s.setupCost * screens + s.handling + amount(job.onceCost ?? 0,'One-time cost')
    + (tier ? amount(job.rushCost ?? 0,'Rush cost') : 0) + units*r.digitizeCost;
  const costCents = cents(materials + labor + hours*r.machine + other);
  const floorCents = Math.ceil((costCents + 100*r.fixed) / (1-(r.card+s.target)/100) - 1e-7);
  const totalCents = Math.max(floorCents, listCents);
  if (!Number.isSafeInteger(totalCents) || totalCents > 99999999) return manual('Please contact us for a custom price.');
  const feeCents = cents(totalCents*r.card/10000 + r.fixed);
  const contributionCents = totalCents - costCents - feeCents;
  return {totalCents, listCents, costCents, floorCents, feeCents, contributionCents,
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
    const more = locations-1;
    if (service === 'dtf' || service === 'poly') {
      extra += quantityTotal(config.backRates,q)/q + Math.max(0,more-1)*rules.smallLogo;
      extraCost += s.material*more;
      extraMinutes += s.minutes*more;
    } else if (service === 'large') {
      extra += more*quantityTotal(s.rates,q)/q;
      extraMinutes += more*s.minutes;
      extraCost += more*s.material;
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

