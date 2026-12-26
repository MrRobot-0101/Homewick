import { useState, type FormEvent } from 'react';
import { CalendarClock, Clock, Copy, ExternalLink, Info, KeyRound, MapPin, Ticket, Trash2 } from 'lucide-react';
import type { Offer } from '@homewick/shared';
import { useAuth } from '../../../lib/auth';
import { useSettings } from '../../../lib/hooks';
import { Button, Field, Modal, TextInput, confirmDialog, toast } from '../../../ui';
import { safeUrl } from '../format';
import { KIND_LABELS, useOfferActions } from './data';
import { checkedLabel, dateRange, dayYear, distanceText, endsLabel, formatMoney, priceText, releaseLabel, wasLabel } from './format';
import { MembershipBadge, SavingLine, VerificationBadge } from './OfferCard';
import { parseTypedNumber } from '../../../lib/typedNumber';

/** Keywords that pick this offer out from its title/venue ("sandcastle waterpark"). */
function suggestKeywords(o: Offer): string {
  const base = o.venue || o.title.split(/[|:–-]/)[0] || o.title;
  return base
    .toLowerCase()
    .replace(/[^a-z0-9' ]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 3 && !['with', 'from', 'tickets', 'ticket', 'entry', 'offer', 'discount', 'blue', 'light', 'card'].includes(w))
    .slice(0, 2)
    .join(', ');
}

function PriceCheckForm({ offer: o, onDone }: { offer: Offer; onDone: () => void }) {
  const actions = useOfferActions();
  const [label, setLabel] = useState(`${o.venue || o.title}: standard price`);
  const [keywords, setKeywords] = useState(suggestKeywords(o));
  const [price, setPrice] = useState('');
  const [url, setUrl] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const n = parseTypedNumber(price) ?? Number.NaN;
    const words = keywords.split(',').map((w) => w.trim()).filter((w) => w.length >= 2);
    if (!(n >= 0) || !price.trim()) return toast('Enter the standard price', 'error');
    if (!words.length) return toast('Add a word or two that names the place', 'error');
    actions.addPrice.mutate(
      { label, keywords: words, price: n, url: url.trim() || undefined, origin: url.trim() ? 'link' : 'household' },
      {
        onSuccess: () => {
          toast('Standard price saved', 'success');
          onDone();
        },
      },
    );
  };
  return (
    <form className="ofr-form ofr-pricecheck" onSubmit={submit}>
      <Field label="What the price is for">
        <TextInput value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} required />
      </Field>
      <div className="ofr-form__row">
        <Field label="Standard price per person (£)">
          <TextInput inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="25.00" required />
        </Field>
        <Field label="Words that name it" hint="Comma-separated. All must match.">
          <TextInput value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="sandcastle" />
        </Field>
      </div>
      <Field label="Where you found it (optional)">
        <TextInput type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" />
      </Field>
      <div className="ofr-form__actions">
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={actions.addPrice.isPending}>
          Save standard price
        </Button>
      </div>
    </form>
  );
}

