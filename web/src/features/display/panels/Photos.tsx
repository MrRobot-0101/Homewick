import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { format, parseISO } from 'date-fns';
import { Image as ImageIcon } from 'lucide-react';
import clsx from 'clsx';
import type { Photo } from '@homewick/shared';
import { useDisplay } from '../kiosk';
import { dayAt, useZone } from '../time';

interface Slide {
  n: number;
  photo: Photo;
  /** Which Ken Burns drift this slide uses (cycled so neighbours never move the same way). */
  motion: number;
}

const FADE_MS = 1800;
const MOTIONS = 4;

function preload(url: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      // Decode off the main thread where supported so the crossfade doesn't hitch.
      if (typeof img.decode === 'function') img.decode().then(resolve, () => resolve());
      else resolve();
    };
    img.onerror = () => reject(new Error('image failed to load'));
    img.src = url;
  });
}

function SlideView({ slide, contain, driftSeconds }: { slide: Slide; contain: boolean; driftSeconds: number }) {
  const { photo } = slide;
  const zone = useZone();
  const taken = photo.takenAt ? new Date(photo.takenAt) : null;
  const date = taken && !Number.isNaN(taken.getTime()) ? format(parseISO(dayAt(taken.getTime(), zone)), 'd MMMM yyyy') : '';
  return (
    <figure className={clsx('wd-slide', contain && 'wd-slide--contain')}>
      {contain && <div className="wd-slide__fill" style={{ backgroundImage: `url("${photo.displayUrl}")` }} />}
      <img
        className={clsx('wd-slide__img', `wd-kb-${slide.motion}`)}
        style={{ animationDuration: `${driftSeconds}s` }}
        src={photo.displayUrl}
        alt={photo.caption || 'Family photo'}
        draggable={false}
      />
      {(photo.caption || date) && (
        <figcaption className="wd-slide__caption">
          {photo.caption && <span className="wd-slide__title">{photo.caption}</span>}
          {date && <span className="wd-slide__date">{date}</span>}
        </figcaption>
      )}
    </figure>
  );
}

/**
 * The family slideshow: a slow crossfade with a gentle Ken Burns drift. The
 * next picture is fetched and decoded before it is shown, pictures whose
 * shape doesn't suit the frame sit on a blurred copy of themselves instead of
 * being cropped to bits, and anything that fails to load is skipped.
 */
export function PhotosPanel({ photos, seconds }: { photos: Photo[]; seconds: number }) {
  const { night } = useDisplay();
  // At night everything slows down.
  const holdMs = Math.min(3600, Math.max(5, Number.isFinite(seconds) ? seconds : 20)) * 1000 * (night ? 2 : 1);

  const listRef = useRef(photos);
  listRef.current = photos;
  const holdRef = useRef(holdMs);
  holdRef.current = holdMs;
  const pos = useRef(-1);

  const [state, setState] = useState<{ cur: Slide | null; prev: Slide | null }>({ cur: null, prev: null });
  const frameRef = useRef<HTMLDivElement>(null);
  const [aspect, setAspect] = useState(1.5);

  // The slideshow driver. Lives for the lifetime of the panel; reads the latest list and timing through refs.
  useEffect(() => {
    let alive = true;
    let timer: number | undefined;

    const advance = (attempt: number) => {
      const list = listRef.current;
      if (list.length === 0 || attempt >= list.length) {
        // Nothing loadable right now (offline?) — keep what is on screen and look again in a while.
        timer = window.setTimeout(() => advance(0), 60_000);
        return;
      }
      pos.current = (pos.current + 1) % list.length;
      const photo = list[pos.current]!;
      preload(photo.displayUrl).then(
        () => {
          if (!alive) return;
          setState((s) => ({ prev: s.cur, cur: { n: (s.cur?.n ?? 0) + 1, photo, motion: ((s.cur?.motion ?? -1) + 1) % MOTIONS } }));
          // Warm the cache for the one after, so the swap is instant when its turn comes.
          const after = listRef.current[(pos.current + 1) % Math.max(1, listRef.current.length)];
          if (after && after.id !== photo.id) void preload(after.displayUrl).catch(() => undefined);
          timer = window.setTimeout(() => advance(0), holdRef.current);
        },
        () => {
          if (alive) advance(attempt + 1);
        },
      );
    };

    advance(0);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, []);

  // Once the new slide has faded in over the old one, drop the old one.
  const currentN = state.cur?.n;
  useEffect(() => {
    if (currentN === undefined) return;
    const t = window.setTimeout(() => setState((s) => (s.prev ? { ...s, prev: null } : s)), FADE_MS + 400);
    return () => window.clearTimeout(t);
  }, [currentN]);

  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const read = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) setAspect(el.clientWidth / el.clientHeight);
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /** Cropping to fill is fine until it throws away about a third of the picture; past that, show it whole on a blurred fill. */
  const needsContain = (p: Photo): boolean => {
    if (!(p.width > 0 && p.height > 0)) return false;
    const pa = p.width / p.height;
    return Math.min(pa / aspect, aspect / pa) < 0.66;
  };

  const driftSeconds = Math.round((holdMs + FADE_MS) / 1000) + 2;
  const slides = [state.prev, state.cur].filter((s): s is Slide => Boolean(s));

  return (
    <section className="wd-panel wd-panel--photos" aria-label="Family photos">
      <div className="wd-photos" ref={frameRef} style={{ '--fade': `${FADE_MS}ms` } as CSSProperties}>
        {slides.length === 0 && (
          <div className="wd-photos__empty">
            <ImageIcon aria-hidden />
          </div>
        )}
        {slides.map((s) => (
          <SlideView key={s.n} slide={s} contain={needsContain(s.photo)} driftSeconds={driftSeconds} />
        ))}
      </div>
    </section>
  );
}
