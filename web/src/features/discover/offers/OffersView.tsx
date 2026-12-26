import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { IdCard, Plus, Search, SlidersHorizontal, Tag, Ticket } from 'lucide-react';
import type { Offer, OfferKind, OfferQuery } from '@homewick/shared';
import { useAuth } from '../../../lib/auth';
import { useSettings } from '../../../lib/hooks';
import { Button, Checkbox, EmptyState, Field, LoadingBlock, SegmentedControl, Select, TextInput } from '../../../ui';
import { FilterChips } from '../FilterChips';
import { QueryError } from '../states';
import { oneOf, useUrlState } from '../urlState';
import { useMemberships, useOffer, useOffers } from './data';
import { ImportSheet } from './ImportSheet';
import { OfferCard } from './OfferCard';
import { OfferSheet } from './OfferSheet';
import { isRefusal } from '../../../lib/api';
import './offers.css';

type Section = 'exclusive' | 'free-tickets';

const KIND_FILTERS: Record<Section, { value: 'all' | OfferKind; label: string }[]> = {
  exclusive: [
    { value: 'all', label: 'All' },
    { value: 'member-event', label: 'Member events' },
    { value: 'theme-park', label: 'Theme parks' },
    { value: 'day-out', label: 'Days out' },
    { value: 'restaurant', label: 'Food & drink' },
    { value: 'cinema-theatre', label: 'Cinema & theatre' },
    { value: 'spa', label: 'Spa' },
    { value: 'hotel', label: 'Stays' },
  ],
  'free-tickets': [
    { value: 'all', label: 'All' },
    { value: 'free-tickets', label: 'Free tickets' },
    { value: 'ballot', label: 'Ballots' },
    { value: 'ticket-release', label: 'Ticket releases' },
    { value: 'discounted-tickets', label: 'Discounted tickets' },
  ],
};
const PERCENTS = ['0', '10', '25', '40', '50', '70'] as const;
const DISTANCES = ['usual', '10', '25', '50', '100', 'any'] as const;

const COPY: Record<Section, { empty: string; count: [string, string] }> = {
  exclusive: {
    empty: 'No exclusive offers to show',
    count: ['exclusive offer', 'exclusive offers'],
  },
  'free-tickets': {
    empty: 'No free tickets or ballots right now',
    count: ['offer', 'offers'],
  },
};

