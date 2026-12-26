import { useIdeaTap } from '../personalisation';
import clsx from 'clsx';
import { BadgeCheck, Bookmark, BookmarkCheck, CalendarClock, CircleHelp, Clock, EyeOff, IdCard, MapPin, Sparkles, Ticket } from 'lucide-react';
import type { Offer } from '@homewick/shared';
import { useAuth } from '../../../lib/auth';
import { useSettings } from '../../../lib/hooks';
import { Card, IconButton, useHeadingTag } from '../../../ui';
import { KIND_EMOJI, KIND_LABELS, useOfferActions } from './data';
import { checkedLabel, dateRange, distanceText, endsLabel, formatMoney, priceText, releaseLabel, useFromLabel, wasLabel } from './format';
import { SimulatedTag } from '../../demo';

/** The verified / needs-checking badge, with who or what checked it and when. */
export function VerificationBadge({ offer: o }: { offer: Offer }) {
  if (o.verification === 'verified') {
    const when = checkedLabel(o.lastVerifiedAt);
    const by = o.verifiedByName ? `Checked by ${o.verifiedByName}` : `Read from ${o.sourceLabel}`;
    return (
      <span className="ofr-badge ofr-badge--ok" title={`${by}${when ? ` on ${when}` : ''}`}>
        <BadgeCheck size={14} aria-hidden="true" />
        Verified{when ? ` ${when}` : ''}
      </span>
    );
  }
  return (
    <span className="ofr-badge ofr-badge--check" title="Not confirmed with the provider">
      <CircleHelp size={14} aria-hidden="true" />
      Needs checking
    </span>
  );
}

export function MembershipBadge({ offer: o }: { offer: Offer }) {
  // A wall display is not told which memberships the household holds, so it says only what the offer needs.
  const { isDisplay } = useAuth();
  if (!o.membershipKey) return null;
  const title = o.eligible ? 'Someone in the family holds this membership' : 'Nobody in the family has this membership in Homewick';
  return (
    <span className={clsx('ofr-badge', o.eligible ? 'ofr-badge--member' : 'ofr-badge--muted')} title={isDisplay ? undefined : title}>
      <IdCard size={14} aria-hidden="true" />
      {o.eligible ? `You have ${o.membershipName}` : `Needs ${o.membershipName}`}
    </span>
  );
}

/**
 * The saving line: verified against the attraction's own price read live, a saving against a price the family
 * entered (not verified), or plainly not checked. Never a guess.
 */
export function SavingLine({ offer: o }: { offer: Offer }) {
  if (o.saving.status === 'confirmed') {
    return (
      <p className="ofr-saving ofr-saving--ok">
        <strong>Verified saving.</strong> {o.saving.note}
      </p>
    );
  }
  if (o.saving.status === 'not-verified') return <p className="ofr-saving">{o.saving.note}</p>;
  if (o.saving.status === 'no-saving') return <p className="ofr-saving ofr-saving--none">{o.saving.note}</p>;
  // Only say "not checked" when there is a saving claim to check, or a price check that could not be used.
  if (o.standardPrice === null && o.percentSaved === null && !o.free && !o.saving.note.endsWith('per person')) return null;
  return <p className="ofr-saving">{o.saving.note}</p>;
}

