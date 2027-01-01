// The 2027 Thank You Gift, as a slim strip at the very top of the home page.
// The whole strip is one link to the keychain page (/thank-you-gift).
import { Link } from 'react-router-dom';
import { Gift, ArrowRight } from 'lucide-react';

export default function ThankYouGiftBanner() {
  return (
    <Link to="/thank-you-gift" aria-label="2027 Thank You Gift: design your keychain"
      className="group block" style={{ backgroundColor: '#1f2a44' }}>
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-2.5 sm:px-6 lg:px-8">
        <div className="flex min-w-0 items-center gap-2.5">
          <Gift className="h-5 w-5 shrink-0 text-green-400" />
          <div className="min-w-0 leading-tight">
            <div className="font-black text-white text-sm sm:text-base">
              2027 <span className="text-orange-400">Thank You</span> Gift
            </div>
            <div className="text-xs text-gray-300 sm:text-sm">
              Custom keychain. Past customers: <strong className="font-black text-white">your first one is on us.</strong>
            </div>
          </div>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-orange-500 px-3 py-1.5 text-xs font-black text-white transition group-hover:bg-orange-600 sm:text-sm">
          Get yours <ArrowRight className="h-3.5 w-3.5" />
        </span>
      </div>
    </Link>
  );
}
