import { useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { CalendarSearch, Search, Settings2, SlidersHorizontal } from 'lucide-react';
import type { LocalEvent, LocalEventCategory, LocalEventQuery, LocalEventWhen } from '@hearth/shared';
import { useAuth } from '../../../lib/auth';
import { useSettings } from '../../../lib/hooks';
import { isPlusRequired, PlusNotice, useFeature } from '../../../lib/licence';
import { Button, EmptyState, Field, LoadingBlock, Select, Switch, TextInput } from '../../../ui';
import { FilterChips } from '../FilterChips';
import { isIsoDate, toIso } from '../format';
import { DiscoverPlusLock, QueryError } from '../states';
import { oneOf, useUrlState } from '../urlState';
import { AddLocalSheet } from './AddLocalSheet';
import { useDiscoverPrefs, useLocalEvents } from './data';
import { EventsMonth } from './EventsMonth';
import { LOCAL_CATEGORY_LABEL } from './format';
import { LocalEventCard } from './LocalEventCard';

export type LocalSection = 'whats-on' | 'days-out' | 'food-drink' | 'date-nights' | 'saved' | 'calendar';

type WhenKey = 'all' | 'this-weekend' | 'next-weekend' | 'this-month' | 'dates';
const WHEN_KEYS: readonly WhenKey[] = ['all', 'this-weekend', 'next-weekend', 'this-month', 'dates'];
const WHEN_OPTIONS: { value: WhenKey; label: string }[] = [
  { value: 'all', label: 'Coming up' },
  { value: 'this-weekend', label: 'This weekend' },
  { value: 'next-weekend', label: 'Next weekend' },
  { value: 'this-month', label: 'This month' },
  { value: 'dates', label: 'Pick dates' },
];

const DAYS_OUT: LocalEventCategory[] = ['family', 'outdoor', 'festivals-carnivals', 'markets-crafts', 'fireworks-illuminations', 'christmas-seasonal', 'car-shows', 'sports-exhibitions'];
const WHATS_ON: LocalEventCategory[] = [
  'music',
  'comedy-theatre',
  'family',
  'christmas-seasonal',
  'food-drink',
  'markets-crafts',
  'festivals-carnivals',
  'fireworks-illuminations',
  'outdoor',
  'car-shows',
  'sports-exhibitions',
  'community',
];

interface SectionSpec {
  /** Category chips offered (the first chip, "All", means every one of these). */
  chips: LocalEventCategory[] | null;
  /** Fixed server-side filter. */
  fixed: Partial<LocalEventQuery>;
  empty: string;
  noun: [string, string];
}

const SECTIONS: Record<LocalSection, SectionSpec> = {
  'whats-on': { chips: WHATS_ON, fixed: {}, empty: 'Nothing listed nearby for these dates.', noun: ['event', 'events'] },
  calendar: { chips: WHATS_ON, fixed: {}, empty: '', noun: ['event', 'events'] },
  'days-out': { chips: DAYS_OUT, fixed: {}, empty: 'No days out listed for these dates.', noun: ['day out', 'days out'] },
  'food-drink': { chips: null, fixed: { category: 'food-drink' }, empty: 'No food and drink events listed for these dates.', noun: ['food & drink event', 'food & drink events'] },
  'date-nights': { chips: null, fixed: { category: 'date-night' }, empty: 'No date-night ideas listed for these dates.', noun: ['date-night idea', 'date-night ideas'] },
  saved: { chips: null, fixed: { saved: true, includeCancelled: true }, empty: 'Nothing saved yet. Tap the heart on an event to keep it here.', noun: ['saved event', 'saved events'] },
};

const DISTANCES = ['', '5', '10', '25', '50'] as const;

/** One Discover section of local events: quick ranges, filters, then a list (or a month calendar). */
export function LocalEventsView({ section }: { section: LocalSection }) {
  const spec = SECTIONS[section];
  const { isAdmin, isAdult } = useAuth();
  const settings = useSettings();
  const prefs = useDiscoverPrefs();
  const [params, setParams] = useUrlState();
  const today = toIso(new Date());
  const [adding, setAdding] = useState<LocalEvent | null>(null);
  const [showMore, setShowMore] = useState(() => Boolean(params.get('near') || params.get('budget') || params.get('free')));

  const when = oneOf(params.get('when'), WHEN_KEYS, 'all');
  const cat = spec.chips ? oneOf(params.get('cat'), ['all', ...spec.chips] as const, 'all') : 'all';
  const near = oneOf(params.get('near'), DISTANCES, '');
  const free = params.get('free') === '1';
  const budget = Number(params.get('budget')) > 0 ? Number(params.get('budget')) : null;
  const people = Math.min(20, Math.max(1, Number(params.get('people')) || 2));
  const q = params.get('q') ?? '';
  const [draftQ, setDraftQ] = useState(q);
  const rawFrom = params.get('from');
  const rawTo = params.get('to');
  const month = /^\d{4}-\d{2}$/.test(params.get('month') ?? '') ? params.get('month')! : today.slice(0, 7);

  const query = useMemo<LocalEventQuery>(() => {
    const out: LocalEventQuery = { ...spec.fixed };
    if (section === 'calendar') {
      out.from = `${month}-01`;
      const [y, m] = month.split('-').map(Number);
      out.to = `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
    } else if (section !== 'saved') {
      if (when === 'dates') {
        if (isIsoDate(rawFrom)) out.from = rawFrom;
        if (isIsoDate(rawTo)) out.to = rawTo;
      } else if (when !== 'all') out.when = when as LocalEventWhen;
    }
    if (cat !== 'all') out.category = cat;
    if (free) out.free = true;
    if (near) out.maxDistanceKm = Number(near);
    if (budget !== null) {
      out.budget = budget;
      out.people = people;
    }
    if (q.trim()) out.q = q.trim();
    // Long lists are trimmed (the count says so); Days Out filters on the client, so it takes them all.
    if (section !== 'calendar' && !(section === 'days-out' && cat === 'all')) out.limit = 150;
    return out;
  }, [spec.fixed, section, month, when, rawFrom, rawTo, cat, free, near, budget, people, q]);

  const { access, loading: licenceLoading } = useFeature('discover.localIntegrations');
  const locked = !licenceLoading && access !== 'full';
  const list = useLocalEvents(query, !locked);
  const events = useMemo(() => {
    const all = list.data?.events ?? [];
    // "All" in Days Out means any of its categories.
    if (section === 'days-out' && cat === 'all') return all.filter((e) => e.categories.some((c) => DAYS_OUT.includes(c)));
    return all;
  }, [list.data, section, cat]);

  const homeKnown = prefs.data ? prefs.data.home.latitude !== null : true;
  const units = settings?.units ?? 'metric';
  const filtersOn = Boolean(near || free || budget !== null || q || cat !== 'all' || (when !== 'all' && section !== 'calendar'));

  const submitSearch = (ev: FormEvent) => {
    ev.preventDefault();
    setParams({ q: draftQ.trim() || null });
  };
  const clearAll = () => {
    setDraftQ('');
    setParams({ q: null, near: null, free: null, budget: null, people: null, cat: null, when: null, from: null, to: null });
  };

  return (
    <div className="dsc-tab lev">
      <div className="dsc-filters">
        <form className="lev-search" role="search" onSubmit={submitSearch}>
          <Search size={18} aria-hidden="true" className="lev-search__icon" />
          <TextInput
            type="search"
            aria-label="Search local events"
            placeholder="Search events, venues or towns"
            value={draftQ}
            onChange={(e) => {
              setDraftQ(e.target.value);
              if (!e.target.value) setParams({ q: null });
            }}
            maxLength={100}
          />
          <Button type="submit" variant="secondary">
            Search
          </Button>
          <Button variant="ghost" icon={<SlidersHorizontal size={18} />} aria-expanded={showMore} onClick={() => setShowMore((v) => !v)}>
            <span className="lev-hide-sm">Filters</span>
          </Button>
        </form>

        {section !== 'calendar' && section !== 'saved' && (
          <FilterChips label="When" options={WHEN_OPTIONS} value={when} onChange={(v) => setParams(v === 'dates' ? { when: v, from: rawFrom ?? today, to: rawTo ?? today } : { when: v === 'all' ? null : v, from: null, to: null })} />
        )}
        {when === 'dates' && section !== 'calendar' && section !== 'saved' && (
          <div className="dsc-dates">
            <Field label="From">
              <TextInput type="date" value={isIsoDate(rawFrom) ? rawFrom : today} min={today} onChange={(e) => isIsoDate(e.target.value) && setParams({ from: e.target.value, to: rawTo && rawTo >= e.target.value ? rawTo : e.target.value })} />
            </Field>
            <Field label="To">
              <TextInput type="date" value={isIsoDate(rawTo) ? rawTo : today} min={isIsoDate(rawFrom) ? rawFrom : today} onChange={(e) => isIsoDate(e.target.value) && setParams({ to: e.target.value })} />
            </Field>
          </div>
        )}
        {spec.chips && (
          <FilterChips
            label="Category"
            options={[{ value: 'all' as const, label: 'All' }, ...spec.chips.map((c) => ({ value: c, label: LOCAL_CATEGORY_LABEL[c] }))]}
            value={cat}
            onChange={(v) => setParams({ cat: v === 'all' ? null : v })}
          />
        )}

        {showMore && (
          <div className="lev-more">
            <Field label="Distance from home" hint={!homeKnown ? 'Set your home in Discover settings to filter by distance.' : undefined}>
              <Select value={near} disabled={!homeKnown} onChange={(e) => setParams({ near: e.target.value || null })}>
                <option value="">Anywhere in our area</option>
                {DISTANCES.filter(Boolean).map((d) => (
                  <option key={d} value={d}>
                    {units === 'imperial' ? `Within ${Math.round(Number(d) / 1.609)} miles` : `Within ${d} km`}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="lev-budget">
              <Field label="Total budget (£)" hint="For everyone going. Events with no listed price are left out.">
                <TextInput type="number" inputMode="decimal" min={0} step={5} placeholder="Any" value={budget ?? ''} onChange={(e) => setParams({ budget: Number(e.target.value) > 0 ? String(Number(e.target.value)) : null })} />
              </Field>
              <Field label="People">
                <TextInput type="number" inputMode="numeric" min={1} max={20} value={people} disabled={budget === null} onChange={(e) => setParams({ people: Number(e.target.value) > 0 ? String(Math.min(20, Math.round(Number(e.target.value)))) : null })} />
              </Field>
            </div>
            <Switch checked={free} onChange={(v) => setParams({ free: v ? '1' : null })} label="Free events only" />
          </div>
        )}
      </div>

      {locked ? (
        <DiscoverPlusLock />
      ) : section === 'calendar' ? (
        <EventsMonth month={month} onMonth={(m) => setParams({ month: m === today.slice(0, 7) ? null : m })} events={events} loading={list.isPending} today={today} units={units} onAdd={setAdding} />
      ) : list.isPending ? (
        <LoadingBlock label="Looking for what's on…" />
      ) : isPlusRequired(list.error) ? (
        <PlusNotice feature="discover.localIntegrations" />
      ) : list.isError ? (
        <QueryError title="Couldn't load local events" error={list.error} onRetry={() => list.refetch()} retrying={list.isFetching} />
      ) : events.length === 0 ? (
        <EmptyState
          icon={<CalendarSearch size={40} strokeWidth={1.5} />}
          title={section === 'saved' ? 'No saved events' : 'Nothing found'}
          body={
            <>
              {spec.empty}
              {filtersOn ? ' Try fewer filters.' : ''}
              {!filtersOn && section !== 'saved' && isAdmin ? ' Check Event sources to see what Homewick collects.' : ''}
            </>
          }
          action={
            filtersOn ? (
              <Button onClick={clearAll}>Clear filters</Button>
            ) : isAdmin && section !== 'saved' ? (
              <Link className="h-btn h-btn--secondary h-btn--md" to="/discover/sources">
                <Settings2 size={18} aria-hidden="true" />
                <span>Event sources</span>
              </Link>
            ) : undefined
          }
        />
      ) : (
        <>
          <p className="dsc-count muted" aria-live="polite">
            {events.length} {events.length === 1 ? spec.noun[0] : spec.noun[1]}
            {list.data && list.data.total > list.data.events.length ? ` (first ${list.data.events.length} of ${list.data.total})` : ''}
            {filtersOn && (
              <>
                {' · '}
                <button type="button" className="dsc-textlink" onClick={clearAll}>
                  Clear filters
                </button>
              </>
            )}
          </p>
          <ul className="dsc-grid dsc-grid--events">
            {events.map((e) => (
              <li key={e.id}>
                <LocalEventCard event={e} today={today} units={units} onAdd={setAdding} />
              </li>
            ))}
          </ul>
        </>
      )}
      {isAdult && section !== 'saved' && <p className="lev-foot muted">Always check the official page before you go.</p>}
      <AddLocalSheet event={adding} onClose={() => setAdding(null)} />
    </div>
  );
}
