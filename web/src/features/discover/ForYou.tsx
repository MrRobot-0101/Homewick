import { Personalisation, useIdeaTap } from './personalisation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { CalendarDays, CalendarPlus, Lightbulb, Sparkles, ThumbsDown, Users } from 'lucide-react';
import type { IsoDate, Suggestion, SuggestionAudience, SuggestionKind } from '@homewick/shared';
import { api, isRefusal } from '../../lib/api';
import { Button, Card, Chip, EmptyState, LoadingBlock, toastError } from '../../ui';
import { showActionToast } from './actionToast';
import { CoverImage, type CoverTint } from './CoverImage';
import { useSuggestions } from './data';
import { suggestionDraft, type CalendarDraft } from './drafts';
import { SuggestionLinks } from './SuggestionLinks';
import { FilterChips } from './FilterChips';
import { AUDIENCE_LABEL, KIND_COLOR, KIND_EMOJI, KIND_LABEL, isIsoDate, shortDay, toIso } from './format';
import { QueryError } from './states';
import { oneOf, useUrlState } from './urlState';
import { WeatherOutlook } from './WeatherOutlook';
import { pathId } from '../../lib/apiPath';

type AudienceFilter = 'all' | Exclude<SuggestionAudience, 'anyone'>;
const AUDIENCE_FILTERS: readonly AudienceFilter[] = ['all', 'family', 'couple', 'kids'];
const AUDIENCE_OPTIONS: { value: AudienceFilter; label: string }[] = [
  { value: 'all', label: 'Everyone' },
  { value: 'family', label: 'Family' },
  { value: 'couple', label: 'Couple' },
  { value: 'kids', label: 'Kids' },
];

const KIND_TINT: Record<SuggestionKind, CoverTint> = {
  'day-out': 'success',
  evening: 'accent',
  'night-away': 'info',
  'at-home': 'warning',
  event: 'accent',
  deal: 'warning',
};

/** How long "Not for us" can be undone before it is sent to the server. */
const UNDO_MS = 5000;
const MAX_LINKS = 3;

const dismissPath = (id: string) => `/api/discover/suggestions/${pathId(id)}/dismiss`;

