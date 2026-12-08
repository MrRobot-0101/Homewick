import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { Clock, ExternalLink, MapPin, Tag } from 'lucide-react';
import type { Deal, DealKind } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useSettings } from '../../lib/hooks';
import { Button, Card, EmptyState, LoadingBlock } from '../../ui';
import { CoverImage, type CoverTint } from './CoverImage';
import { useDeals } from './data';
import { FilterChips } from './FilterChips';
import { DEAL_KIND_EMOJI, DEAL_KIND_LABEL, expiryInfo, formatMoney, safeUrl, savingPercent } from './format';
import { QueryError } from './states';
import { oneOf, useUrlState } from './urlState';

type KindFilter = 'all' | Exclude<DealKind, 'other'>;
const KIND_FILTERS: readonly KindFilter[] = ['all', 'night-away', 'day-out', 'dining', 'theatre'];
const KIND_OPTIONS: { value: KindFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'night-away', label: 'Nights away' },
  { value: 'day-out', label: 'Days out' },
  { value: 'dining', label: 'Dining' },
  { value: 'theatre', label: 'Theatre' },
];

const KIND_TINT: Record<DealKind, CoverTint> = {
  'night-away': 'info',
  'day-out': 'success',
  dining: 'warning',
  theatre: 'accent',
  other: 'neutral',
};

export function Deals() {
  const { isAdmin } = useAuth();
  const settings = useSettings();
  const [params, setParams] = useUrlState();
  const kind = oneOf(params.get('kind'), KIND_FILTERS, 'all');
  const deals = useDeals(kind === 'all' ? null : kind);

  // Deals that have already ended are no use to anyone.
  const live = useMemo(() => {
    const now = new Date();
    return (deals.data ?? []).filter((d) => !expiryInfo(d.expiresAt, now)?.expired);
  }, [deals.data]);

  const noFeeds = settings !== undefined && settings.integrationStatus.dealFeeds === 0;

  return (
    <div className="dsc-tab">
      <div className="dsc-filters">
        <FilterChips label="Kind of deal" options={KIND_OPTIONS} value={kind} onChange={(v) => setParams({ kind: v === 'all' ? null : v })} />
      </div>

      {deals.isPending ? (
        <LoadingBlock label="Checking for deals…" />
      ) : deals.isError ? (
        <QueryError title="Couldn't load deals" error={deals.error} onRetry={() => deals.refetch()} retrying={deals.isFetching} />
      ) : live.length === 0 ? (
        kind !== 'all' && !noFeeds ? (
          <EmptyState
            icon={<Tag size={40} strokeWidth={1.5} />}
            title={`No ${KIND_OPTIONS.find((k) => k.value === kind)?.label.toLowerCase()} deals right now`}
            body="Homewick checks your deal feeds through the day, so it's worth another look later."
            action={<Button onClick={() => setParams({ kind: null })}>Show all deals</Button>}
          />
        ) : (
          <EmptyState
            icon={<Tag size={40} strokeWidth={1.5} />}
            title={noFeeds ? 'No deal feeds yet' : 'No deals at the moment'}
            body={
              noFeeds
                ? isAdmin
                  ? 'Homewick watches deal feeds (RSS) for nights away, days out and meals, and shows the good ones here. Add a feed or two in Settings → Integrations.'
                  : 'Homewick watches deal feeds (RSS) for nights away, days out and meals. A family admin can add feeds in Settings → Integrations.'
                : "Nothing new in your deal feeds just now. Homewick checks them through the day, and feeds are managed in Settings → Integrations."
            }
            action={
              isAdmin ? (
                <Link className={clsx('h-btn h-btn--md', noFeeds ? 'h-btn--primary' : 'h-btn--secondary')} to="/settings/integrations">
                  <span>{noFeeds ? 'Add a deal feed' : 'Manage deal feeds'}</span>
                </Link>
              ) : undefined
            }
          />
        )
      ) : (
        <>
          <p className="dsc-count muted" aria-live="polite">
            {live.length} {live.length === 1 ? 'deal' : 'deals'} worth a look
          </p>
          <ul className="dsc-grid dsc-grid--deals">
            {live.map((d) => (
              <li key={d.id}>
                <DealCard deal={d} />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function DealCard({ deal: d }: { deal: Deal }) {
  const saving = savingPercent(d.price, d.wasPrice);
  const expiry = expiryInfo(d.expiresAt);
  const url = safeUrl(d.url);
  const showWas = d.price !== null && d.wasPrice !== null && d.wasPrice > d.price;

  return (
    <Card padded={false} className="dsc-card dsc-deal">
      <CoverImage src={d.imageUrl} emoji={DEAL_KIND_EMOJI[d.kind] ?? DEAL_KIND_EMOJI.other} tint={KIND_TINT[d.kind] ?? 'neutral'} className="dsc-deal__cover">
        {saving !== null && <span className="dsc-pill dsc-pill--saving">Save {saving}%</span>}
      </CoverImage>
      <div className="dsc-card__body">
        <span className="dsc-kicker">
          {DEAL_KIND_LABEL[d.kind] ?? DEAL_KIND_LABEL.other}
          {d.source && <span className="dsc-kicker__source"> · {d.source}</span>}
        </span>
        <h3 className="dsc-card__title">{d.title}</h3>
        {d.description && <p className="dsc-card__text dsc-card__text--short">{d.description}</p>}

        {d.price !== null && (
          <p className="dsc-price">
            <strong className="dsc-price__now tabular">{d.price === 0 ? 'Free' : formatMoney(d.price, d.currency)}</strong>
            {showWas && (
              <>
                <span className="sr-only"> was </span>
                <s className="dsc-price__was tabular">{formatMoney(d.wasPrice as number, d.currency)}</s>
              </>
            )}
          </p>
        )}

        {(d.location || expiry) && (
          <ul className="dsc-meta">
            {d.location && (
              <li>
                <MapPin size={15} aria-hidden="true" />
                <span>{d.location}</span>
              </li>
            )}
            {expiry && (
              <li className={clsx(expiry.urgent && 'dsc-meta__urgent')}>
                <Clock size={15} aria-hidden="true" />
                <span>{expiry.label}</span>
              </li>
            )}
          </ul>
        )}
      </div>
      {url && (
        <div className="dsc-card__actions">
          <a className="h-btn h-btn--primary h-btn--md h-btn--block" href={url} target="_blank" rel="noopener noreferrer">
            <span>View deal</span>
            <ExternalLink size={14} aria-hidden="true" />
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </div>
      )}
    </Card>
  );
}
