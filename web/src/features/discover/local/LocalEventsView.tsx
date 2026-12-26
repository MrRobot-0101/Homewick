import { useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { CalendarSearch, Search, Settings2, SlidersHorizontal } from 'lucide-react';
import type { LocalEvent, LocalEventCategory, LocalEventQuery, LocalEventWhen } from '@homewick/shared';
import { useAuth } from '../../../lib/auth';
import { useSettings } from '../../../lib/hooks';
import { isPlusRequired, PlusNotice, useFeature } from '../../../lib/licence';
import { Button, EmptyState, Field, LoadingBlock, Select, Switch, TextInput } from '../../../ui';
import { FilterChips } from '../FilterChips';
import { isIsoDate, toIso } from '../format';
import { DiscoverPlusLock, QueryError } from '../states';
import { oneOf, useUrlState } from '../urlState';
import { OtherCinemas } from '../places/OtherCinemas';
import { AddLocalSheet } from './AddLocalSheet';
import { useDiscoverPrefs, useLocalEvents } from './data';
import { EventsMonth } from './EventsMonth';
import { CatalogueNote, useCatalogueStatus } from './CatalogueNote';
import { EVENT_GROUP_LABEL, groupEvents, LOCAL_CATEGORY_LABEL } from './format';
import { LocalEventCard } from './LocalEventCard';
import { useKeepScroll } from './scroll';
import { isRefusal } from '../../../lib/api';

export type LocalSection = 'whats-on' | 'days-out' | 'food-drink' | 'date-nights' | 'saved' | 'calendar';

type WhenKey = 'all' | 'today' | 'this-weekend' | 'next-weekend' | 'this-month' | 'dates';
const WHEN_KEYS: readonly WhenKey[] = ['all', 'today', 'this-weekend', 'next-weekend', 'this-month', 'dates'];
/** In easy reach, above the list. */
const QUICK_WHEN: { value: WhenKey; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: 'this-weekend', label: 'This weekend' },
  { value: 'dates', label: 'Pick dates' },
];
/** Every range, under All filters. */
const WHEN_OPTIONS: { value: WhenKey; label: string }[] = [
  { value: 'all', label: 'Coming up' },
  { value: 'today', label: 'Today' },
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
  'cinema',
  'workshops',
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
  saved: { chips: null, fixed: { saved: true, includeCancelled: true }, empty: 'Nothing saved yet.', noun: ['saved event', 'saved events'] },
};

const DISTANCES = ['', '5', '10', '25', '50'] as const;

/** Sections whose list can be shown under category headings. */
const GROUPABLE = new Set<LocalSection>(['whats-on', 'days-out']);
type Layout = 'grouped' | 'date';