export function OfferCard({ offer: o, onOpen }: { offer: Offer; onOpen: (o: Offer) => void }) {
  const Title = useHeadingTag();
  const { isDisplay, me } = useAuth();
  const actions = useOfferActions();
  const tap = useIdeaTap();
  const price = priceText(o);
  const lead = o.kinds.find((k) => KIND_EMOJI[k]) ?? o.kinds[0];
  const dist = distanceText(o, useSettings()?.units);
  const useFrom = useFromLabel(o.bookFrom);
  const ends = o.expiresOn ? endsLabel(o.expiresOn) : null;
  const canMark = !isDisplay && !!me;

  return (
    <Card padded={false} className={clsx('dsc-card ofr-card', o.hidden && 'is-hidden')}>
      <div className="dsc-card__body">
        <div className="ofr-card__top">
          <span className="dsc-kicker">
            {lead ? `${KIND_EMOJI[lead] ?? ''} ${KIND_LABELS[lead]}`.trim() : 'Offer'}
            {o.provider && <span className="dsc-kicker__source"> · {o.provider}</span>}
            <SimulatedTag label="Sample (demo)" title="Made-up demo offer, not a real deal" />
          </span>
          {canMark && (
            <IconButton
              size="sm"
              label={o.saved ? 'Remove from saved' : 'Save for later'}
              aria-pressed={o.saved}
              className={clsx('ofr-save', o.saved && 'is-on')}
              onClick={() => actions.mark.mutate({ id: o.id, saved: !o.saved })}
            >
              {o.saved ? <BookmarkCheck size={18} /> : <Bookmark size={18} />}
            </IconButton>
          )}
        </div>
        <Title className="dsc-card__title">
          <button type="button" className="ofr-card__link" onClick={() => { tap(o.kinds); onOpen(o); }}>
            {o.title}
          </button>
        </Title>
        <div className="ofr-badges">
          <MembershipBadge offer={o} />
          <VerificationBadge offer={o} />
          {o.exceptional && (
            <span className="ofr-badge ofr-badge--accent" title="Further than usual, but a big saving">
              <Sparkles size={14} aria-hidden="true" />
              Worth the trip
            </span>
          )}
        </div>

        {(price || o.percentSaved !== null) && (
          <p className="dsc-price">
            {price && <strong className="dsc-price__now tabular">{price}</strong>}
            {o.standardPrice !== null && o.discountedPrice !== null && o.standardPrice > o.discountedPrice && (
              <span className="ofr-was" title={wasLabel(o)}>
                <s className="dsc-price__was tabular">{formatMoney(o.standardPrice, o.currency)}</s>
                <span className="ofr-was__who">{o.provider ? `${o.provider}’s figure` : 'their figure'}</span>
              </span>
            )}
            {o.percentSaved !== null && <span className="ofr-pct">{o.percentSaved}% off{o.standardPrice === null ? ' (stated)' : ''}</span>}
          </p>
        )}
        <SavingLine offer={o} />

        <ul className="dsc-meta">
          {(o.town || o.venue) && (
            <li>
              <MapPin size={15} aria-hidden="true" />
              <span>
                {[o.venue, o.town].filter(Boolean).join(', ')}
                {dist && <span className="dsc-meta__soft"> · {dist}</span>}
              </span>
            </li>
          )}
          {o.eventStart && (
            <li>
              <CalendarClock size={15} aria-hidden="true" />
              <span className="dsc-meta__when">{dateRange(o.eventStart, o.eventEnd)}</span>
            </li>
          )}
          {useFrom && (
            <li>
              <CalendarClock size={15} aria-hidden="true" />
              <span>{useFrom}</span>
            </li>
          )}
          {o.ballotClosesOn && (
            <li className={clsx(endsLabel(o.ballotClosesOn).urgent && 'dsc-meta__urgent')}>
              <Ticket size={15} aria-hidden="true" />
              <span>Ballot closes {dateRange(o.ballotClosesOn, null)}</span>
            </li>
          )}
          {o.releaseAt && (
            <li>
              <Clock size={15} aria-hidden="true" />
              <span>On sale {releaseLabel(o.releaseAt)}</span>
            </li>
          )}
          {ends && !o.ballotClosesOn && (
            <li className={clsx(ends.urgent && 'dsc-meta__urgent')}>
              <Clock size={15} aria-hidden="true" />
              <span>{ends.label}</span>
            </li>
          )}
        </ul>
      </div>
      <div className="dsc-card__actions ofr-card__actions">
        <button type="button" className="h-btn h-btn--secondary h-btn--md" onClick={() => { tap(o.kinds); onOpen(o); }}>
          <span>Details</span>
        </button>
        {canMark && !o.saved && (
          <IconButton label={o.hidden ? 'Show again' : 'Not interested'} onClick={() => actions.mark.mutate({ id: o.id, hidden: !o.hidden })}>
            <EyeOff size={18} />
          </IconButton>
        )}
      </div>
    </Card>
  );
}
