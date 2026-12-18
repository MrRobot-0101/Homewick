import { Fragment, useState } from 'react';
import clsx from 'clsx';
import { Accessibility, Car, ChevronDown, Dog, ExternalLink, Home, Lock, LockOpen, MapPin, Navigation, Replace, Ticket, Umbrella, Utensils } from 'lucide-react';
import type { Plan, PlanCostLine, PlanOption, PlanStop } from '@homewick/shared';
import { Button } from '../../../ui';
import { EventPick } from '../../assistant/PickCard';
import { useSettings } from '../../../lib/hooks';
import { formatDistance, safeUrl } from '../format';
import { clockLabel, priceLabel } from './format';
import { pounds, useAlternatives } from './data';

const MODE_WORD = { car: 'drive', 'public-transport': 'by bus or train', walk: 'walk', cycle: 'cycle' } as const;

function Leg({ stop }: { stop: PlanStop }) {
  const units = useSettings()?.units ?? 'metric';
  const leg = stop.travelFromPrevious;
  if (!leg) return null;
  return (
    <li className="pln-leg" aria-label={`About ${leg.minutes} minutes ${MODE_WORD[leg.mode]}${leg.basis === 'estimate' ? ', estimated' : ''}`}>
      <span className="pln-leg__line" aria-hidden="true" />
      <span>
        {leg.minutes} min {MODE_WORD[leg.mode]} · {formatDistance(leg.km, units)}{leg.basis === 'estimate' && <span className="pln-tag">estimate</span>}
      </span>
    </li>
  );
}