/** One Discover section of local events: quick ranges, filters, then a list (or a month calendar). */
export function LocalEventsView({ section }: { section: LocalSection }) {
  const spec = SECTIONS[section];
  const { isAdmin, isAdult, role } = useAuth();
  const settings = useSettings();
  const prefs = useDiscoverPrefs();
  const [params, setParams] = useUrlState();
  const today = toIso(new Date());
  const [adding, setAdding] = useState<LocalEvent | null>(null);
  const [showMore, setShowMore] = useState(() => Boolean(params.get('near') || params.get('budget') || params.get('free') || params.get('cat') || ['next-weekend', 'this-month'].includes(params.get('when') ?? '')));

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

  const catalogue = useCatalogueStatus(role !== null && role !== 'display');
  // Grouped by category when the list has every category in it. The default on Homewick Cloud (where the regional
  // catalogue fills the list); by date elsewhere, as before. Either way the family can switch.
  const groupable = GROUPABLE.has(section) && cat === 'all';
  const layout: Layout = oneOf(params.get('layout'), ['grouped', 'date'] as const, catalogue.data?.active ? 'grouped' : 'date');
  // By date, a card leads with its earliest showing and cards sort by that time; by category, with the nearest.
  // Classes and sessions have a list of their own on What's On: they would bury the events.
  const sessions = section === 'whats-on' && params.get('sessions') === '1';
  const lead = groupable && layout === 'grouped' && !sessions ? 'nearest' : 'earliest';

  const query = useMemo<LocalEventQuery>(() => {
    const out: LocalEventQuery = { ...spec.fixed };
    if (section === 'calendar') {
      out.from = `${month}-01`;
      const [y, m] = month.split('-').map(Number);
      out.to = `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
    } else if (section !== 'saved') {
      if (when === 'today') {
        out.from = today;
        out.to = today;
      } else if (when === 'dates') {
        if (isIsoDate(rawFrom)) out.from = rawFrom;
        if (isIsoDate(rawTo)) out.to = rawTo;
      } else if (when !== 'all') out.when = when as LocalEventWhen;
    }
    if (cat !== 'all') out.category = cat;
    if (sessions) out.sessions = 'only';
    if (free) out.free = true;
    if (near) out.maxDistanceKm = Number(near);
    if (budget !== null) {
      out.budget = budget;
      out.people = people;
    }
    if (q.trim()) out.q = q.trim();
    // One card per film, class or show; its other venues and days are listed on the card.
    if (section !== 'calendar' && section !== 'saved') {
      out.group = true;
      out.lead = lead;
    }
    // Long lists are trimmed (the count says so); Days Out filters on the client, so it takes them all.
    if (section !== 'calendar' && !(section === 'days-out' && cat === 'all')) out.limit = 150;
    return out;
  }, [spec.fixed, section, month, today, when, rawFrom, rawTo, cat, free, near, budget, people, q, lead, sessions]);

  const { access, loading: licenceLoading } = useFeature('discover.localIntegrations');
  const locked = !licenceLoading && access !== 'full';
  const list = useLocalEvents(query, !locked);
  const events = useMemo(() => {
    const all = list.data?.events ?? [];
    // "All" in Days Out means any of its categories.
    if (section === 'days-out' && cat === 'all') return all.filter((e) => e.categories.some((c) => DAYS_OUT.includes(c)));
    return all;
  }, [list.data, section, cat]);

  const groups = useMemo(() => (groupable && layout === 'grouped' && !sessions ? groupEvents(events) : null), [groupable, layout, sessions, events]);

  const homeKnown = prefs.data ? prefs.data.home.latitude !== null : true;
  const units = settings?.units ?? 'metric';
  const ranged = section !== 'calendar' && section !== 'saved';
  // Filters under "All filters" (the search words are not counted: they have their own box).
  const activeCount = [near, free, budget !== null, cat !== 'all', when !== 'all' && ranged].filter(Boolean).length;
  const filtersOn = activeCount > 0 || Boolean(q);

  useKeepScroll(!locked && !list.isPending && events.length > 0);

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
          <Button variant="ghost" icon={<SlidersHorizontal size={18} />} aria-expanded={showMore} aria-controls="lev-more" onClick={() => setShowMore((v) => !v)}>
            <span className="lev-filters-label">
              All filters
            </span>
            {activeCount > 0 && (
              <span className="lev-count" aria-label={`${activeCount} active`}>
                {activeCount}
              </span>
            )}
          </Button>
        </form>

        {ranged && (
          <FilterChips
            label="When"
            options={QUICK_WHEN}
            value={when}
            onChange={(v) => {
              // Pressing the chosen one again goes back to "Coming up".
              if (v === when) setParams({ when: null, from: null, to: null });
              else setParams(v === 'dates' ? { when: v, from: rawFrom ?? today, to: rawTo ?? today } : { when: v, from: null, to: null });
            }}
          />
        )}
        {when === 'dates' && ranged && (
          <div className="dsc-dates">
            <Field label="From">
              <TextInput type="date" value={isIsoDate(rawFrom) ? rawFrom : today} min={today} onChange={(e) => isIsoDate(e.target.value) && setParams({ from: e.target.value, to: rawTo && rawTo >= e.target.value ? rawTo : e.target.value })} />
            </Field>
            <Field label="To">
              <TextInput type="date" value={isIsoDate(rawTo) ? rawTo : today} min={isIsoDate(rawFrom) ? rawFrom : today} onChange={(e) => isIsoDate(e.target.value) && setParams({ to: e.target.value })} />
            </Field>
          </div>
        )}

        {showMore && (
          <div className="lev-more" id="lev-more">
            {ranged && <FilterChips label="Dates" options={WHEN_OPTIONS} value={when} onChange={(v) => setParams(v === 'dates' ? { when: v, from: rawFrom ?? today, to: rawTo ?? today } : { when: v === 'all' ? null : v, from: null, to: null })} />}
            {spec.chips && (
              <FilterChips
                label="Category"
                options={[{ value: 'all' as const, label: 'All categories' }, ...spec.chips.map((c) => ({ value: c, label: LOCAL_CATEGORY_LABEL[c] }))]}
                value={cat}
                onChange={(v) => setParams({ cat: v === 'all' ? null : v })}
              />
            )}
            <Field label="Distance from home" hint={!homeKnown ? 'Set your home in Discover settings.' : undefined}>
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
              <Field label="Total budget (£)" hint="For everyone going. Unpriced events are hidden.">
                <TextInput type="number" inputMode="decimal" min={0} step={5} placeholder="Any" value={budget ?? ''} onChange={(e) => setParams({ budget: Number(e.target.value) > 0 ? String(Number(e.target.value)) : null })} />
              </Field>
              <Field label="People">
                <TextInput type="number" inputMode="numeric" min={1} max={20} value={people} disabled={budget === null} onChange={(e) => setParams({ people: Number(e.target.value) > 0 ? String(Math.min(20, Math.round(Number(e.target.value)))) : null })} />
              </Field>
            </div>
            <Switch checked={free} onChange={(v) => setParams({ free: v ? '1' : null })} label="Free events only" />
            {filtersOn && (
              <Button variant="ghost" onClick={clearAll}>
                Clear all{activeCount > 0 ? ` (${activeCount})` : ''}
              </Button>
            )}
          </div>
        )}
      </div>

      {!locked && section !== 'saved' && <CatalogueNote sessions={!!list.data?.sessions} />}

      {/* Offered only when there are some to show. */}
      {!locked && section === 'whats-on' && (sessions || !!list.data?.sessions) && (
        <FilterChips
          label="What to list"
          options={[
            { value: 'events' as const, label: 'Events' },
            { value: 'sessions' as const, label: 'Classes and sessions' },
          ]}
          value={sessions ? 'sessions' : 'events'}
          onChange={(v) => setParams({ sessions: v === 'sessions' ? '1' : null })}
        />
      )}

      {locked ? (
        <DiscoverPlusLock />
      ) : section === 'calendar' ? (
        <EventsMonth month={month} onMonth={(m) => setParams({ month: m === today.slice(0, 7) ? null : m })} events={events} loading={list.isPending} today={today} units={units} onAdd={setAdding} />
      ) : list.isPending ? (
        <LoadingBlock label="Looking for what's on…" />
      ) : isPlusRequired(list.error) ? (
        <PlusNotice feature="discover.localIntegrations" />
      ) : !list.data || isRefusal(list.error) ? (
        <QueryError title="Couldn't load local events" error={list.error} onRetry={() => list.refetch()} retrying={list.isFetching} />
      ) : events.length === 0 ? (
        <EmptyState
          icon={<CalendarSearch size={40} strokeWidth={1.5} />}
          title={section === 'saved' ? 'No saved events' : 'Nothing found'}
          body={
            <>
              {sessions ? 'No classes or sessions listed for these dates.' : spec.empty}
              {filtersOn ? ' Try fewer filters.' : ''}
            </>
          }
          action={
            filtersOn ? (
              <div className="lev-empty-actions">
                {when !== 'all' && ranged && <Button onClick={() => setParams({ when: null, from: null, to: null })}>Widen dates</Button>}
                <Button variant={when !== 'all' && ranged ? 'secondary' : 'primary'} onClick={clearAll}>
                  Clear filters
                </Button>
              </div>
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
            {events.length} {sessions ? (events.length === 1 ? 'class or session' : 'classes and sessions') : events.length === 1 ? spec.noun[0] : spec.noun[1]}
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
          {groupable && !sessions && (
            <FilterChips
              label="Show events"
              options={[
                { value: 'grouped' as const, label: 'By category' },
                { value: 'date' as const, label: 'By date' },
              ]}
              value={layout}
              onChange={(v) => setParams({ layout: v === (catalogue.data?.active ? 'grouped' : 'date') ? null : v })}
            />
          )}
          {groups ? (
            groups.map((g) => (
              <section key={g.group} className="lev-group" aria-labelledby={`lev-group-${g.group}`}>
                <h3 id={`lev-group-${g.group}`} className="lev-group__title">
                  {EVENT_GROUP_LABEL[g.group]} <span className="muted">({g.events.length})</span>
                </h3>
                <ul className="dsc-grid dsc-grid--events">
                  {g.events.map((e) => (
                    <li key={e.id}>
                      <LocalEventCard event={e} today={today} units={units} onAdd={setAdding} />
                    </li>
                  ))}
                </ul>
              </section>
            ))
          ) : (
            <ul className="dsc-grid dsc-grid--events">
              {events.map((e) => (
                <li key={e.id}>
                  <LocalEventCard event={e} today={today} units={units} onAdd={setAdding} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {section === 'whats-on' && !locked && (
        <OtherCinemas maxDistanceKm={near ? Number(near) : undefined} enabled={role !== null && role !== 'display' && (cat === 'cinema' || events.some((e) => e.categories.includes('cinema')))} />
      )}
      {isAdult && section !== 'saved' && <p className="lev-foot muted">{sessions ? 'Check and book with the venue.' : 'Always check the official page before you go.'}</p>}
      {section === 'whats-on' && !locked && (
        <p className="lev-foot">
          <Link className="dsc-textlink" to="/discover/credits">
            Where places come from
          </Link>
        </p>
      )}
      <AddLocalSheet event={adding} onClose={() => setAdding(null)} />
    </div>
  );
}
