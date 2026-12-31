import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, CheckCircle2, MapPin } from 'lucide-react';
import Layout from '@/components/layout/Layout';
import { embroideryLink } from '@/lib/embroideryEstimate';
import Seo from '@/components/Seo';

type Product = { id: string; name: string; quantities: number[]; totals: (number | null)[] };
type Menu = { services: Product[]; rules: Record<string, number>; version: number };
type Estimate = { totalCents?: number; reason?: string };
const money = (cents: number) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const groups = [
  { label: 'DTF', products: ['dtf','x4','x10','x11','g12','g22','g34'] },
  { label: 'Screen print', products: ['screen'] },
  { label: 'Embroidery', products: ['polo','cap','stitch'] },
  { label: 'Vinyl', products: ['small','large','name','number','pair'] },
  { label: 'Sublimation', products: ['poly','mug','tumbler'] },
];
const inputStyle = 'mt-1.5 block w-full min-w-0 rounded-lg border border-gray-300 px-3 py-3 text-base font-medium text-gray-900 focus:border-orange-600 focus:ring-1 focus:ring-orange-600';
const labelStyle = 'block min-w-0 text-sm font-semibold text-gray-700';
const speeds = ['Standard','Next business day','Same day'];

async function getPriceData<T>(path: string, params?: RequestInit): Promise<T> {
  const res = await fetch('/api/shop-pricing/' + path, { cache: 'no-store', ...params });
  if (!res.ok) throw new Error('Pricing is temporarily unavailable.');
  return res.json();
}
export default function ShopPricingPage() {
  const [service, setService] = useState('dtf');
  const [quantity, setQuantity] = useState('24');
  const [speed,setSpeed] = useState('standard');
  const [colors,setColors] = useState('1');
  const [stitches,setStitches] = useState('');
  const [vinylColors,setVinylColors] = useState('1');
  const [glitter,setGlitter] = useState(false);
  const [personalize,setPersonalize] = useState(false);
  const [digitize,setDigitize] = useState(true);
  const { data:menu, isError, refetch } = useQuery({
    queryKey:['shop-menu'],queryFn:() => getPriceData<Menu>('menu'),retry:1,refetchOnMount:'always',
  });
  const group = groups.find(g => g.products.includes(service))!;
  const product = menu?.services.find(s => s.id === service);
  const roll = service.startsWith('g');
  const embroidery = group.label === 'Embroidery';
  const gift = service === 'mug' || service === 'tumbler';
  const vinyl = group.label === 'Vinyl';
  const screen = service === 'screen';
  const included = menu?.rules.includedStitches ?? 8000;
  const count = Number(quantity);
  const job = {service, quantity:count,speed,colors:screen ? Number(colors) : 1,
    vinylColors: vinyl ? Number(vinylColors) : undefined, glitter: vinyl && glitter, personalize: gift && personalize,
    stitches: embroidery ? Number(stitches || included) : undefined, digitize: embroidery && digitize};
  const valid = Number.isInteger(count) && count >= 1 && count <= 1000000 &&
    (!embroidery || (Number.isInteger(job.stitches) && job.stitches! > 0 && job.stitches! <= 500000));
  const {data:result, isError:estimateError} = useQuery({
    queryKey: ['shop-estimate', menu?.version, job], enabled: valid && !!menu, retry:1,
    queryFn:({signal})=>getPriceData<Estimate>('estimate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(job),signal}),
  });
  const total = valid ? result?.totalCents : undefined;
  const change = (id: string) => {
    if (roll !== id.startsWith('g')) setQuantity(id.startsWith('g') ? '5' : '24');
    setService(id);
  };
  const description = roll ? 'One print-ready sheet, measured in whole feet. Pressing is separate.'
    : service.startsWith('x') ? 'Single transfer only. Price includes any applicable order minimum.'
    : group.label === 'Vinyl' ? 'Application on your garment. One color included. Standalone order minimums apply.'
    : embroidery ? (service === 'stitch' ? 'Decoration only on your garment.' : 'Includes the stock garment and one flat logo.') + ' Final stitch count depends on your artwork.'
    : service === 'mug' || service === 'tumbler' ? 'One wrap, same artwork on each item. Personalization is extra.'
    : service === 'poly' ? 'One center print on a white or light polyester T-shirt. Does not include all-over printing.'
    : 'Stock S–XL tee, one print location and the same artwork on every shirt.';
  const summary = [product?.name, quantity + (roll ? ' ft' : ' pieces'), speeds[['standard','rush','hot_rush'].indexOf(speed)],
    gift && personalize && 'Individual names', vinyl && vinylColors+' vinyl colors', vinyl && glitter && 'Glitter',
    screen && colors+' screens', embroidery && job.stitches+' stitches', embroidery && (digitize?'New logo':'Existing file'),
    total && money(total) + ' estimated before tax'].filter(Boolean).join(' · ');
  const email = 'mailto:info@tshirtbrothers.com?subject=' + encodeURIComponent('Quote request – ' + (product?.name ?? 'Custom order')) +
    '&body=' + encodeURIComponent('Please confirm pricing and availability for this order.\n\n' + summary + '\n\nNeeded by:\nSizes and colors:\nPhone:');
  return (
    <Layout>
      <Seo title="Custom printing prices | TShirt Brothers" path="/pricing" description="Estimate custom shirts, transfers, embroidery, vinyl and sublimation for pickup in Fairburn, Georgia."/>
      <div className="bg-stone-50 px-4 py-7 sm:py-12">
        <div className="mx-auto max-w-5xl">
          <div className="flex items-center gap-1.5 text-sm font-semibold text-orange-800"><MapPin size={16}/>Fairburn pickup</div>
          <h1 className="mt-2 font-display text-3xl font-extrabold tracking-tight text-gray-950 sm:text-5xl">Price your order</h1>
          <p className="mt-2 text-sm text-gray-600 sm:text-base">Choose a service and quantity to see current pricing before tax and delivery.</p>
          <div className="my-5 flex flex-wrap gap-2" aria-label="Printing services">
            {groups.map(g=><button type="button" key={g.label} aria-pressed={g===group} onClick={()=>change(g.products[0]!)}
              className={'rounded-full px-4 py-2.5 text-sm font-bold '+(g===group?'bg-gray-950 text-white':'border border-gray-300 bg-white text-gray-700')}>{g.label}</button>)}
          </div>
          {isError ? <div role="alert">Pricing is unavailable. <button className="underline" onClick={()=>void refetch()}>Try again</button> or <a className="underline" href="tel:+14706221392">call the shop</a>.</div> :
            !menu || !product ? <p role="status">Loading prices…</p> : <>
          <div className="grid min-w-0 gap-4 md:grid-cols-[1.35fr_1fr]">
            <div className="min-w-0 rounded-2xl border border-gray-200 bg-white p-5 sm:p-7">
              <label className={labelStyle}>Product<select className={inputStyle} value={service} onChange={e=>change(e.target.value)}>
                {group.products.map(id => <option key={id} value={id}>{menu.services.find(s=>s.id===id)?.name}</option>)}
              </select></label>
              <p className="mt-2 text-sm text-gray-600">{description}</p>
              <div className="mt-5 grid grid-cols-[minmax(0,1fr)_minmax(0,1.8fr)] gap-3">
                <label className={labelStyle}>{roll?'Feet':'Quantity'}<input className={inputStyle} type="number" inputMode="numeric" min="1" step="1" value={quantity} onChange={e=>setQuantity(e.target.value)}/></label>
                <label className={labelStyle}>Turnaround<select className={inputStyle} value={speed} onChange={e=>setSpeed(e.target.value)}>
                  {['standard','rush','hot_rush'].map((key,i)=><option value={key} key={key}>{speeds[i]}</option>)}
                </select></label>
              </div>
              {gift && <label className="mt-4 flex items-center gap-2 text-sm"><input type="checkbox" checked={personalize} onChange={e=>setPersonalize(e.target.checked)}/>Personalized name (+{money(menu.rules.giftName!*100)} each)</label>}
              {vinyl && <div className="mt-4 space-y-3">
                <label className={labelStyle}>Vinyl colors<select className={inputStyle} value={vinylColors} onChange={e=>setVinylColors(e.target.value)}>
                  {[1,2,3,4,5,6].map(n=><option key={n}>{n}</option>)}</select></label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={glitter} onChange={e=>setGlitter(e.target.checked)}/>Glitter finish (+{money(menu.rules.glitter!*100)} each)</label>
              </div>}
              {screen && <label className={labelStyle+' mt-4'}>Ink colors including any underbase<select className={inputStyle} value={colors} onChange={e=>setColors(e.target.value)}>
                {[1,2,3,4,5,6].map(n=><option key={n}>{n}</option>)}</select></label>}
              {embroidery && <div className="mt-4 space-y-3"><label className={labelStyle}>Stitches per logo<input className={inputStyle} type="number" placeholder={String(included)} value={stitches} min={1} onChange={e=>setStitches(e.target.value)}/></label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={digitize} onChange={e=>setDigitize(e.target.checked)}/>New logo digitizing (+{money(menu.rules.digitize!*100)} once)</label></div>}
            </div>
            <section className="flex flex-col justify-between rounded-2xl bg-gray-950 p-6 text-white sm:p-7">
              <div aria-live="polite">
                <h2 className="text-sm font-semibold text-orange-300">Estimated pickup total</h2>
                {total != null ? <><div className="mt-2 break-words text-4xl font-extrabold tracking-tight sm:text-5xl">{money(total)}</div>
                <p className="mt-2 text-gray-200">{money(total/count)} per {roll?'foot':'item'} on average</p></>
                : <p className="mt-3 font-medium">{!valid?'Enter a valid whole number.':estimateError?'Call us to confirm pricing.':result?.reason ?? 'Calculating…'}</p>}
                <p className="mt-4 flex gap-2 text-sm text-gray-300"><CheckCircle2 className="shrink-0 text-orange-300" size={17}/>We confirm stock, artwork and production time before accepting rush jobs.</p>
              </div>
              <div className="mt-5 space-y-3">
                {total != null && (roll || embroidery || ['dtf','screen','poly'].includes(service)) &&
                  <Link className="flex items-center justify-center gap-2 rounded-lg bg-orange-500 px-4 py-3 font-bold text-gray-950 hover:bg-orange-400" to={roll?'/dtf?width='+service.slice(1)+'&feet='+count+'&tier='+speed:embroidery?embroideryLink(job):'/quote/classic?method='+encodeURIComponent(screen?'Screen Print':service==='poly'?'Sublimation':'DTF')+'&qty='+count+'&colors='+colors+'&speed='+speed}>
                    {roll?'Build a sheet':embroidery?'Send your logo':'Continue with artwork'}<ArrowRight size={18}/></Link>}
                <a href={email} className="block rounded-lg border border-gray-500 p-3 text-center text-sm font-semibold hover:bg-gray-800">Email this request to the shop</a>
              </div>
            </section>
          </div>
          <h2 className="mt-8 text-lg font-bold">Standard pricing {roll?'per foot':'per item'}</h2>
          <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-6">
            {product.quantities.map((q,i)=> <button key={q} type="button" className="rounded-xl border border-gray-200 bg-white p-3 text-center hover:border-orange-500" onClick={()=>{setQuantity(String(q));setSpeed('standard');setColors('1');setStitches('');setDigitize(false);setPersonalize(false);setGlitter(false);setVinylColors('1');}}>
              <span className="block text-xs font-medium text-gray-600">{q} {roll?'ft':q===1?'item':'items'}</span>
              <span className="mt-1 block font-bold text-gray-950">{product.totals[i]!=null?money(product.totals[i]!/q):'Ask us'}</span>
            </button>)}
          </div>
          <p className="mt-2 text-sm text-gray-600">Tap a quantity for the standard estimate. {embroidery?'Based on a ready stitch file, up to '+included.toLocaleString()+' stitches.':screen?'Based on one ink.':''} Unit prices are rounded.</p>
          <div className="mt-6 border-t border-gray-200 pt-5 text-sm leading-6 text-gray-600">
            {group.label==='Vinyl' ? <>Complex cuts from {money(menu.rules.complexVinyl!*100)}. Extra color {money(menu.rules.extraColor!*100)}. Glitter {money(menu.rules.glitter!*100)} extra.</>
              : group.label==='Sublimation' ? <>Personalized gifts add {money(menu.rules.giftName!*100)} each. Ask about all-over shirts from {money(menu.rules.allOver!*100)}.</>
              : embroidery ? <>Each additional 1,000 stitches or fraction adds {money(menu.rules.stitchIncrement!*100)} per piece.</>
              : screen ? <>Additional screens add {money(menu.rules.screenSetup!*100)} each plus {money(menu.rules.screenPrint!*100)} per tee, subject to setup costs.</>
              : <>Pressing starts at {money(menu.rules.pressOnly!*100)} per garment. Extra small logo {money(menu.rules.smallLogo!*100)}.</>}
            {' '}Artwork preparation when needed runs {money(menu.rules.artMin!*100)}–{money(menu.rules.artMax!*100)} with approval.
          </div>
          </>}
        </div>
      </div>
    </Layout>
  );
}