function Link({ href, children }: { href: string | null; children: string }) {
  const url = safeUrl(href ?? '');
  if (!url) return null;
  return (
    <a className="dsc-textlink" href={url} target="_blank" rel="noopener noreferrer">
      {children}
      <ExternalLink size={14} aria-hidden="true" />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

function StopCard({ stop, date, lines, editable, onLock, onSwap, swapping }: { stop: PlanStop; date: string; lines: PlanCostLine[]; editable: boolean; onLock: () => void; onSwap: () => void; swapping: boolean }) {
  const [open, setOpen] = useState(false);
  const tf = useSettings()?.timeFormat ?? '24h';
  const d = stop.details;
  const icon = stop.kind === 'meal' ? <Utensils size={18} aria-hidden="true" /> : stop.kind === 'home' ? <Home size={18} aria-hidden="true" /> : <MapPin size={18} aria-hidden="true" />;
  const cost = lines.reduce((a, l) => a + (l.amountMinor ?? 0), 0);
  const unknown = lines.some((l) => l.status === 'unknown');
  if (stop.kind === 'home') {
    return (
      <li className="pln-stop pln-stop--home">
        <time className="pln-stop__time">{clockLabel(stop.start, tf)}</time>
        <div className="pln-stop__body">
          <strong>
            {icon} {stop.title}
          </strong>
        </div>
      </li>
    );
  }
  return (
    <li className={clsx('pln-stop', stop.locked && 'is-locked')}>
      <time className="pln-stop__time">
        {clockLabel(stop.start, tf)}
        <span>–{clockLabel(stop.end, tf)}</span>
      </time>
      <div className="pln-stop__body">
        <div className="pln-stop__head">
          <strong className="pln-stop__title">
            {icon} {stop.title}
          </strong>
          {editable && !stop.hidden && (
            <span className="pln-stop__tools">
              <button type="button" className="h-iconbtn h-iconbtn--ghost h-iconbtn--sm" aria-pressed={stop.locked} aria-label={stop.locked ? `Unlock ${stop.title}` : `Keep ${stop.title} whatever else changes`} title={stop.locked ? 'Locked' : 'Lock'} onClick={onLock}>
                {stop.locked ? <Lock size={16} /> : <LockOpen size={16} />}
              </button>
              {!stop.locked && (
                <button type="button" className="h-iconbtn h-iconbtn--ghost h-iconbtn--sm" aria-expanded={swapping} aria-label={`Swap ${stop.title}`} title="Swap" onClick={onSwap}>
                  <Replace size={16} />
                </button>
              )}
            </span>
          )}
        </div>
        <p className="pln-stop__meta">
          {[stop.town, d.hoursNote].filter(Boolean).join(' · ')}
          {(cost > 0 || unknown) && <span className="pln-stop__cost">{cost > 0 ? pounds(cost) : ''}{unknown ? `${cost > 0 ? ' + ' : ''}cost not known` : ''}</span>}
        </p>
        {d.eventId && !stop.hidden && (
          // A listing stop: the provider's own card (title, this showing, price, credit and link), verbatim (0.9.4).
          <div className="pln-listing ember-pick">
            <EventPick id={d.eventId} showing={{ date, times: [stop.start] }} compact />
          </div>
        )}
        <ul className="pln-badges" aria-label="Good to know">
          {d.indoor && <li><Umbrella size={14} aria-hidden="true" /> Indoors</li>}
          {d.access && <li><Accessibility size={14} aria-hidden="true" /> {d.access}</li>}
          {d.dogs && <li><Dog size={14} aria-hidden="true" /> {d.dogs}</li>}
          {d.parking && <li><Car size={14} aria-hidden="true" /> {d.parking}</li>}
        </ul>
        {stop.checks.length > 0 && <p className="pln-stop__check">{stop.checks[0]}</p>}
        {!stop.hidden && (
          <button type="button" className="pln-more" aria-expanded={open} onClick={() => setOpen(!open)}>
            Details <ChevronDown size={16} aria-hidden="true" className={clsx(open && 'is-open')} />
          </button>
        )}
        {open && (
          <div className="pln-details">
            <div className="dsc-links">
              <Link href={d.directionsUrl}>Directions</Link>
              <Link href={d.website}>Official site</Link>
              <Link href={d.bookingUrl}>Tickets</Link>
              <Link href={d.evidenceUrl}>Where this comes from</Link>
            </div>
            {lines.length > 0 && (
              <ul className="pln-lines">
                {lines.map((l, i) => (
                  <li key={i}>
                    <span>{l.basis}</span>
                    <span className={`pln-status pln-status--${l.status}`}>{l.amountMinor === null ? 'Not known' : l.status === 'free' ? 'Free' : `${pounds(l.amountMinor)}${l.status === 'estimate' ? ' (estimate)' : ''}`}</span>
                  </li>
                ))}
              </ul>
            )}
            {stop.checks.slice(1).map((c) => (
              <p key={c} className="pln-stop__check">{c}</p>
            ))}
            <p className="pln-source">
              {d.source}
              {d.attribution && d.attribution !== d.source ? ` · ${d.attribution}` : ''}
              {d.lastCheckedAt ? ` · checked ${new Date(d.lastCheckedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : ''}
              {d.freshness === 'stale' ? ' · may be out of date' : ''}
            </p>
          </div>
        )}
      </div>
    </li>
  );
}

function Alternatives({ plan, option, stop, onPick, onClose }: { plan: Plan; option: PlanOption; stop: PlanStop; onPick: (placeId: string) => void; onClose: () => void }) {
  const alts = useAlternatives(plan.id, option.id, stop.id);
  return (
    <li className="pln-alts">
      <p>
        <strong>Instead of {stop.title}</strong>
      </p>
      {alts.isPending ? (
        <p>Looking…</p>
      ) : !alts.data?.alternatives.length ? (
        <p>Nothing else nearby fits here.</p>
      ) : (
        <ul>
          {alts.data.alternatives.map((a) => (
            <li key={a.placeId}>
              <button type="button" className="pln-alt" onClick={() => onPick(a.placeId)}>
                <strong>{a.title}</strong>
                <span>{a.note}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <Button size="sm" variant="ghost" onClick={onClose}>
        Keep {stop.title}
      </Button>
    </li>
  );
}

export function Timeline({ plan, option, editable, onLock, onSwapTo }: { plan: Plan; option: PlanOption; editable: boolean; onLock: (stop: PlanStop) => void; onSwapTo: (stop: PlanStop, placeId: string) => void }) {
  const [swapping, setSwapping] = useState<string | null>(null);
  const tf = useSettings()?.timeFormat ?? '24h';
  return (
    <ol className="pln-timeline" aria-label={`Timeline: leave ${clockLabel(option.leaveAt, tf)}, home ${clockLabel(option.returnAt, tf)}`}>
      <li className="pln-stop pln-stop--home">
        <time className="pln-stop__time">{clockLabel(option.leaveAt, tf)}</time>
        <div className="pln-stop__body">
          <strong>
            <Navigation size={18} aria-hidden="true" /> Leave {plan.request.origin.kind === 'trip' ? plan.request.origin.label : 'home'}
          </strong>
        </div>
      </li>
      {option.stops.map((s) => (
        <Fragment key={s.id}>
          <Leg stop={s} />
          <StopCard stop={s} date={plan.request.date} lines={option.money.lines.filter((l) => l.stopId === s.id)} editable={editable} swapping={swapping === s.id} onLock={() => onLock(s)} onSwap={() => setSwapping(swapping === s.id ? null : s.id)} />
          {swapping === s.id && (
            <Alternatives
              plan={plan}
              option={option}
              stop={s}
              onClose={() => setSwapping(null)}
              onPick={(placeId) => {
                setSwapping(null);
                onSwapTo(s, placeId);
              }}
            />
          )}
        </Fragment>
      ))}
    </ol>
  );
}

export function MoneyBreakdown({ option, budgetMinor, people = 0 }: { option: PlanOption; budgetMinor: number | null; people?: number }) {
  const m = option.money;
  const verdict = m.withinBudget === 'yes' ? `Within your ${pounds(budgetMinor!)}` : m.withinBudget === 'uncertain' ? `May fit your ${pounds(budgetMinor!)}: check the unknowns` : m.withinBudget === 'no' ? `Over your ${pounds(budgetMinor!)}` : null;
  return (
    <section className="pln-money" aria-label="What it costs">
      <p className="pln-money__total">
        <Ticket size={18} aria-hidden="true" /> <strong>{priceLabel(m, people)}</strong>
        {verdict && <span className={`pln-verdict pln-verdict--${m.withinBudget}`}>{verdict}</span>}
      </p>
      <ul className="pln-lines">
        {m.lines.map((l, i) => (
          <li key={i}>
            <span>
              {l.label}
              <small>{l.basis}</small>
            </span>
            <span className={`pln-status pln-status--${l.status}`}>{l.amountMinor === null ? 'Not known' : l.status === 'free' ? 'Free' : `${pounds(l.amountMinor)}${l.status === 'estimate' ? ' est.' : ''}`}</span>
          </li>
        ))}
      </ul>
      <p className="pln-small">Confirmed {pounds(m.confirmedMinor)} · estimated {pounds(m.estimatedMinor)}{m.unknown.length ? ` · ${m.unknown.length} not known` : ''}. Prices change: check before you book.</p>
    </section>
  );
}
