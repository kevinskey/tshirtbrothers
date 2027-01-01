import ThankYouGiftBanner from '@/components/home/ThankYouGiftBanner';
import Layout from '@/components/layout/Layout';
import Seo from '@/components/Seo';
import HeroSection from '@/components/home/HeroSection';
import ServicesGrid from '@/components/home/ServicesGrid';
import FeaturedBrands from '@/components/home/FeaturedBrands';
import DeliveryBanner from '@/components/home/DeliveryBanner';
import GoogleReviews from '@/components/home/GoogleReviews';
import BottomCTA from '@/components/home/BottomCTA';
import HowItWorksSection from '@/components/home/HowItWorksSection';
import PricingHint from '@/components/home/PricingHint';
import QuoteCTA from '@/components/home/QuoteCTA';
import DtfPromo from '@/components/home/DtfPromo';
import SalesPopup from '@/components/home/SalesPopup';

export default function HomePage() {
  return (
    <Layout>
      <Seo
        title="Same-Day & Rush Custom T-Shirt Printing in Atlanta | TShirt Brothers"
        description="Need custom shirts today? TShirt Brothers offers rush custom apparel printing, DTF transfers and embroidery in Fairburn, serving metro Atlanta. Same-day printing subject to availability. No minimums; local pickup."
        path="/"
        alternates={{ en: '/', es: '/es', 'x-default': '/' }}
      />
      <ThankYouGiftBanner />
      <HeroSection />
      <SalesPopup />
      
      <ServicesGrid />
      <DtfPromo />
      <QuoteCTA />
      <HowItWorksSection />
      <PricingHint />
      <FeaturedBrands />
      
      <DeliveryBanner />
      <GoogleReviews />
      <BottomCTA />
    </Layout>
  );
}
