import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import clsx from 'clsx';
import { ChevronLeft, ChevronRight, ExternalLink, Pencil, ThumbsUp, Trash2, TrendingDown, TrendingUp } from 'lucide-react';
import type { MoneyCommitmentDetail, MoneyCommitmentPrefsInput, MoneyPriceChange } from '@hearth/shared';
import { ApiRequestError } from '../../lib/api';
import { useMemberMap } from '../../lib/hooks';
import { Button, Card, EmptyState, Field, IconButton, LoadingBlock, SectionTitle, Switch, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { Attachments } from '../attachments/Attachments';
import { useCategories, useCommitment, useDeletePayment, useDeletePriceChange, useMarkReviewed, usePayment, useSavePayment, useSavePrefs } from './api';
import { costPath, dayLabel, dueLabel, frequencyEach, gbp, longDate, priceEach } from './format';
import { PaymentEditor, paymentKindLabel, type PaymentTarget } from './PaymentEditor';
import { PriceChangeSheet, type PriceChangeTarget } from './PriceChangeSheet';
import { KindPill, LoadError, MoneyPage, PersonName, Pill, Stat, Tile } from './parts';

const Back = () => (
  <Link to="/money/costs" className="money-back">
    <ChevronLeft size={18} aria-hidden /> Running costs
  </Link>
);

/** "£35 → £38 a month, up £3 (8.6%)". */
export function ChangeLine({ change, unit }: { change: MoneyPriceChange; unit: string }) {
  const up = (change.difference ?? 0) > 0;
  return (
    <span className="money-change">
      <span className={clsx('money-change__icon', up ? 'is-up' : 'is-down')} aria-hidden>
        {up ? <TrendingUp size={18} /> : <TrendingDown size={18} />}
      </span>
      <span className="money-row__main">
        <strong className="tabular">
          {change.oldAmount !== null ? `${gbp(change.oldAmount)} → ` : ''}
          {gbp(change.newAmount)} {unit}
        </strong>
        <span>
          {longDate(change.effectiveDate)}
          {change.upcoming ? ` · ${dueLabel(change.effectiveDate)}` : ''}
          {change.difference !== null && change.difference !== 0 ? ` · ${up ? 'up' : 'down'} ${gbp(Math.abs(change.difference))}` : ''}
          {change.percent !== null && change.difference ? ` (${Math.abs(change.percent)}%)` : ''}
          {change.source === 'renewed' ? ' · when it was renewed' : ''}
        </span>
        {change.note && <span>{change.note}</span>}
        {change.upcoming && change.yearlyImpact !== null && change.yearlyImpact !== 0 && (
          <span>
            That is {gbp(Math.abs(change.yearlyImpact))} {change.yearlyImpact > 0 ? 'more' : 'less'} over a year.
          </span>
        )}
      </span>
    </span>
  );
}

/** The extras Hearth keeps about a cost that lives in another part of the app. */
function PrefsCard({ c }: { c: MoneyCommitmentDetail }) {
  const save = useSavePrefs();
  const [notice, setNotice] = useState('');
  const [cancel, setCancel] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setNotice(c.noticeDays !== null ? String(c.noticeDays) : '');
    setCancel(c.cancelUrl ?? '');
  }, [c.noticeDays, c.cancelUrl]);

  const change = (input: Parameters<typeof save.mutate>[0]['input'], done?: string) =>
    save.mutate({ ref: c.ref, input }, { onSuccess: () => done && toast(done, 'success'), onError: toastError });
  const saveExtras = () => {
    const days = notice.trim() === '' ? null : Number(notice);
    if (days !== null && (!Number.isInteger(days) || days < 0 || days > 366)) return setError('Type a number of days, like 30');
    const address = cancel.trim();
    if (address && !/^https?:\/\/\S+\.\S+/.test(address)) return setError('The link should start with https://');
    setError(null);
    change({ ...(c.kind === 'renewal' ? { noticeDays: days } : {}), cancelUrl: address || null }, 'Saved');
  };
  const dirty = notice !== (c.noticeDays !== null ? String(c.noticeDays) : '') || cancel !== (c.cancelUrl ?? '');

  return (
    <Card className="money-prefs">
      <Switch checked={c.essential} onChange={(v) => change({ essential: v })} label="Essential" description="Switch off for things that are nice to have and could go if money were tight." />
      <Switch
        checked={!c.ignored}
        onChange={(v) => change({ ignored: !v })}
        label="Count this in the budget"
        description="Switch off if the same cost is already counted somewhere else, so it is not added twice."
      />
      {(c.kind === 'renewal' || c.subscription) && (
        <div className="money-form">
          <div className="money-form__row">
            {c.kind === 'renewal' && (
              <Field label="Notice period" hint="Days of notice needed before it ends">
                <TextInput inputMode="numeric" value={notice} onChange={(e) => setNotice(e.target.value)} placeholder="30" />
              </Field>
            )}
            <Field label="Where to cancel" hint="A link to the cancel or account page">
              <TextInput type="url" value={cancel} onChange={(e) => setCancel(e.target.value)} placeholder="https://" />
            </Field>
          </div>
          {error && <p className="money-error">{error}</p>}
          {dirty && (
            <div className="money-actions">
              <Button variant="primary" size="sm" onClick={saveExtras} loading={save.isPending}>
                Save
              </Button>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

/**
 * How this cost is counted when the same thing is recorded somewhere else too: counted once (and
 * where the other copy is), a look-alike to decide about, or a breakdown line inside another cost.
 */
function CountingNotes({ c }: { c: MoneyCommitmentDetail }) {
  const save = useSavePrefs();
  const change = (input: MoneyCommitmentPrefsInput, done: string) => save.mutate({ ref: c.ref, input }, { onSuccess: () => toast(done, 'success'), onError: toastError });
  return (
    <>
      {c.duplicateOf && (
        <div className="money-callout">
          <p>
            <strong>Counted once — also in {c.duplicateOf.sourceLabel}.</strong> This looks like the same bill as{' '}
            <Link to={costPath(c.duplicateOf.ref)}>“{c.duplicateOf.label}”</Link>, which is counted, so this one is left out of every total.
          </p>
          <Switch checked={false} onChange={(v) => v && change({ separate: true, sameAs: null }, 'Both are counted now')} label="These are two different bills" description="Count both." />
        </div>
      )}
      {!c.duplicateOf && c.separate && (
        <div className="money-callout">
          <Switch checked onChange={(v) => !v && change({ separate: false }, 'Homewick will count them once if they match')} label="These are two different bills" description="You said this is not the same as a similar cost elsewhere, so both are counted." />
        </div>
      )}
      {c.alsoIn.length > 0 && (
        <p className="money-callout">
          <strong>Counted once.</strong> The same bill is also in{' '}
          {c.alsoIn.map((a, i) => (
            <span key={a.ref}>
              {i > 0 ? ' and ' : ''}
              {a.sourceLabel} (<Link to={costPath(a.ref)}>{a.label}</Link>)
            </span>
          ))}
          ; it is left out there so it is not added twice.
        </p>
      )}
      {c.lookalike && (
        <div className="money-callout money-callout--warning">
          <p>
            <strong>This looks like the same cost as “{c.lookalike.label}” in {c.lookalike.sourceLabel}.</strong> Both are counted at the moment. If they are one bill, count it once.
          </p>
          <div className="money-actions">
            <Button size="sm" variant="primary" disabled={save.isPending} onClick={() => change({ sameAs: c.lookalike!.ref }, 'Counted once')}>
              Count once
            </Button>
            <Button size="sm" variant="ghost" disabled={save.isPending} onClick={() => change({ separate: true }, 'Both are counted')}>
              They are different
            </Button>
          </div>
        </div>
      )}
      {c.partOf && (
        <Link to={costPath(c.partOf.ref)} className="money-callout money-callout--link">
          <span>
            <strong>Part of “{c.partOf.label}”.</strong> It is already inside that figure, so it is shown there as a breakdown and not counted by itself.
          </span>
          <ChevronRight size={18} aria-hidden />
        </Link>
      )}
      {c.parts.length > 0 && (
        <p className="money-callout">
          <strong>Of which:</strong>{' '}
          {c.parts.map((p, i) => (
            <span key={p.ref}>
              {i > 0 ? ', ' : ''}
              <Link to={costPath(p.ref)}>{p.label.toLowerCase()}</Link> about {p.frequency === 'one-off' ? gbp(p.amount) : `${gbp(p.monthly)} a month`}
            </span>
          ))}
          . Already included above, so not added on top.
        </p>
      )}
      {c.overdue && c.nextDue && (
        <p className="money-callout money-callout--warning">
          <strong>Its date has passed</strong> ({longDate(c.nextDue)}) and it is still to pay, so it is counted as due now.
        </p>
      )}
      {c.startsOn && (
        <p className="money-callout">
          <strong>Starts on {longDate(c.startsOn)}.</strong> Nothing is counted or reminded before the first payment.
        </p>
      )}
    </>
  );
}

/** /money/costs/:ref — one regular cost, wherever in Hearth it comes from. */
export function CostDetailPage() {
  const { ref: raw = '' } = useParams();
  const ref = decodeURIComponent(raw);
  const navigate = useNavigate();
  const members = useMemberMap();
  const query = useCommitment(ref);
  const categories = useCategories(true).data;
  const c = query.data;
  const payment = usePayment(c?.kind === 'payment' ? c.sourceId : null);
  const savePayment = useSavePayment();
  const removePayment = useDeletePayment();
  const removeChange = useDeletePriceChange();
  const reviewed = useMarkReviewed();
  const [editor, setEditor] = useState<PaymentTarget | null>(null);
  const [price, setPrice] = useState<PriceChangeTarget | null>(null);

  if (!c) {
    const missing = query.error instanceof ApiRequestError && query.error.status === 404;
    return (
      <MoneyPage nav={false}>
        <Back />
        {query.isPending ? (
          <LoadingBlock />
        ) : missing ? (
          <EmptyState icon="🧾" title="That cost isn't here any more" body="It may have been deleted, or the part of Homewick it came from has been switched off." action={<Button onClick={() => navigate('/money/costs')}>Back to running costs</Button>} />
        ) : (
          <LoadError what="this cost" error={query.error} onRetry={() => void query.refetch()} />
        )}
      </MoneyPage>
    );
  }

  const category = categories?.find((x) => x.id === c.category);
  const isPayment = c.kind === 'payment';
  const elsewhere = !isPayment && c.kind !== 'goal';
  const del = async () => {
    if (!c.sourceId) return;
    if (!(await confirmDialog({ title: `Delete ${c.label}?`, body: 'It is taken out of the budget, the forecast and the list of upcoming payments. This does not cancel anything with the company.', confirmLabel: 'Delete', danger: true }))) return;
    removePayment.mutate(c.sourceId, { onSuccess: () => toast('Deleted'), onError: toastError });
    navigate('/money/costs', { replace: true });
  };
  const dropChange = async (change: MoneyPriceChange) => {
    if (!(await confirmDialog({ title: 'Remove this price change?', body: change.upcoming ? 'The price stays as it is now.' : 'Only the note in the history is removed; the price now stays as it is.', confirmLabel: 'Remove', danger: true }))) return;
    removeChange.mutate(change.id, { onError: toastError });
  };

  const facts: { label: string; value: React.ReactNode }[] = [];
  if (category) facts.push({ label: 'Type', value: `${category.emoji} ${category.name}` });
  if (c.paymentKind) facts.push({ label: 'Paid by', value: c.account ? `${paymentKindLabel(c.paymentKind)} · ${c.account}` : paymentKindLabel(c.paymentKind) });
  if (c.nextDue) facts.push({ label: 'Next payment', value: `${dayLabel(c.nextDue)} (${dueLabel(c.nextDue)})` });
  if (c.trialEnds) facts.push({ label: 'Free trial ends', value: `${longDate(c.trialEnds)} (${dueLabel(c.trialEnds)})` });
  if (c.contractEnd && !(c.kind === 'renewal' && c.contractEnd === c.nextDue)) facts.push({ label: c.kind === 'renewal' ? 'Renewal date' : 'Contract ends', value: `${longDate(c.contractEnd)} (${dueLabel(c.contractEnd)})` });
  if (c.noticeBy) facts.push({ label: 'Give notice by', value: `${longDate(c.noticeBy)}${c.noticeDays ? ` — ${c.noticeDays} days’ notice` : ''}` });
  if (c.endsOn) facts.push({ label: 'Payments stop', value: longDate(c.endsOn) });
  if (c.subscription) facts.push({ label: 'Last checked', value: c.lastReviewed ? `${longDate(c.lastReviewed)} (${dueLabel(c.lastReviewed)})` : 'Not yet' });
  if (payment.data?.notes) facts.push({ label: 'Notes', value: payment.data.notes });

  return (
    <MoneyPage nav={false} title={null}>
      <Back />
      <Card className="money-costhero">
        <div className="money-costhero__head">
          <Tile size="lg">{category?.emoji ?? '💷'}</Tile>
          <div>
            <h1>{c.label}</h1>
            <div className="money-row__tags">
              <Pill tone="quiet">{isPayment ? paymentKindLabel(c.paymentKind) : c.sourceLabel}</Pill>
              <KindPill kind={c.costKind} overdue={c.overdue} />
              <Pill tone={c.essential ? 'info' : 'accent'}>{c.essential ? 'Essential' : 'Nice to have'}</Pill>
              {c.leftOut && <Pill tone="warning">{c.leftOut === 'duplicate' ? 'Counted once, elsewhere' : c.leftOut === 'part' ? 'Part of another cost' : c.leftOut === 'linked' ? 'Paid by a payment' : 'Not counted'}</Pill>}
              {c.reviewDue && <Pill tone="warning">Still worth it?</Pill>}
            </div>
          </div>
        </div>
        <div className="money-stats">
          <Stat label={c.frequency === 'one-off' ? 'One-off cost' : 'You pay'} value={gbp(c.amount)} note={c.frequency === 'one-off' ? undefined : frequencyEach(c.frequency)} />
          {c.frequency !== 'one-off' && c.frequency !== 'monthly' && <Stat label="Each month" value={gbp(c.monthly)} note="spread evenly" />}
          {c.frequency !== 'one-off' && (
            <Stat label="Each year" value={gbp(c.yearly)} note={c.rises.length > 0 && c.yearlyAfterRises !== c.yearly ? `${gbp(c.yearlyAfterRises)} after the price change` : undefined} />
          )}
        </div>
        {c.costKind === 'estimated' && <p className="money-quiet">This is Homewick’s best guess from what it knows. Real spending you log in the same category takes its place.</p>}
        {c.costKind === 'allowance' && <p className="money-quiet">This is a spending limit you set, not a bill. What you log as spent in the same category is counted instead of it — never on top.</p>}
        {c.costKind === 'planned' && <p className="money-quiet">Planned, not a bill yet: it could still change. It is counted in the month it is due.</p>}
        <div className="money-actions">
          {isPayment && (
            <Button variant="primary" icon={<Pencil size={18} />} disabled={!payment.data} onClick={() => payment.data && setEditor({ payment: payment.data })}>
              Edit
            </Button>
          )}
          {!isPayment && (
            <Link to={c.url} className="h-btn h-btn--secondary">
              {c.kind === 'goal' ? 'Open the savings goal' : `Open in ${c.sourceLabel}`} <ChevronRight size={16} aria-hidden />
            </Link>
          )}
          {c.trackable && (
            <Button icon={<TrendingUp size={18} />} onClick={() => setPrice({ ref: c.ref, label: c.label, price: c.price, unit: c.priceUnit, frequency: c.frequency })}>
              Price is changing
            </Button>
          )}
          {c.subscription && (
            <Button icon={<ThumbsUp size={18} />} loading={reviewed.isPending} onClick={() => reviewed.mutate(c.ref, { onSuccess: () => toast('Noted — Homewick will ask again in a year', 'success'), onError: toastError })}>
              Still worth it
            </Button>
          )}
          {c.cancelUrl && (
            <a href={c.cancelUrl} target="_blank" rel="noreferrer noopener" className="h-btn h-btn--ghost">
              Where to cancel <ExternalLink size={16} aria-hidden />
            </a>
          )}
        </div>
      </Card>

      {c.paidBy && (
        <Link to={costPath(c.paidBy.ref)} className="money-callout money-callout--link">
          <span>
            <strong>Counted once.</strong> Your payment “{c.paidBy.label}” ({priceEach(c.paidBy.amount, c.paidBy.frequency)}) pays for this, so only that payment is in the totals.
          </span>
          <ChevronRight size={18} aria-hidden />
        </Link>
      )}
      {c.linkedTo && !c.linkedTo.missing && (
        <Link to={c.linkedTo.url} className="money-callout money-callout--link">
          <span>
            <strong>This pays for “{c.linkedTo.label}”.</strong> The two are counted once, as this payment.
          </span>
          <ChevronRight size={18} aria-hidden />
        </Link>
      )}
      {c.linkedTo?.missing && (
        <p className="money-callout">
          <strong>This paid for something that is not there any more</strong> — it was deleted, or that part of Homewick is switched off. This payment is counted by itself.
        </p>
      )}
      <CountingNotes c={c} />

      <div className="money-grid">
        <div className="money-col">
          {facts.length > 0 && (
            <Card padded={false}>
              <dl className="money-facts">
                {facts.map((f) => (
                  <div key={f.label}>
                    <dt>{f.label}</dt>
                    <dd>{f.value}</dd>
                  </div>
                ))}
                {c.memberIds.length > 0 && (
                  <div>
                    <dt>Who it is for</dt>
                    <dd className="money-people">
                      {c.memberIds.map((id) => (
                        <PersonName key={id} member={members.get(id)} />
                      ))}
                    </dd>
                  </div>
                )}
              </dl>
            </Card>
          )}
          {isPayment && payment.data && (
            <Card>
              <Switch
                checked={payment.data.essential}
                onChange={(v) => savePayment.mutate({ id: payment.data!.id, input: { essential: v } }, { onError: toastError })}
                label="Essential"
                description="Switch off for things that are nice to have and could go if money were tight."
              />
            </Card>
          )}
          {elsewhere && <PrefsCard c={c} />}
          {isPayment && c.sourceId && (
            <Card>
              <Attachments ownerType="money.payment" ownerId={c.sourceId} title="Paperwork" labels={['Contract', 'Letter', 'Bill']} emptyHint="Keep the contract or the price-rise letter with the payment." />
            </Card>
          )}
        </div>

        <div className="money-col">
          <section aria-label="Price changes">
            <SectionTitle>Price changes</SectionTitle>
            {c.rises.length === 0 && c.history.length === 0 ? (
              <Card>
                <p className="money-quiet">
                  {c.paidBy
                    ? `Your payment “${c.paidBy.label}” is what leaves the account for this, so price changes are tracked on that payment.`
                    : c.trackable
                    ? 'None on record. When a letter says the price is going up, add it here: Homewick reminds you beforehand and uses the new price in the forecast from that date.'
                    : 'Price changes can be tracked for your regular payments and renewals. This figure comes straight from another part of Homewick.'}
                </p>
              </Card>
            ) : (
              <Card padded={false}>
                <ul className="money-rows money-rows--padded">
                  {c.rises.map((r) => (
                    <li key={r.id} className="money-row money-row--upcoming">
                      <ChangeLine change={r} unit={c.priceUnit} />
                      <IconButton label="Remove this price change" size="sm" onClick={() => void dropChange(r)}>
                        <Trash2 size={16} />
                      </IconButton>
                    </li>
                  ))}
                  {c.history.map((r) => (
                    <li key={r.id} className="money-row">
                      <ChangeLine change={r} unit={c.priceUnit} />
                      {r.source === 'tracked' && (
                        <IconButton label="Remove from the history" size="sm" onClick={() => void dropChange(r)}>
                          <Trash2 size={16} />
                        </IconButton>
                      )}
                    </li>
                  ))}
                </ul>
              </Card>
            )}
          </section>
        </div>
      </div>

      {isPayment && (
        <div className="money-danger">
          <Button variant="ghost" icon={<Trash2 size={18} />} className="money-danger__delete" onClick={() => void del()}>
            Delete this payment
          </Button>
        </div>
      )}

      <PaymentEditor target={editor} onClose={() => setEditor(null)} />
      <PriceChangeSheet target={price} onClose={() => setPrice(null)} />
    </MoneyPage>
  );
}
