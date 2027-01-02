// The homepage hero's picture: whatever the shop has put in Admin >
// Marketing > Homepage Hero. One active slide is a single image or a looping
// video; two or more become a slideshow. Used by the homepage and by the
// admin page's preview, so what is previewed is what ships.
import { useEffect, useRef, useState, type ReactNode, type TouchEvent } from 'react';
import { Link } from 'react-router-dom';

export interface HeroSlide {
  id: number;
  /** The file's address. For a video slide this is the video. */
  image_url: string;
  media_type: 'image' | 'video';
  /** Still shown while a video loads. */
  poster_url: string | null;
  label: string | null;
  link_url: string | null;
}

export interface HeroSettings {
  enabled: boolean;
  show_on: 'phones' | 'all';
  interval_sec: number;
  shape: 'wide' | 'standard' | 'square';
}

export const HERO_SHAPES: Record<HeroSettings['shape'], { label: string; cls: string }> = {
  wide: { label: 'Wide (16:9)', cls: 'aspect-[16/9]' },
  standard: { label: 'Standard (4:3)', cls: 'aspect-[4/3]' },
  square: { label: 'Square (1:1)', cls: 'aspect-square' },
};

// A video slide in a slideshow plays through once and then moves on. This
// is the longest it is waited for, in case "ended" never arrives (a stalled
// connection, a browser that refused to autoplay).
const VIDEO_MAX_MS = 60_000;

function prefersReducedMotion() {
  return typeof window !== 'undefined'
    && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

function SlideLink({ to, label, children }: { to: string | null; label: string | null; children: ReactNode }) {
  if (!to) return <>{children}</>;
  const aria = label || 'Open';
  return to.startsWith('/')
    ? <Link to={to} aria-label={aria} className="block w-full h-full">{children}</Link>
    : <a href={to} aria-label={aria} className="block w-full h-full">{children}</a>;
}

export default function HeroMedia({ slides, settings, rounded = false, className = '' }: {
  slides: HeroSlide[];
  settings: Pick<HeroSettings, 'interval_sec' | 'shape'>;
  rounded?: boolean;
  className?: string;
}) {
  const [idx, setIdx] = useState(0);
  const videos = useRef<Record<number, HTMLVideoElement | null>>({});
  const touchX = useRef<number | null>(null);
  const reduced = useRef(prefersReducedMotion()).current;
  const count = slides.length;
  const many = count > 1;
  const current = slides[Math.min(idx, count - 1)];
  // Effects key off ids, not the array, so a parent re-render that builds a
  // fresh (equal) list does not rewind the video or restart the timer.
  const idKey = slides.map((s) => s.id).join(',');

  // Slides can be removed while this is mounted (admin preview).
  useEffect(() => { if (idx >= count) setIdx(0); }, [idx, count]);

  // Only the slide on screen plays; the rest are paused and rewound so a
  // phone is never decoding two videos at once.
  useEffect(() => {
    for (const s of slides) {
      const v = videos.current[s.id];
      if (!v) continue;
      if (s.id === current?.id && !reduced) {
        if (many) v.currentTime = 0;
        v.play().catch(() => { /* autoplay refused: the poster stays up */ });
      } else {
        v.pause();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id, idKey, many, reduced]);

  // Auto-advance. An image waits the chosen number of seconds; a video
  // moves on when it ends (see onEnded below), with a ceiling here.
  useEffect(() => {
    if (!many || reduced || !current) return;
    const ms = current.media_type === 'video' ? VIDEO_MAX_MS : Math.max(2, settings.interval_sec) * 1000;
    const t = setTimeout(() => setIdx((i) => (i + 1) % count), ms);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [many, reduced, current?.id, current?.media_type, count, settings.interval_sec]);

  if (!current) return null;

  const go = (d: number) => setIdx((i) => (i + d + count) % count);
  const onTouchStart = (e: TouchEvent) => { touchX.current = e.touches[0]?.clientX ?? null; };
  const onTouchEnd = (e: TouchEvent) => {
    const start = touchX.current;
    touchX.current = null;
    if (start == null || !many) return;
    const dx = (e.changedTouches[0]?.clientX ?? start) - start;
    if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1);
  };

  return (
    <div
      className={`relative overflow-hidden bg-gray-200 ${HERO_SHAPES[settings.shape]?.cls ?? HERO_SHAPES.wide.cls} ${rounded ? 'rounded-2xl shadow-lg' : ''} ${className}`}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
    >
      {slides.map((s, i) => {
        const on = s.id === current.id;
        return (
          <div key={s.id}
            className="absolute inset-0 transition-opacity duration-700"
            style={{ opacity: on ? 1 : 0, pointerEvents: on ? 'auto' : 'none' }}
            aria-hidden={!on}
          >
            <SlideLink to={s.link_url} label={s.label}>
              {s.media_type === 'video' ? (
                <video
                  ref={(el) => { videos.current[s.id] = el; }}
                  src={s.image_url}
                  poster={s.poster_url ?? undefined}
                  muted
                  playsInline
                  loop={!many}
                  autoPlay={on && !reduced}
                  controls={reduced}
                  preload={on ? 'auto' : 'metadata'}
                  onEnded={() => { if (many && on) go(1); }}
                  className="w-full h-full object-cover"
                />
              ) : (
                <img
                  src={s.image_url}
                  alt={s.label ?? ''}
                  loading={i === 0 ? 'eager' : 'lazy'}
                  decoding="async"
                  className="w-full h-full object-cover"
                />
              )}
            </SlideLink>
          </div>
        );
      })}

      {many && (
        <div className="absolute bottom-2.5 inset-x-0 flex justify-center gap-2">
          {slides.map((s, i) => (
            <button key={s.id} type="button"
              aria-label={`Show slide ${i + 1} of ${count}`}
              aria-current={s.id === current.id}
              onClick={() => setIdx(i)}
              className={`h-2.5 rounded-full shadow ring-1 ring-black/10 transition-all ${s.id === current.id ? 'w-6 bg-orange-500' : 'w-2.5 bg-white/80'}`}
            />
          ))}
        </div>
      )}
    </div>
  );
}
