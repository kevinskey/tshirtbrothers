// The 2027 Thank You Gift, as a strip at the very top of the home page. Type
// is sized to read easily on a phone (Kevin found the slimmer one too small).
// The whole strip is one link to the keychain page (/thank-you-gift).
import { Link } from 'react-router-dom';
import { Gift, ArrowRight } from 'lucide-react';

export default function ThankYouGiftBanner() {
  return (
    <Link to="/thank-you-gift" aria-label="2027 Thank You Gift: design your keychain"
      className="group block" style={{ backgroundColor: '#1f2a44' }}>
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-4 sm:px-6 lg:px-8">
        <div className="flex min-w-0 items-center gap-3">
          <Gift className="h-8 w-8 shrink-0 text-green-400" />
          <div className="min-w-0 leading-snug">
            <div className="font-black text-white text-xl sm:text-2xl">
              2027 <span className="text-orange-400">Thank You</span> Gift
            </div>
            <div className="mt-0.5 text-base text-gray-100 sm:text-lg">
              Custom keychain. Past customers: <strong className="font-black text-white">your first one is on us.</strong>
            </div>
          </div>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-orange-500 px-4 py-2.5 text-base font-black text-white transition group-hover:bg-orange-600 sm:text-lg">
          Get yours <ArrowRight className="h-5 w-5" />
        </span>
      </div>
    </Link>
  );
}
