import { Router } from 'express';
import { filmPurchase } from '../lib/kolorMatrix.js';
import { authenticate, adminOnly } from '../middleware/auth.js';
import { validatePricing, quote, QUANTITIES, PricingInputError } from '../lib/shopPricing.js';
import { readPricing, savePricing } from '../services/shopPricing.js';

const wrap = fn => async (req,res,next) => {
  res.set('Cache-Control','private, no-store');
  try { await fn(req,res); } catch (e) {
    if (e instanceof PricingInputError) return res.status(400).json({error:e.message});
    next(e);
  }
};
export const adminRouter = Router();
adminRouter.use(authenticate, adminOnly);
adminRouter.get('/', wrap(async (_req,res) => res.json(await readPricing())));
adminRouter.put('/', wrap(async (req,res) => {
  const {config,version} = req.body ?? {};
  const saved = await savePricing(version,config,req.user.id);
  if (!saved) return res.status(409).json({error:'Pricing changed in another session. Reload before saving.'});
  res.json(saved);
}));
adminRouter.post('/preview', wrap(async (req,res) => {
  const {config,input} = req.body ?? {};
  res.json(quote(validatePricing(config),input ?? {}));
}));

// Model a combined DTF purchase without changing stock, settings or an order.
adminRouter.post('/supplier-preview', wrap(async (req,res) => {
  const {config,lines} = req.body ?? {};
  validatePricing(config);
  if (!Array.isArray(lines) || !lines.length || lines.length > 20 || lines.some(l=>!l || typeof l !== 'object'))
    throw new PricingInputError('Include 1–20 sheet sizes.');
  const result = filmPurchase(config.kolormatrix,lines);
  if (result.error) throw new PricingInputError(result.error);
  res.json(result);
}));

// Only calculated selling prices and customer fees may leave the server.
export function menu({version, config}) {
  const {digitize, includedStitches, stitchIncrement, nextDay, sameDay, pressOnly, smallLogo,
    screenSetup, screenPrint, complexVinyl, extraColor, glitter, artMin, artMax, giftName, allOver} = config.rules;
  return {version,quantities:QUANTITIES, rules:{digitize, includedStitches, stitchIncrement, nextDay,
    sameDay, pressOnly, smallLogo, screenSetup, screenPrint, complexVinyl, extraColor, glitter,
    artMin,artMax,giftName,allOver},
    services: Object.entries(config.services).map(([id,s]) => {
      const quantities = id.startsWith('g') ? [1,2,5,10,15,20] : QUANTITIES;
      return {id,name:s.name, quantities, totals:quantities.map(quantity =>
        quote(config,{service:id,quantity,digitize:false}).totalCents ?? null)};
    })};
}
const router = Router();
router.get('/menu',wrap(async (_req,res) => res.json(menu(await readPricing()))));
router.post('/estimate',wrap(async (req,res) => {
  const {service,quantity,speed,colors,stitches,vinylColors,glitter,personalize,digitize} = req.body ?? {};
  const {version,config} = await readPricing();
  const result = quote(config,{service,quantity,speed,colors,stitches,vinylColors,glitter,personalize,digitize:digitize !== false});
  if (result.quoteRequired) return res.json(result);
  res.json({version,totalCents:result.totalCents});
}));
export default router;