export function OffersView({ section }: { section: Section }) {
  const { isAdult, isDisplay } = useAuth();
  const imperial = useSettings()?.units === 'imperial';
  // The filter's values stay in kilometres; only the words follow the household's units.
  const within = (km: number) => `Within ${imperial ? `${Math.round(km / 1.609)} miles` : `${km} km`}`;
  const [params, setParams] = useUrlState();
  const kinds = KIND_FILTERS[section];
  const kind = oneOf(params.get('kind'), kinds.map((k) => k.value), 'all');
  const min = oneOf(params.get('min'), PERCENTS, '0');
  const near = oneOf(params.get('near'), DISTANCES, 'usual');
  const eligible = params.get('eligible') === '1';
  const saved = params.get('saved') === '1';
  const budget = params.get('budget') ?? '';
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const qText = params.get('q') ?? '';
  const [more, setMore] = useState(Boolean(budget || from || to));
  const [draftQ, setDraftQ] = useState(qText);
  const [adding, setAdding] = useState(false);
  const openId = params.get('offer');
  // Exclusive Offers also holds the everyday local offers (Wowcher and imports), one tap away.
  const scope = section === 'exclusive' ? oneOf(params.get('show'), ['members', 'all'] as const, 'members') : 'members';

  const query: OfferQuery = useMemo(
    () => ({
      section: scope === 'all' ? 'all' : section,
      kind: kind === 'all' ? undefined : kind,
      minPercent: min === '0' ? undefined : Number(min),
      maxDistanceKm: near === 'usual' ? undefined : near === 'any' ? 2000 : Number(near),
      eligibleOnly: eligible || undefined,
      saved: saved || undefined,
      budget: budget && Number(budget) >= 0 ? Number(budget) : undefined,
      people: budget ? 2 : undefined,
      from: from || undefined,
      to: to || undefined,
      q: qText || undefined,
    }),
    [section, scope, kind, min, near, eligible, saved, budget, from, to, qText],
  );
  const offers = useOffers(query);
  const memberships = useMemberships(isAdult);
  const fresh = useOffer(openId);
  const listed = offers.data?.offers.find((o) => o.id === openId) ?? null;
  const open: Offer | null = openId ? (fresh.data ?? listed) : null;
  const filtered = kind !== 'all' || min !== '0' || near !== 'usual' || eligible || saved || !!budget || !!from || !!to || !!qText;
  const noMemberships = isAdult && memberships.data && memberships.data.memberships.length === 0;
  const copy = COPY[section];

  return (
    <div className="dsc-tab ofr">
      <div className="ofr-head">
        <form className="ofr-search" role="search" onSubmit={(e) => e.preventDefault()}>
          <Search size={16} aria-hidden="true" />
          <TextInput type="search" aria-label="Search offers" placeholder="Search offers" value={draftQ} onChange={(e) => { setDraftQ(e.target.value); setParams({ q: e.target.value.trim() || null }); }} />
        </form>
        {isAdult && (
          <Button variant="primary" icon={<Plus size={18} />} onClick={() => setAdding(true)}>
            Add an offer
          </Button>
        )}
      </div>

      {section === 'exclusive' && (
        <SegmentedControl
          size="sm"
          options={[
            { value: 'members' as const, label: 'Member offers' },
            { value: 'all' as const, label: 'All local offers' },
          ]}
          value={scope}
          onChange={(v) => setParams({ show: v === 'members' ? null : v, kind: null })}
        />
      )}
      <div className="dsc-filters">
        <FilterChips label="Kind of offer" options={kinds} value={kind} onChange={(v) => setParams({ kind: v === 'all' ? null : v })} />
        <div className="ofr-filters">
          <Field label="Discount">
            <Select value={min} onChange={(e) => setParams({ min: e.target.value === '0' ? null : e.target.value })}>
              <option value="0">Any</option>
              {PERCENTS.slice(1).map((p) => (
                <option key={p} value={p}>
                  {p}% or more
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Distance">
            <Select value={near} onChange={(e) => setParams({ near: e.target.value === 'usual' ? null : e.target.value })}>
              <option value="usual">Near home + worth a trip</option>
              {[10, 25, 50, 100].map((km) => (
                <option key={km} value={km}>
                  {within(km)}
                </option>
              ))}
              <option value="any">Any distance</option>
            </Select>
          </Field>
          <div className="ofr-filters__checks">
            {!isDisplay && <Checkbox checked={eligible} onChange={(v) => setParams({ eligible: v ? '1' : null })} label="Only ones we can use" />}
            <Checkbox checked={saved} onChange={(v) => setParams({ saved: v ? '1' : null })} label="Saved" />
          </div>
          <Button size="sm" variant="ghost" icon={<SlidersHorizontal size={16} />} aria-expanded={more} onClick={() => setMore((m) => !m)}>
            {more ? 'Fewer filters' : 'More filters'}
          </Button>
        </div>
        {more && (
          <div className="ofr-filters">
            <Field label="Budget for two (£)">
              <TextInput inputMode="numeric" value={budget} onChange={(e) => setParams({ budget: e.target.value.replace(/[^\d.]/g, '') || null })} placeholder="Any" />
            </Field>
            <Field label="From">
              <TextInput type="date" value={from} onChange={(e) => setParams({ from: e.target.value || null })} />
            </Field>
            <Field label="To">
              <TextInput type="date" value={to} onChange={(e) => setParams({ to: e.target.value || null })} />
            </Field>
          </div>
        )}
      </div>

      {section === 'exclusive' && noMemberships && (
        <div className="ofr-callout">
          <IdCard size={20} aria-hidden="true" />
          <p>
            <Link to="/settings/memberships">Add the family’s memberships</Link> to see which offers you can use.
          </p>
        </div>
      )}

      {offers.isPending ? (
        <LoadingBlock label="Looking for offers…" />
      ) : !offers.data || isRefusal(offers.error) ? (
        <QueryError title="Couldn't load offers" error={offers.error} onRetry={() => offers.refetch()} retrying={offers.isFetching} />
      ) : offers.data.offers.length === 0 ? (
        <EmptyState
          icon={section === 'exclusive' ? <Tag size={40} strokeWidth={1.5} /> : <Ticket size={40} strokeWidth={1.5} />}
          title={filtered ? 'Nothing matches those filters' : copy.empty}
          body={filtered ? 'Try fewer filters or a wider distance.' : undefined}
          action={
            filtered ? (
              <Button
                onClick={() => {
                  setDraftQ('');
                  setParams({ kind: null, min: null, near: null, eligible: null, saved: null, budget: null, from: null, to: null, q: null });
                }}
              >
                Clear filters
              </Button>
            ) : isAdult ? (
              <Button variant="primary" onClick={() => setAdding(true)}>
                Add an offer
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <p className="dsc-count muted" aria-live="polite">
            {offers.data.total} {scope === 'all' ? (offers.data.total === 1 ? 'offer' : 'offers') : offers.data.total === 1 ? copy.count[0] : copy.count[1]}
          </p>
          <ul className="dsc-grid ofr-grid">
            {offers.data.offers.map((o) => (
              <li key={o.id}>
                <OfferCard offer={o} onOpen={(x) => setParams({ offer: x.id }, { push: true })} />
              </li>
            ))}
          </ul>
          <p className="muted ofr-small ofr-foot">
            Homewick never books. “Needs checking” means not confirmed with the provider.
          </p>
        </>
      )}

      <OfferSheet offer={open} onClose={() => setParams({ offer: null })} />
      {isAdult && <ImportSheet open={adding} onClose={() => setAdding(false)} defaults={section === 'free-tickets' ? { kinds: ['free-tickets'] } : undefined} />}
    </div>
  );
}
