import { quote, PricingInputError } from './shopPricing.js';

export function embroiderySpeeds(rules) {
  return [
    {key:'standard', label:'Standard (5–7 business days)', pct:0, speed:'standard'},
    {key:'next_day', label:'Next business day', pct:rules.nextDay, speed:'rush'},
    {key:'same_day', label:'Same business day', pct:rules.sameDay, speed:'hot_rush'},
  ];
}

// Every design has its own quantity and stitch count. Only the first run
// includes the stock garment. Credit cleared digitizing-only payments once.
export function priceShopEmbroidery(config, input) {
  const rules = config.rules;
  const service = input.shopService || 'stitch';
  const speed = embroiderySpeeds(rules).find(s => s.key === (input.rush || 'standard'));
  const qty = input.quantity;
  const designs = input.designs?.length ? input.designs : [input];
  const positive = n => Number.isSafeInteger(n) && n > 0;
  const cents = n => Math.round(n * 100 + 1e-7);
  const err = error => ({error});
  if (!speed || !['stitch','cap','polo'].includes(service)) return err('Choose a current embroidery service and turnaround.');
  if (!positive(qty) || qty >= 250 || designs.length > 6) return err('Use 1–249 garments and up to six designs, or quote manually.');
  if (service !== 'stitch' && (designs[0].quantity !== qty || input.garmentCentsPerPiece || input.garments?.length)) {
    return err('The first run must cover every stock garment. The price already includes the garment.');
  }
  const lines = [];
  const push = (key,label,costCents,retailCents) => lines.push({key,label,costCents,retailCents});
  const add = (key,label,rule,count) => push(key,label + ' × ' + count,cents(rules[rule+'Cost']*count),cents(rules[rule]*count));
  let rush = 0, setup = 0;
  for (const [i,d] of designs.entries()) {
    if (!positive(d.stitchCount) || !positive(d.quantity)) return err('Each design needs a positive stitch count and run quantity.');
    if (input.capBack && d.stitchCount > 3000) return err('Cap backs are limited to 3,000 stitches.');
    const id = i ? 'stitch' : service;
    let result;
    try {
      result = quote(config,{service:id,quantity:d.quantity,stitches:d.stitchCount,digitize:!input.skipDigitizing,speed:speed.speed});
    } catch (e) {
      if (e instanceof PricingInputError) return err(e.message);
      throw e;
    }
    if (result.quoteRequired) return err(result.reason);
    const name = config.services[id].name + (d.label ? ' · ' + d.label : '');
    push('stitching',name+' × '+d.quantity+' · '+d.stitchCount+' stitches'+(d.estimated?' (estimated)':''),
      result.costCents-(input.skipDigitizing ? 0 : cents(rules.digitizeCost)),result.totalCents-result.setupCents-result.rushCents);
    rush += result.rushCents;
    setup += result.setupCents;
  }
  if (input.isCap && service === 'stitch') add('caps','Cap handling','capFee',qty);
  if (input.capBack) add('cap_back','Cap back','capBack',qty);
  if (input.letteringLines) {
    if (!positive(input.letteringLines)) return err('Check lettering lines.');
    add('lettering','Lettering setup','lettering',input.letteringLines);
  }
  for (const p of input.personalizations || []) {
    const size = String(p.sizeInches);
    const i = ['0.5','1','2','3','4'].indexOf(size);
    if (i < 0 || !positive(p.count)) return err('Check personalization size and count.');
    add('personalization','Monogram '+size+' in','mono'+i,p.count);
    if (p.secondLine) add('personalization','Monogram second line','monoExtra'+i,p.count);
  }
  if (rush) push('rush',speed.label + ' (+'+speed.pct+'%)',0,rush);
  if (setup) push('digitizing','Digitizing × '+designs.length,cents(rules.digitizeCost)*designs.length,setup);
  const credit = input.depositCents || 0;
  if (credit) push('digitizing_deposit','Digitizing already paid',0,-credit);
  const garments = input.garments?.length ? input.garments : input.garmentCentsPerPiece
    ? [{quantity:qty,centsPerPiece:input.garmentCentsPerPiece,costCentsPerPiece:input.garmentCostCentsPerPiece}] : [];
  for (const g of garments) {
    const cost = g.costCentsPerPiece ?? 0;
    if (!positive(g.quantity) || !Number.isInteger(g.centsPerPiece) || g.centsPerPiece < 0 || !Number.isInteger(cost) || cost < 0)
      return err('Check the garment costs, prices and quantities.');
    if (g.centsPerPiece) push('garment',(g.label || 'Garment')+' × '+g.quantity,cost*g.quantity,g.centsPerPiece*g.quantity);
  }
  for (const line of input.extraLines || []) {
    const label = String(line.label || '').trim();
    if (!label || !positive(Math.abs(line.amountCents))) return err('Each adjustment needs a label and a nonzero amount.');
    push('custom',label,0,line.amountCents);
  }
  const totalCents = lines.reduce((t,l) => t+l.retailCents,0);
  const costCents = lines.reduce((t,l) => t+l.costCents,0);
  const floor = Math.ceil((costCents+rules.fixed*100)/(1-(config.services[service].target+rules.card)/100)-1e-7);
  if (totalCents+credit < floor) return err('This quote is below the margin target. Increase the garment price or reduce the discount.');
  if (!positive(totalCents) || totalCents > 99999999 || totalCents < setup-credit) return err('Check the adjustments and payments on this quote.');
  return {lines, costCents, totalCents, retailCents:totalCents, rushLabel:speed.label};
}
