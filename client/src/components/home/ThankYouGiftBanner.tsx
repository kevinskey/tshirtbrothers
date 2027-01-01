// The 2027 Thank You Gift, at the very top of the home page. The whole
// banner is one link to the keychain page (/thank-you-gift).
import { Link } from 'react-router-dom';
import { Gift, ArrowRight } from 'lucide-react';

export default function ThankYouGiftBanner() {
  return (
    <Link to="/thank-you-gift" aria-label="2027 Thank You Gift: design your keychain"
      className="group block text-center" style={{ backgroundColor: '#1f2a44' }}>
      <div className="mx-auto max-w-5xl px-4 py-8 sm:py-12">
        <p className="font-black uppercase tracking-[0.3em] text-orange-400 text-xs sm:text-sm">TShirt Brothers</p>
        <h2 className="mt-2 font-black text-4xl sm:text-6xl leading-tight text-white">
          2027 <span className="text-orange-400">Thank You</span> Gift
        </h2>
        <p className="mt-4 text-base sm:text-lg text-gray-200 max-w-2xl mx-auto">
          A keychain we 3D-print for you, with your business name and a QR code that opens your link.
          If you ordered from us before 2027, <strong className="font-black text-white">your first one is on us.</strong>
        </p>
        <div className="mt-6 inline-flex flex-wrap items-center justify-center gap-x-6 gap-y-2 rounded-xl bg-white/10 px-5 py-3 text-sm text-white">
          <span className="inline-flex items-center gap-2"><Gift className="h-4 w-4 text-green-400" /> One free for past customers</span>
          <span>$15 each with tap tag</span>
          <span>$50 with AirTag</span>
        </div>
        <div className="mt-6">
          <span className="inline-flex items-center gap-2 rounded-xl bg-orange-500 px-6 py-3 text-lg font-black text-white transition group-hover:bg-orange-600">
            Design your keychain <ArrowRight className="h-5 w-5" />
          </span>
        </div>
      </div>
    </Link>
  );
}
