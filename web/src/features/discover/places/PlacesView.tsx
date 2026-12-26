import { Fragment, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Clock, ExternalLink, EyeOff, Info, MapPin, MapPinned, Navigation, Search, ShieldCheck, SlidersHorizontal, Ticket } from 'lucide-react';
import { PLACE_GROUPS, PLACE_GROUP_LABEL, type NearbyPlace, type NearbyPlacesStatus, type PlaceGroup } from '@homewick/shared';
import { useAuth } from '../../../lib/auth';
import { useSettings } from '../../../lib/hooks';
import { isRefusal } from '../../../lib/api';
import { safeHref } from '../../../lib/safeLink';
import { Button, Card, EmptyState, Field, HeadingLevel, LoadingBlock, Select, Switch, TextInput, useHeadingTag } from '../../../ui';
import { CoverImage } from '../CoverImage';
import { FilterChips } from '../FilterChips';
import { formatDistance, safeUrl } from '../format';
import { DiscoverPlusLock, QueryError } from '../states';
import { oneOf, useUrlState } from '../urlState';
import { useMarkPlace, useNearbyPlaces, type PlaceFilters } from './data';
import { factsOf, hygieneText, openingText, PLACE_GROUP_EMOJI, plannedText, PRICE_TEXT, reasonText } from './format';
import { hider, withHidden, type Hidden } from './hidden';
import { PlaceCredit } from './PlaceCredit';
import { SESSIONS_TITLE, SessionsStrip, useSessionsThisWeek } from './SessionsStrip';
import './places.css';

const DISTANCES = ['', '5', '10', '25', '50'] as const;

const distanceWords = (km: number, units: 'metric' | 'imperial') => (units === 'imperial' ? `${Math.round(km / 1.609)} miles` : `${Math.round(km)} km`);

