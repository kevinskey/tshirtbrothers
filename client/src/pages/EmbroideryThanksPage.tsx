import { useEffect, useState } from 'react';
import { useParams, useSearchParams, Link } from 'react-router-dom';
import Seo from '@/components/Seo';
import { embroideryStatus, type Notice } from '@/lib/embroideryStatus';
import { Check, CircleAlert, Loader2 } from 'lucide-react';

const unavailable: Notice = {
  title: 'Unable to confirm your request', tone: 'attention',
  detail: 'Check the link or contact the shop. If you just checked out, please don’t pay again.',
};

export default function EmbroideryThanksPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const token = params.get('t');
  const checkout = params.get('checkout');
  return <StatusPage key={JSON.stringify([id, token, checkout])} id={id} token={token} checkout={checkout} />;
}

function StatusPage({ id, token, checkout }: { id?: string; token: string | null; checkout: string | null }) {
  const [notice, setNotice] = useState<Notice>({ title: 'Checking your request…', detail: '', tone: 'waiting' });

  useEffect(() => {
    if (!id || !token) { setNotice(unavailable); return; }
    const endpoint = `/api/embroidery/requests/${id}/status?t=${encodeURIComponent(token)}`;
    const controller = new AbortController();
    let timer: number;
    async function load(tries: number) {
      try {
        const res = await fetch(endpoint, {
          cache: 'no-store', signal: controller.signal,
        });
        if (!res.ok) throw new Error('Status unavailable');
        const result = embroideryStatus(await res.json(), checkout);
        if (controller.signal.aborted) return;
        if (result.tone !== 'waiting') { window.clearTimeout(timeout); setNotice(result); return; }
        if (tries >= 10) {
          window.clearTimeout(timeout);
          setNotice({ title: 'Payment confirmation pending', tone: 'attention',
            detail: 'We haven’t verified payment for request #' + id + '. Please contact us before trying another payment.' });
          return;
        }
        setNotice(result);
        timer = window.setTimeout(() => load(tries + 1), 2000);
      } catch {
        window.clearTimeout(timeout);
        if (!controller.signal.aborted) setNotice(unavailable);
      }
    }
    const timeout = window.setTimeout(() => {
      controller.abort();
      window.clearTimeout(timer);
      setNotice(unavailable);
    }, 35000);
    load(0);
    return () => { controller.abort(); window.clearTimeout(timer); window.clearTimeout(timeout); };
  }, [id, token, checkout]);

  return (
    <div className="mx-auto max-w-xl px-4 py-16 text-center">
      <Seo noindex path="/embroidery/thanks" title="Embroidery Request — T-Shirt Brothers" description="Check the status of your embroidery request." />
      <div role="status">
        {notice.tone === 'waiting' ? <Loader2 className="mx-auto mb-4 h-8 w-8 animate-spin text-gray-400" aria-hidden />
          : notice.tone === 'attention' ? <CircleAlert className="mx-auto mb-4 h-10 w-10 text-amber-600" aria-hidden />
          : <Check className="mx-auto mb-4 h-14 w-14 rounded-full bg-green-100 p-3 text-green-600" aria-hidden />}
        <h1 className="text-2xl font-bold">{notice.title}</h1>
        <p className="mt-3 text-sm text-gray-600">{notice.detail}</p>
      </div>
      {notice.tone === 'attention' && <a className="mt-4 block font-semibold underline" href="mailto:info@tshirtbrothers.com">Email the shop</a>}
      <Link to="/" className="mt-8 inline-block text-sm text-gray-500 underline">Back to T-Shirt Brothers</Link>
    </div>
  );
}
