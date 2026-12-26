import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, MessageCircle, RefreshCw } from 'lucide-react';
import clsx from 'clsx';
import type { Briefing, BriefingKind } from '@homewick/shared';
import { api, isRefusal } from '../../lib/api';
import { Button, Card, IconButton, toastError, useHeadingTag } from '../../ui';
import { Ember, type EmberMood } from './Ember';
import { MarkdownLite } from './MarkdownLite';
import { assistantKeys, briefingKindNow, timeAgo, useNow } from './data';
import './briefing.css';
import { SimulatedTag } from '../demo';

const TITLES: Record<BriefingKind, string> = {
  morning: 'Your morning briefing',
  evening: 'Your evening briefing',
  weekly: 'The week ahead',
};

/** A wall display stays on for days; don't leave yesterday's "today" up there. */
const DISPLAY_MAX_AGE_MS = 18 * 60 * 60 * 1000;

/** How often to check: a number of milliseconds, or worked out before each wait. */
type Checks = number | (() => number);

function useBriefing(scope: 'me' | 'household', refetchInterval?: Checks) {
  return useQuery({
    queryKey: assistantKeys.briefing(scope),
    queryFn: () => api.get<Briefing | null>(`/api/assistant/briefing?scope=${scope}`),
    staleTime: 5 * 60_000,
    refetchInterval,
    retry: false,
  });
}