/** Discover → Places near you: what the server already holds around home, best for you now or nearest first. */
export function PlacesView() {
  const settings = useSettings();
  const units = settings?.units ?? 'metric';
  const [params, setParams] = useUrlState();
  const group = oneOf(params.get('group'), ['all', ...PLACE_GROUPS] as const, 'all');
  const near = oneOf(params.get('near'), DISTANCES, '');
  const sort = oneOf(params.get('sort'), ['best', 'near'] as const, 'best');
  const openNow = params.get('open') === '1';
  const free = params.get('free') === '1';
  const indoor = params.get('indoor') === '1';
  const q = params.get('q') ?? '';
  const [draftQ, setDraftQ] = useState(q);
  const [showMore, setShowMore] = useState(() => Boolean(near || openNow || free || indoor));

  const filters: PlaceFilters = {
    sort: sort === 'near' ? 'near' : undefined,
    group: group === 'all' ? undefined : (group as PlaceGroup),
    q: q.trim() || undefined,
    maxDistanceKm: near ? Number(near) : undefined,
    openNow: openNow || undefined,
    free: free || undefined,
    indoor: indoor || undefined,
  };
  const list = useNearbyPlaces(filters);
  const pages = list.data?.pages ?? [];
  const first = pages[0];
  // A later page may be worked out a minute after the first: nothing is listed twice.
  const places = [...new Map(pages.flatMap((p) => p.places).map((p) => [p.id, p])).values()];
  const { mutateAsync } = useMarkPlace();
  const [hidden, setHidden] = useState<Hidden[]>([]);
  const [failed, setFailed] = useState(false);
  const marks = hider(mutateAsync, setHidden, setFailed);
  const view = JSON.stringify(filters);
  const rows = withHidden(places, hidden, view);
  // "Open now" goes out of date: without an answer from just now, the list is not shown as one.
  const openUnknown = openNow && !!first && (list.isRefetchError || list.fetchStatus === 'paused');

  // "Show more places" moves to the first of those added (the button goes with the last page).
  const listRef = useRef<HTMLUListElement>(null);
  const [focusFrom, setFocusFrom] = useState<number | null>(null);
  useEffect(() => {
    if (focusFrom === null || rows.length <= focusFrom) return;
    listRef.current?.children[focusFrom]?.querySelector<HTMLElement>('.dsc-card__title')?.focus();
    setFocusFrom(null);
  }, [focusFrom, rows.length]);
  const showNext = () => {
    setFocusFrom(rows.length);
    void list.fetchNextPage();
  };

  // A card goes and its Undo takes the focus, where the card was; a card that comes back takes it again.
  const rootRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [focusUndo, setFocusUndo] = useState<string | null>(null);
  const [focusBack, setFocusBack] = useState<string | null>(null);
  useEffect(() => {
    if (!focusUndo) return;
    rootRef.current?.querySelector<HTMLElement>(`[data-undo="${focusUndo}"]`)?.focus();
    setFocusUndo(null);
  }, [focusUndo, hidden]);
  useEffect(() => {
    if (!focusBack) return;
    const title = rootRef.current?.querySelector<HTMLElement>(`[data-place="${focusBack}"] .dsc-card__title`);
    if (!title && list.isFetching) return;
    (title ?? headingRef.current)?.focus();
    setFocusBack(null);
  });
  const hide = (p: NearbyPlace) => {
    void marks.hide({ id: p.id, name: p.name, view, at: rows.findIndex((r) => r.place?.id === p.id) }).then((saved) => {
      if (!saved) setFocusBack(p.id);
    });
    setFocusUndo(p.id);
  };
  const undo = (id: string) => void marks.undo(id).then((saved) => saved && setFocusBack(id));
  const hiddenRow = (h: Hidden) => (
    <p className="places-gone">
      <span>We won't show you {h.name} again.</span>
      <button type="button" data-undo={h.id} className="dsc-textlink" aria-label={`Undo: show ${h.name} again`} onClick={() => undo(h.id)}>
        Undo
      </button>
    </p>
  );
  const sessionsThisWeek = useSessionsThisWeek();
  const toSessions = () => {
    const title = document.getElementById(SESSIONS_TITLE);
    title?.scrollIntoView({ block: 'start' });
    title?.focus({ preventScroll: true });
  };
  const listed = !!first && !isRefusal(list.error) && !openUnknown && (rows.length > 0 || !!list.hasNextPage);
  const activeCount = [near, openNow, free, indoor].filter(Boolean).length;
  const filtersOn = activeCount > 0 || group !== 'all' || Boolean(q);

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    setParams({ q: draftQ.trim() || null });
  };
  const clearAll = () => {
    setDraftQ('');
    setParams({ q: null, group: null, near: null, open: null, free: null, indoor: null });
  };

  // Why there is nothing at all: filters cannot change that, so they are not offered.
  if (first && first.status !== 'ok') {
    return (
      <div className="dsc-tab lev">
        <NoPlaces status={first.status} cloud={first.cloud} />
      </div>
    );
  }

  return (
    <div className="dsc-tab lev" ref={rootRef}>
      <div className="dsc-filters">
        <form className="lev-search" role="search" onSubmit={submit}>
          <Search size={18} aria-hidden="true" className="lev-search__icon" />
          <TextInput
            type="search"
            aria-label="Search places"
            placeholder="Places or towns"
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
          <Button variant="ghost" icon={<SlidersHorizontal size={18} />} aria-expanded={showMore} aria-controls="places-more" onClick={() => setShowMore((v) => !v)}>
            <span className="lev-filters-label">All filters</span>
            {activeCount > 0 && (
              <span className="lev-count" aria-label={`${activeCount} active`}>
                {activeCount}
              </span>
            )}
          </Button>
        </form>
        <FilterChips
          label="Kind of place"
          options={[{ value: 'all' as const, label: 'All' }, ...PLACE_GROUPS.map((g) => ({ value: g, label: PLACE_GROUP_LABEL[g] }))]}
          value={group}
          onChange={(v) => setParams({ group: v === 'all' ? null : v })}
        />
        {showMore && (
          <div className="lev-more" id="places-more">
            <Field label="Distance from home">
              <Select value={near} onChange={(e) => setParams({ near: e.target.value || null })}>
                <option value="">Anywhere in our area</option>
                {DISTANCES.filter(Boolean).map((d) => (
                  <option key={d} value={d}>
                    Within {distanceWords(Number(d), units)}
                  </option>
                ))}
              </Select>
            </Field>
            <Switch checked={openNow} onChange={(v) => setParams({ open: v ? '1' : null })} label="Open now" description="Only places whose opening times we know" />
            <Switch checked={free} onChange={(v) => setParams({ free: v ? '1' : null })} label="Free only" />
            <Switch checked={indoor} onChange={(v) => setParams({ indoor: v ? '1' : null })} label="Indoors only" />
            {filtersOn && (
              <Button variant="ghost" onClick={clearAll}>
                Clear all filters
              </Button>
            )}
          </div>
        )}
      </div>

      {!first || openUnknown ? null : (
        <div className="places-order">
          <h2 className="places-heading" ref={headingRef} tabIndex={-1}>{sort === 'near' ? 'Nearest to you' : first.goodFor === 'tomorrow' ? 'Good for tomorrow near you' : 'Good for today near you'}</h2>
          <FilterChips
            label="Order"
            options={[
              { value: 'best' as const, label: 'Best for you' },
              { value: 'near' as const, label: 'Nearest first' },
            ]}
            value={sort}
            onChange={(v) => setParams({ sort: v === 'best' ? null : v })}
          />
          {/* The strip is under the cards, a long way down on a phone. */}
          {sessionsThisWeek && (
            <button type="button" className="dsc-textlink places-jump" onClick={toSessions}>
              Classes and sessions this week
            </button>
          )}
        </div>
      )}

      <p className="sr-only" role="status">
        {hidden.length > 0 ? `We won't show you ${hidden[hidden.length - 1]!.name} again.` : ''}
      </p>
      {/* Hidden under other filters, or while there is no list: their Undo is kept here. */}
      {hidden
        .filter((h) => !listed || h.view !== view)
        .map((h) => (
          <Fragment key={h.id}>{hiddenRow(h)}</Fragment>
        ))}
      {failed && (
        <p className="muted" role="alert">
          Couldn't save that. Try again.
        </p>
      )}

      {list.isPending && list.fetchStatus === 'paused' ? (
        <EmptyState icon={<MapPinned size={40} strokeWidth={1.5} />} title="You're offline" body="Places near you need a connection." />
      ) : list.isPending ? (
        <LoadingBlock label="Looking for places…" />
      ) : !first || isRefusal(list.error) ? (
        <QueryError title="Couldn't load places" error={list.error} onRetry={() => list.refetch()} retrying={list.isFetching} />
      ) : openUnknown ? (
        <EmptyState
          icon={<MapPinned size={40} strokeWidth={1.5} />}
          title="Can't check what's open now"
          body="That needs a connection."
          action={<Button onClick={() => setParams({ open: null })}>Turn off “Open now”</Button>}
        />
      ) : !listed ? (
        <EmptyState
          icon={<MapPinned size={40} strokeWidth={1.5} />}
          title="No places found"
          body={filtersOn ? 'Nothing matches. Try fewer filters.' : `We don't know of any places within ${distanceWords(first.radiusKm, units)} of home.`}
          action={filtersOn ? <Button onClick={clearAll}>Clear filters</Button> : <DistanceHelp />}
        />
      ) : (
        <>
          <p className="dsc-count muted" aria-live="polite">
            {pages.length > 1 ? `Showing ${places.length} of ${first.total} places` : `${first.total} ${first.total === 1 ? 'place' : 'places'}`}
            {sort === 'near' ? ', nearest first' : ''}
            {filtersOn && (
              <>
                {' · '}
                <button type="button" className="dsc-textlink" onClick={clearAll}>
                  Clear filters
                </button>
              </>
            )}
          </p>
          {/* The cards sit under the order's heading. */}
          <HeadingLevel level={3}>
            <ul className="dsc-grid dsc-grid--events" ref={listRef}>
              {rows.map((r) =>
                r.hidden ? (
                  <li key={`hidden ${r.hidden.id}`}>{hiddenRow(r.hidden)}</li>
                ) : (
                  <li key={r.place.id} data-place={r.place.id}>
                    <PlaceCard
                      place={r.place}
                      units={units}
                      timeFormat={settings?.timeFormat ?? '24h'}
                      order={sort}
                      tomorrow={first.goodFor === 'tomorrow'}
                      onHide={() => hide(r.place)}
                    />
                  </li>
                ),
              )}
            </ul>
          </HeadingLevel>
          {list.isFetchNextPageError && (
            <p className="muted" role="alert">
              Couldn't load more places. Try again.
            </p>
          )}
          {list.hasNextPage && (
            <Button className="places-more" onClick={showNext} loading={list.isFetchingNextPage}>
              Show more places
            </Button>
          )}
          <p className="lev-foot muted">Check with the place before you go.</p>
        </>
      )}
      <SessionsStrip units={units} />
      <p className="lev-foot">
        <Link className="dsc-textlink" to="/discover/places/hidden">
          Places you have hidden
        </Link>
        {' · '}
        <Link className="dsc-textlink" to="/discover/credits">
          Where places come from
        </Link>
      </p>
    </div>
  );
}

