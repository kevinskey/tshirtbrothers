// Loads the shop-managed homepage hero (Admin > Marketing > Homepage Hero).
import { useEffect, useState } from 'react';
import type { HeroSettings, HeroSlide } from './HeroMedia';

export interface HomeHero {
  enabled: boolean;
  settings: HeroSettings;
  slides: HeroSlide[];
}

// The last answer is kept so a returning visitor gets the hero on first
// paint instead of watching the headline jump down when the request lands.
const CACHE_KEY = 'tsb_home_hero_v1';

function isHomeHero(d: unknown): d is HomeHero {
  const h = d as HomeHero | null;
  return !!h && typeof h === 'object' && Array.isArray(h.slides)
    && !!h.settings && typeof h.settings === 'object';
}

function readCache(): HomeHero | null {
  try {
    const d: unknown = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    return isHomeHero(d) ? d : null;
  } catch { return null; }
}

/** The hero to show, or null when it is switched off or has no slides. */
export function useHomeHero(): HomeHero | null {
  const [hero, setHero] = useState<HomeHero | null>(readCache);

  useEffect(() => {
    let live = true;
    fetch('/api/hero-slides')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: unknown) => {
        if (!live || !isHomeHero(d)) return;
        setHero(d);
        try { localStorage.setItem(CACHE_KEY, JSON.stringify(d)); } catch { /* private mode */ }
      })
      .catch(() => { /* offline: keep whatever was cached */ });
    return () => { live = false; };
  }, []);

  return hero && hero.enabled && hero.slides.length > 0 ? hero : null;
}

/** True below Tailwind's `sm` breakpoint. Decides which ONE hero is mounted,
 *  so a video is never downloaded twice for a layout that is hidden. */
export function useIsPhone(): boolean {
  const query = '(max-width: 639px)';
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setPhone(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return phone;
}