/** Ember's size on the wall, in step with the viewport-relative type around it. */
function useVmin(fraction: number): number {
  const [vmin, setVmin] = useState(() => Math.min(window.innerWidth, window.innerHeight));
  useEffect(() => {
    const on = () => setVmin(Math.min(window.innerWidth, window.innerHeight));
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return Math.max(48, Math.round(vmin * fraction));
}

function BriefingPanel() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const now = useNow();
  const briefing = useBriefing('me');
  const [pleased, setPleased] = useState(false);
  // Phones show the headline and open the rest on request; wider screens always show the whole briefing.
  const [open, setOpen] = useState(false);
  const textId = useId();
  // A top-level card on Today (h2 under the page's h1), one level down wherever it is nested.
  const Title = useHeadingTag();

  useEffect(() => {
    if (!pleased) return;
    const t = window.setTimeout(() => setPleased(false), 2400);
    return () => window.clearTimeout(t);
  }, [pleased]);

  const refresh = useMutation({
    mutationFn: () => api.post<Briefing>('/api/assistant/briefing/generate', { kind: briefingKindNow(), scope: 'me' }),
    onSuccess: (fresh) => {
      qc.setQueryData(assistantKeys.briefing('me'), fresh);
      setPleased(true);
    },
    onError: toastError,
  });

  const b = briefing.data;
  if (!b || isRefusal(briefing.error)) return null;

  const mood: EmberMood = refresh.isPending ? 'thinking' : pleased ? 'happy' : 'idle';
  return (
    <Card className={clsx('ember-briefing', b.headline && 'has-summary', open && 'is-open')}>
      <header className="ember-briefing__head">
        <Ember size={48} mood={mood} />
        <div className="ember-briefing__titles">
          <Title>
            {TITLES[b.kind] ?? 'From Ember'}
            <SimulatedTag title="Simulated: this demo has no real AI service." />
          </Title>
          <span>{refresh.isPending ? 'Having a fresh look…' : timeAgo(b.createdAt, now)}</span>
        </div>
        <IconButton label="Refresh briefing" onClick={() => refresh.mutate()} disabled={refresh.isPending}>
          <RefreshCw size={19} className={clsx(refresh.isPending && 'ember-briefing__spin')} />
        </IconButton>
      </header>
      {b.headline && <p className="ember-briefing__summary">{b.headline}</p>}
      <div id={textId} className="ember-briefing__body">
        <MarkdownLite text={b.text} className={clsx('ember-briefing__text', refresh.isPending && 'is-stale')} />
      </div>
      <footer className="ember-briefing__foot">
        {b.headline && (
          <Button
            size="sm"
            variant="ghost"
            className="ember-briefing__more"
            icon={<ChevronDown size={16} className="ember-briefing__chev" />}
            aria-expanded={open}
            aria-controls={textId}
            onClick={(e) => {
              const button = e.currentTarget;
              setOpen((o) => !o);
              // Opening pushes this button down: keep it (and its focus ring) on screen.
              requestAnimationFrame(() => button.scrollIntoView({ block: 'nearest' }));
            }}
          >
            {open ? 'Show less' : 'Read more'}
          </Button>
        )}
        <Button size="sm" icon={<MessageCircle size={16} />} onClick={() => navigate('/assistant')}>
          Ask Ember
        </Button>
      </footer>
    </Card>
  );
}

/** A paragraph that is only a bold word or two ("**Today**"): a heading, never left on its own at the bottom. */
const isHeading = (el: Element): boolean => el.tagName === 'P' && el.childNodes.length === 1 && el.firstElementChild?.tagName === 'STRONG';

/**
 * On the wall the briefing's slot is usually shorter than the briefing. Rather than let the slot fade
 * out over a line cut in half, end the text at the last whole item (or, when not even one item fits,
 * the last whole line) that fits above Ember's sign-off, and hide the rest. Measured again whenever
 * the slot or the text changes size.
 */
function useWholeLines(card: RefObject<HTMLElement>, text: RefObject<HTMLElement>, key: string) {
  useLayoutEffect(() => {
    const section = card.current;
    const root = text.current;
    const slot = section?.parentElement;
    if (!section || !root || !slot) return;
    const fit = () => {
      root.style.maxHeight = '';
      root.style.display = '';
      for (const el of Array.from(root.querySelectorAll<HTMLElement>('[data-clamped]'))) {
        el.removeAttribute('data-clamped');
        el.style.removeProperty('-webkit-line-clamp');
      }
      const slotBottom = slot.getBoundingClientRect().bottom;
      const box = root.getBoundingClientRect();
      // What has to stay below the text: the gap, Ember's sign-off and the card's padding.
      const below = section.getBoundingClientRect().bottom - box.bottom;
      const limit = slotBottom - below + 0.5;
      if (box.bottom <= limit) return;
      const scale = root.offsetHeight ? box.height / root.offsetHeight : 1;
      // Whole items first: paragraphs and bullet points, never ending on a heading.
      const blocks = Array.from(root.querySelectorAll('.ember-md > p, .ember-md > ul > li'));
      let cut = -1;
      for (let i = 0; i < blocks.length; i++) {
        const bottom = blocks[i]!.getBoundingClientRect().bottom;
        if (bottom > limit) break;
        const next = blocks[i + 1];
        if (isHeading(blocks[i]!) && next) continue;
        cut = bottom;
      }
      // Not even one item fits: as many whole lines of the first as do, ending in an ellipsis.
      const first = blocks[0] as HTMLElement | undefined;
      if (cut < 0 && first) {
        const bottoms = new Set<number>();
        const walker = document.createTreeWalker(first, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          range.selectNodeContents(node);
          for (const line of Array.from(range.getClientRects())) if (line.bottom <= limit) bottoms.add(Math.round(line.bottom));
        }
        if (bottoms.size > 0) {
          first.setAttribute('data-clamped', '');
          first.style.setProperty('-webkit-line-clamp', String(bottoms.size));
          cut = first.getBoundingClientRect().bottom;
        }
      }
      if (cut <= box.top) {
        root.style.display = 'none';
        return;
      }
      root.style.maxHeight = `${(cut - box.top) / scale}px`;
    };
    fit();
    const sizes = new ResizeObserver(() => fit());
    sizes.observe(slot);
    window.addEventListener('resize', fit);
    return () => {
      sizes.disconnect();
      window.removeEventListener('resize', fit);
    };
  }, [card, text, key]);
}

function BriefingDisplay({ refetchInterval = 5 * 60_000 }: { refetchInterval?: Checks }) {
  const now = useNow();
  const briefing = useBriefing('household', refetchInterval);
  const emberSize = useVmin(0.14);
  const card = useRef<HTMLElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const b = briefing.data;
  const stale = !b || now.getTime() - new Date(b.createdAt).getTime() > DISPLAY_MAX_AGE_MS;
  useWholeLines(card, text, stale || !b ? '' : `${b.id}:${b.text.length}`);

  if (!b || isRefusal(briefing.error) || stale) return null;

  return (
    <section className="ember-briefing-display" aria-label="Ember's briefing" ref={card}>
      <Ember size={emberSize} mood="idle" />
      <div className="ember-briefing-display__body">
        {b.headline && <p className="ember-briefing-display__headline">{b.headline}</p>}
        <div className="ember-briefing-display__fit" ref={text}>
          <MarkdownLite text={b.text} className="ember-briefing-display__text" />
        </div>
        <p className="ember-briefing-display__meta">Ember · {timeAgo(b.createdAt, now)}</p>
      </div>
    </section>
  );
}

/**
 * Ember's latest briefing. `card` (Today page) is the signed-in member's own, with
 * "Ask Ember" and a refresh; `display` (wall panel) is the household's, large and
 * button-free. Renders nothing when there is no briefing or it can't be fetched.
 */
export function BriefingCard({ variant = 'card', refetchInterval }: { variant?: 'card' | 'display'; refetchInterval?: Checks }) {
  return variant === 'display' ? <BriefingDisplay refetchInterval={refetchInterval} /> : <BriefingPanel />;
}