function DistanceHelp() {
  const { isAdmin } = useAuth();
  if (!isAdmin) return <p className="muted">A family admin can change how far Discover looks.</p>;
  return (
    <Link className="h-btn h-btn--secondary h-btn--md" to="/discover/settings">
      Change the distance
    </Link>
  );
}

/** Why there are no places at all, and who can change that. */
export function NoPlaces({ status, cloud }: { status: Exclude<NearbyPlacesStatus, 'ok'>; cloud: boolean }) {
  const { isAdmin } = useAuth();
  if (status === 'free-plan')
    return (
      <>
        <p>Places near you are part of Homewick Plus.</p>
        <DiscoverPlusLock />
      </>
    );
  const link = (to: string, text: string) => (
    <Link className="h-btn h-btn--secondary h-btn--md" to={to}>
      {text}
    </Link>
  );
  let title: string;
  let body: string;
  let action: JSX.Element | undefined;
  if (status === 'no-home') {
    title = 'Where is home?';
    body = isAdmin ? "Homewick doesn't know where your home is on the map. Set it in Settings → Household." : "Homewick doesn't know where your home is yet. Ask a family admin to set it.";
    action = isAdmin ? link('/settings/household', 'Set your home') : undefined;
  } else if (status === 'off') {
    title = 'Places are switched off';
    if (cloud) body = "Homewick Cloud isn't providing places for this home at the moment.";
    else if (!isAdmin) body = 'No source of places is switched on. Ask a family admin.';
    else {
      body = 'Switch on OpenStreetMap places twice: in Settings → Integrations → Data providers, then under Place sources in Discover.';
      action = (
        <span className="places-actions">
          {link('/settings/integrations', 'Data providers')}
          {link('/discover/sources', 'Place sources')}
        </span>
      );
    }
  } else if (status === 'not-covered') {
    title = 'Not covered yet';
    body = isAdmin ? "Homewick Cloud doesn't have places for your area yet. Check your home's location in Settings → Household." : "Homewick doesn't have places for your area yet.";
    action = isAdmin ? link('/settings/household', 'Check your home') : undefined;
  } else if (status === 'failing') {
    title = "Homewick couldn't get places just now";
    if (cloud) body = 'Homewick will try again. Look again later.';
    else if (!isAdmin) body = 'Ask a family admin to check the place source.';
    else {
      body = 'The place source could not be reached. Homewick will try again.';
      action = link('/discover/sources', 'Place sources');
    }
  } else {
    title = 'No places yet';
    body = 'Places are still being collected. Look again later.';
    action = isAdmin && !cloud ? link('/discover/sources', 'Place sources') : undefined;
  }
  return <EmptyState icon={<MapPinned size={40} strokeWidth={1.5} />} title={title} body={body} action={action} />;
}