export function ForYou({ onAdd, onPickDay }: { onAdd: (draft: CalendarDraft) => void; onPickDay: (date: IsoDate) => void }) {
  const tap = useIdeaTap();
  const qc = useQueryClient();
  const [params, setParams] = useUrlState();
  const filter = oneOf(params.get('audience'), AUDIENCE_FILTERS, 'all');
  const focus = oneOf(params.get('focus'), ['all', 'home', 'shops'] as const, 'all');
  const suggestions = useSuggestions(filter === 'all' ? null : filter, focus);

  /* "Not for us": hide straight away, send after the undo window closes. */
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const pending = useRef(new Map<string, number>());
  const alive = useRef(true);

  const unhide = useCallback((id: string) => {
    setHidden((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const commit = useCallback(
    (id: string) => {
      pending.current.delete(id);
      api
        .post(dismissPath(id))
        .then(() => qc.invalidateQueries({ queryKey: ['discover', 'suggestions'] }))
        .catch((err: unknown) => {
          if (alive.current) unhide(id);
          toastError(err);
        });
    },
    [qc, unhide],
  );

  useEffect(() => {
    alive.current = true;
    const queue = pending.current;
    // Closing the tab mid-undo: still send what was dismissed.
    const onPageHide = () => {
      for (const [id, timer] of [...queue]) {
        window.clearTimeout(timer);
        queue.delete(id);
        void fetch(dismissPath(id), { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => undefined);
      }
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      alive.current = false;
      window.removeEventListener('pagehide', onPageHide);
      // Leaving the tab or page mid-undo counts as a decision.
      for (const [id, timer] of [...queue]) {
        window.clearTimeout(timer);
        commit(id);
      }
    };
  }, [commit]);

  const dismiss = (s: Suggestion) => {
    setHidden((prev) => new Set(prev).add(s.id));
    const timer = window.setTimeout(() => commit(s.id), UNDO_MS);
    pending.current.set(s.id, timer);
    showActionToast({
      message: "Okay, we won't suggest that again",
      actionLabel: 'Undo',
      duration: UNDO_MS,
      onAction: () => {
        if (pending.current.get(s.id) !== timer) return;
        window.clearTimeout(timer);
        pending.current.delete(s.id);
        unhide(s.id);
      },
    });
  };

  const today = toIso(new Date());
  const visible = (suggestions.data ?? []).filter((s) => !hidden.has(s.id));
  const total = suggestions.data?.length ?? 0;

  return (
    <div className="dsc-tab">
      <WeatherOutlook onPickDay={onPickDay} />

      <div className="dsc-filterbar">
        <h2 className="dsc-heading">Ideas for you</h2>
        <FilterChips label="Who is it for" options={AUDIENCE_OPTIONS} value={filter} onChange={(v) => setParams({ audience: v === 'all' ? null : v })} />
      </div>

      <FilterChips
        label="What to do"
        options={[{ value: 'all', label: 'All ideas' }, { value: 'home', label: 'At home' }, { value: 'shops', label: 'Local shops' }]}
        value={focus}
        onChange={(v) => setParams({ focus: v === 'all' ? null : v })}
      />

      <Personalisation />

      {suggestions.isPending ? (
        <LoadingBlock label="Gathering ideas…" />
      ) : !suggestions.data || isRefusal(suggestions.error) ? (
        <QueryError title="Couldn't fetch ideas" error={suggestions.error} onRetry={() => suggestions.refetch()} retrying={suggestions.isFetching} />
      ) : visible.length === 0 ? (
        <EmptyState
          icon={<Lightbulb size={40} strokeWidth={1.5} />}
          title={total > 0 ? "That's everything for now" : filter === 'all' ? 'No ideas just yet' : `Nothing for ${AUDIENCE_LABEL[filter].toLowerCase()} right now`}
          body={total === 0 && filter === 'all' ? 'Check back later.' : undefined}
          action={filter !== 'all' && total === 0 ? <Button onClick={() => setParams({ audience: null })}>Show everyone</Button> : undefined}
        />
      ) : (
        <ul className="dsc-grid dsc-grid--ideas">
          {visible.map((s, i) => (
            <li key={s.id} className={clsx(i === 0 && visible.length > 2 && 'dsc-grid__lead')}>
              <SuggestionCard suggestion={s} lead={i === 0 && visible.length > 2} today={today} onAdd={() => { tap(s.id); onAdd(suggestionDraft(qc, s)); }} onDismiss={() => dismiss(s)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SuggestionCard({ suggestion: s, lead, today, onAdd, onDismiss }: { suggestion: Suggestion; lead: boolean; today: IsoDate; onAdd: () => void; onDismiss: () => void }) {
  return (
    <Card padded={false} className={clsx('dsc-card dsc-idea', lead && 'dsc-idea--lead')}>
      <CoverImage src={s.imageUrl} emoji={s.icon || KIND_EMOJI[s.kind]} tint={KIND_TINT[s.kind]} className="dsc-idea__cover">
        {isIsoDate(s.date) && (
          <span className="dsc-pill dsc-pill--date">
            <CalendarDays size={14} aria-hidden="true" />
            {shortDay(s.date, today)}
          </span>
        )}
      </CoverImage>

      <div className="dsc-card__body">
        <div className="dsc-idea__tags">
          {lead && <span className="dsc-kicker">Top pick</span>}
          <Chip color={KIND_COLOR[s.kind]}>{KIND_LABEL[s.kind]}</Chip>
          <Chip icon={<Users size={14} aria-hidden="true" />}>{AUDIENCE_LABEL[s.audience]}</Chip>
        </div>

        <h3 className="dsc-card__title">{s.title}</h3>

        {s.reason && (
          <p className="dsc-reason">
            <Sparkles size={16} aria-hidden="true" />
            <span>{s.reason}</span>
          </p>
        )}

        {s.description && <p className="dsc-card__text">{s.description}</p>}

        <SuggestionLinks suggestion={s} limit={MAX_LINKS} />

        <div className="dsc-card__actions">
          <Button variant="primary" icon={<CalendarPlus size={18} />} onClick={onAdd}>
            Add to calendar
          </Button>
          <Button variant="ghost" icon={<ThumbsDown size={16} />} onClick={onDismiss}>
            Not for us
          </Button>
        </div>

        {s.generatedBy === 'ai' && (
          <p className="dsc-ai" title="This idea was written by Ember, Homewick's AI helper">
            <Sparkles size={12} aria-hidden="true" />
            Written by Ember
          </p>
        )}
      </div>
    </Card>
  );
}