export function OfferSheet({ offer: o, onClose }: { offer: Offer | null; onClose: () => void }) {
  const { isAdult } = useAuth();
  const actions = useOfferActions();
  const units = useSettings()?.units;
  const [pricing, setPricing] = useState(false);
  if (!o) return <Modal open={false} onClose={onClose}>{null}</Modal>;
  const url = safeUrl(o.url);
  const price = priceText(o);
  const dist = distanceText(o, units);

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(o.code ?? '');
      toast('Code copied', 'success');
    } catch {
      toast('Could not copy: select the code instead', 'error');
    }
  };

  const remove = async () => {
    if (!(await confirmDialog({ title: 'Delete this offer?', body: 'It goes to Recently deleted (its code is not kept).', confirmLabel: 'Delete', danger: true }))) return;
    actions.remove.mutate(o.id, { onSuccess: onClose });
  };

  return (
    <Modal
      open
      onClose={() => {
        setPricing(false);
        onClose();
      }}
      title={o.title}
      size="lg"
      footer={
        <div className="ofr-sheet__footer">
          {isAdult && o.origin !== 'source' && (
            <Button variant="ghost" icon={<Trash2 size={16} />} onClick={remove}>
              Delete
            </Button>
          )}
          {url && (
            <a className="h-btn h-btn--primary h-btn--md" href={url} target="_blank" rel="noopener noreferrer">
              <span>Open the offer</span>
              <ExternalLink size={14} aria-hidden="true" />
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          )}
        </div>
      }
    >
      <div className="ofr-sheet">
        <div className="ofr-badges">
          <MembershipBadge offer={o} />
          <VerificationBadge offer={o} />
          {o.kinds.map((k) => (
            <span key={k} className="ofr-badge ofr-badge--muted">
              {KIND_LABELS[k]}
            </span>
          ))}
        </div>

        {(price || o.standardPrice !== null) && (
          <div className="ofr-sheet__price">
            {price && <strong className="dsc-price__now tabular">{price}</strong>}
            {o.standardPrice !== null && (
              <span className="muted">
                {wasLabel(o)}: {formatMoney(o.standardPrice, o.currency)}
              </span>
            )}
            {o.totalForTwo !== null && !o.free && <span className="muted">About {formatMoney(o.totalForTwo, o.currency)} for two</span>}
          </div>
        )}
        <SavingLine offer={o} />
        {isAdult && o.saving.status !== 'confirmed' && !o.free && o.discountedPrice !== null && !pricing && (
          <Button size="sm" variant="secondary" onClick={() => setPricing(true)}>
            I’ve checked the standard price
          </Button>
        )}
        {pricing && <PriceCheckForm offer={o} onDone={() => setPricing(false)} />}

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
          {o.ballotClosesOn && (
            <li>
              <Ticket size={15} aria-hidden="true" />
              <span>Ballot closes {dateRange(o.ballotClosesOn, null)}</span>
            </li>
          )}
          {o.releaseAt && (
            <li>
              <Clock size={15} aria-hidden="true" />
              <span>Tickets on sale {releaseLabel(o.releaseAt)}</span>
            </li>
          )}
          {o.expiresOn && (
            <li>
              <Clock size={15} aria-hidden="true" />
              <span>{endsLabel(o.expiresOn).label}</span>
            </li>
          )}
          {o.bookFrom && (
            <li>
              <Info size={15} aria-hidden="true" />
              <span>Use from {dayYear(o.bookFrom)}</span>
            </li>
          )}
          {o.bookUntil && (
            <li>
              <Info size={15} aria-hidden="true" />
              <span>Use by {dayYear(o.bookUntil)}</span>
            </li>
          )}
        </ul>

        {o.description && <p className="ofr-sheet__text">{o.description}</p>}
        {o.restrictions && (
          <div className="ofr-sheet__terms">
            <h4>Terms and restrictions</h4>
            <p>{o.restrictions}</p>
          </div>
        )}

        {o.code && (
          <div className="ofr-code" aria-label="Member code">
            <KeyRound size={18} aria-hidden="true" />
            <div>
              <span className="ofr-code__label">Member code (grown-ups only, never in feeds)</span>
              <code className="ofr-code__value">{o.code}</code>
            </div>
            <Button size="sm" variant="ghost" icon={<Copy size={16} />} onClick={copyCode}>
              Copy
            </Button>
          </div>
        )}

        <p className="muted ofr-small">
          {o.origin === 'source'
            ? `From ${o.sourceLabel}${o.lastVerifiedAt ? `, last read ${checkedLabel(o.lastVerifiedAt)}` : ''}.`
            : `${o.sourceLabel}${o.verifiedByName ? `, checked by ${o.verifiedByName}` : ''}.`}{' '}
          Book directly with the provider.
        </p>

        {isAdult && o.verification === 'needs-checking' && (
          <div className="ofr-confirm">
            <p className="ofr-small">Checked the details against the offer itself?</p>
            <Button variant="primary" size="sm" loading={actions.confirm.isPending} onClick={() => actions.confirm.mutate(o.id, { onSuccess: () => toast('Marked as checked', 'success') })}>
              Mark as checked
            </Button>
          </div>
        )}
      </div>
    </Modal>
  );
}
