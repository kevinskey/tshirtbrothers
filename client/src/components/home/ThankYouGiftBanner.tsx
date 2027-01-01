// The 2027 Thank You Gift, as a strip at the very top of the home page. Type
// is sized to read easily on a phone (Kevin found the slimmer one too small).
// The whole strip is one link to the keychain page (/thank-you-gift).
// Phones: icon, title and button share the first row and the description
// gets the full width beneath, so 16px text is not squeezed beside the
// button. sm+: description sits under the title, button spans both rows.
import { Link } from 'react-router-dom';
import { Gift, ArrowRight } from 'lucide-react';

export default function ThankYouGiftBanner() {
  return (
    <Link to="/thank-you-gift" aria-label="2027 Thank You Gift: design your keychain"
      className="group block" style={{ backgroundColor: '#1f2a44' }}>
      <div className="mx-auto grid max-w-7xl grid-cols-[auto_1fr_auto] items-center gap-x-2.5 gap-y-1.5 px-4 py-3.5 sm:gap-x-4 sm:gap-y-0.5 sm:px-6 sm:py-4 lg:px-8">
        <Gift className="h-6 w-6 shrink-0 text-green-400 sm:row-span-2 sm:h-9 sm:w-9" />
        <div className="min-w-0 text-lg font-black leading-tight text-white sm:text-2xl">
          2027 <span className="text-orange-400">Thank You</span> Gift
        </div>
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-orange-500 px-3 py-2 text-sm font-black text-white transition group-hover:bg-orange-600 sm:col-start-3 sm:row-span-2 sm:row-start-1 sm:px-5 sm:py-3 sm:text-lg">
          Get yours <ArrowRight className="h-4 w-4 sm:h-5 sm:w-5" />
        </span>
        {/* Always exactly two lines, the second starting at "Past": each line
            is nowrap and the phone font scales with the width so neither
            line can wrap on a narrow screen. */}
        <div className="col-span-3 text-[clamp(13px,4.1vw,16px)] leading-snug text-gray-100 sm:col-span-1 sm:col-start-2 sm:row-start-2 sm:text-lg">
          <span className="block whitespace-nowrap">A Custom Keychain for your business.</span>
          <span className="block whitespace-nowrap">Past customers: <strong className="font-black text-white">your first one is on us.</strong></span>
        </div>
      </div>
    </Link>
  );
}