interface CardProps {
  place: NearbyPlace;
  units: 'metric' | 'imperial';
  timeFormat: '12h' | '24h';
  /** The order of the page: only "best for you now" is ever about tomorrow. */
  order?: 'best' | 'near';
  /** That order is about tomorrow. */
  tomorrow?: boolean;
  onHide?: () => void;
}

export function PlaceCard({ place: p, units, timeFormat, order = 'best', tomorrow, onHide }: CardProps) {
  const Title = useHeadingTag();
  const site = safeUrl(p.website);
  const facts = factsOf(p);
  const distance = formatDistance(p.distanceKm, units);
  // "Nearest first" is about today, where "Closed now" or "Closed today" already says so.
  const caution = plannedText(p.plannedHours, order === 'best' && !!tomorrow);
  return (
    <Card padded={false} className="dsc-card dsc-event places-card">
      <CoverImage src={null} emoji={PLACE_GROUP_EMOJI[p.group]} tint="accent" className="dsc-event__cover places-card__cover" />
      <div className="dsc-card__body dsc-event__body">
        <span className="dsc-kicker">{p.kind}</span>
        <Title className="dsc-card__title" tabIndex={-1}>
          {p.name}
        </Title>
        {p.reasons.length > 0 && (
          <ul className="places-reasons" aria-label="Why it is here">
            {p.reasons.map((r) => (
              <li key={r}>
                {reasonText(r, timeFormat)}
              </li>
            ))}
          </ul>
        )}
        <ul className="dsc-meta">
          {p.opening && (
            <li className="dsc-meta__when">
              <Clock size={15} aria-hidden="true" />
              <span>{openingText(p.opening, timeFormat)}</span>
            </li>
          )}
          {caution && (
            <li>
              <Clock size={15} aria-hidden="true" />
              <span>{caution}</span>
            </li>
          )}
          <li>
            <MapPin size={15} aria-hidden="true" />
            <span>
              {p.town ? `${p.town} · ` : ''}
              <span className="dsc-meta__soft">
                {p.distanceApprox ? '≈ ' : ''}
                {distance}
              </span>
            </span>
          </li>
          {p.price && (
            <li>
              <Ticket size={15} aria-hidden="true" />
              <span>{PRICE_TEXT[p.price]}</span>
            </li>
          )}
          {facts.length > 0 && (
            <li>
              <Info size={15} aria-hidden="true" />
              <span>{facts.join(' · ')}</span>
            </li>
          )}
          {p.hygiene && (
            <li>
              <ShieldCheck size={15} aria-hidden="true" />
              <span>
                <a href={safeHref(p.hygiene.url)} target="_blank" rel="noopener noreferrer">
                  {hygieneText(p.hygiene)}
                </a>
                <span className="places-credit">{p.hygiene.credit}</span>
              </span>
            </li>
          )}
        </ul>
        <p className="lev-source muted">
          <PlaceCredit place={p} />
        </p>
      </div>
      <div className="dsc-card__actions dsc-event__actions">
        {site && (
          <a className="h-btn h-btn--secondary h-btn--md" href={site} target="_blank" rel="noopener noreferrer" aria-label={`Website of ${p.name}`}>
            <ExternalLink size={18} aria-hidden="true" />
            <span>Website</span>
          </a>
        )}
        <a className="h-btn h-btn--ghost h-btn--md" href={p.mapUrl} target="_blank" rel="noopener noreferrer" aria-label={`Directions to ${p.name}`}>
          <Navigation size={18} aria-hidden="true" />
          <span>Directions</span>
        </a>
        {onHide && (
          <Button variant="ghost" icon={<EyeOff size={18} />} aria-label={`Not for us: ${p.name}`} onClick={onHide}>
            Not for us
          </Button>
        )}
      </div>
    </Card>
  );
}
