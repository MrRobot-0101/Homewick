import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ExternalLink, Plus, ThumbsUp } from 'lucide-react';
import type { MoneyCommitment } from '@homewick/shared';
import { AvatarStack, Button, Card, EmptyState, SectionTitle, toast, toastError } from '../../ui';
import { useMarkReviewed, useSubscriptions } from './api';
import { costPath, dayLabel, daysUntil, dueLabel, gbp, gbp0, longDate, priceEach } from './format';
import { PaymentEditor, type PaymentTarget } from './PaymentEditor';
import { Loaded, MoneyPage, NoBankNote, Pill, Stat, ChangeButton } from './parts';
import { safeHref } from '../../lib/safeLink';

function SubscriptionCard({ c }: { c: MoneyCommitment }) {
  const reviewed = useMarkReviewed();
  const trialSoon = c.trialEnds !== null && daysUntil(c.trialEnds) >= 0;
  return (
    <Card className="money-sub">
      <Link to={costPath(c.ref)} className="money-sub__main">
        <span className="money-sub__title">
          <strong>{c.label}</strong>
          <span className="tabular">
            <strong>{gbp(c.monthly)}</strong> a month
          </span>
        </span>
        <span className="money-sub__meta">
          {c.frequency === 'yearly' ? `${gbp(c.amount)} a year` : `${c.frequency !== 'monthly' ? `${priceEach(c.amount, c.frequency)} · ` : ''}${gbp0(c.yearly)} a year`}
          {c.nextDue ? ` · next ${dayLabel(c.nextDue)}` : ''}
          {c.kind !== 'payment' ? ` · from ${c.sourceLabel}` : ''}
        </span>
        <span className="money-row__tags">
          {c.startsOn && <Pill tone="info">Starts {dayLabel(c.startsOn)}</Pill>}
          {trialSoon && <Pill tone="warning">Free trial ends {dueLabel(c.trialEnds!)}</Pill>}
          {c.reviewDue && <Pill tone="warning">Still worth it?</Pill>}
          {c.rises.length > 0 && <Pill tone="warning">Price change coming</Pill>}
          {c.noticeBy && daysUntil(c.noticeBy) >= 0 && daysUntil(c.noticeBy) <= 60 && <Pill tone="info">Give notice by {dayLabel(c.noticeBy)}</Pill>}
        </span>
      </Link>
      <div className="money-sub__foot">
        <span className="money-sub__who">
          {c.memberIds.length > 0 ? (
            <>
              <AvatarStack memberIds={c.memberIds} size={26} />
              <span>{c.memberIds.length === 1 ? 'uses it' : 'use it'}</span>
            </>
          ) : (
            <span>Nobody named yet</span>
          )}
        </span>
        <span className="money-sub__checked">{c.lastReviewed ? `Checked ${dueLabel(c.lastReviewed)}` : 'Never checked'}</span>
      </div>
      {c.reviewDue && (
        <p className="money-callout">
          Not checked for over a year ({gbp0(c.yearly)} a year). Still used?
        </p>
      )}
      <div className="money-actions">
        <Button
          size="sm"
          variant={c.reviewDue ? 'primary' : 'secondary'}
          icon={<ThumbsUp size={16} />}
          loading={reviewed.isPending}
          onClick={() => reviewed.mutate(c.ref, { onSuccess: () => toast('Noted', 'success'), onError: toastError })}
        >
          Still worth it
        </Button>
        {c.cancelUrl && (
          <a href={safeHref(c.cancelUrl)} target="_blank" rel="noopener noreferrer" className="h-btn h-btn--ghost h-btn--sm">
            Where to cancel <ExternalLink size={15} aria-hidden />
          </a>
        )}
      </div>
    </Card>
  );
}

/** /money/subscriptions — every subscription in one place, with a nudge to look at the old ones. */
export function SubscriptionsPage() {
  const query = useSubscriptions();
  const [payment, setPayment] = useState<PaymentTarget | null>(null);
  const add = () => setPayment({ kind: 'subscription' });

  return (
    <MoneyPage
      actions={
        <ChangeButton variant="primary" icon={<Plus size={18} />} onClick={add}>
          Add a subscription
        </ChangeButton>
      }
    >
      <Loaded query={query} what="your subscriptions">
        {(v) => {
          if (v.items.length === 0) {
            return (
              <EmptyState
                icon="📺"
                title="No subscriptions yet"
                action={
                  <ChangeButton variant="primary" icon={<Plus size={18} />} onClick={add}>
                    Add a subscription
                  </ChangeButton>
                }
              />
            );
          }
          const due = v.items.filter((c) => c.reviewDue || (c.trialEnds !== null && daysUntil(c.trialEnds) >= 0));
          const rest = v.items.filter((c) => !due.includes(c));
          const oldest = v.items.filter((c) => c.lastReviewed).sort((a, b) => a.lastReviewed!.localeCompare(b.lastReviewed!))[0];
          return (
            <>
              <Card>
                <div className="money-stats">
                  <Stat label="Each month" value={gbp(v.monthlyTotal)} note={v.items.length === 1 ? '1 subscription' : `${v.items.length} subscriptions`} />
                  <Stat label="Each year" value={gbp0(v.yearlyTotal)} />
                  <Stat
                    label="Worth a second look"
                    value={String(v.reviewDue)}
                    note={v.reviewDue > 0 ? 'not checked for a year' : oldest ? `oldest check: ${longDate(oldest.lastReviewed!)}` : 'all checked recently'}
                  />
                </div>
                {v.trials && v.trials.count > 0 && (
                  <p className="money-quiet">
                    {v.trials.count === 1 ? 'One free trial is' : `${v.trials.count} free trials are`} not counted yet. If kept, {v.trials.count === 1 ? 'it adds' : 'they add'}{' '}
                    <strong className="tabular">{gbp(v.trials.monthlyAfter)}</strong> a month once the trial ends.
                  </p>
                )}
                {v.notStarted && v.notStarted.count > 0 && (
                  <p className="money-quiet">
                    {v.notStarted.count === 1 ? 'One has' : `${v.notStarted.count} have`} not started yet, so {v.notStarted.count === 1 ? 'it is' : 'they are'} not counted. Then{' '}
                    <strong className="tabular">{gbp(v.notStarted.monthlyAfter)}</strong> a month more.
                  </p>
                )}
              </Card>
              {due.length > 0 && (
                <section aria-label="Needs a look">
                  <SectionTitle>Needs a look</SectionTitle>
                  <div className="money-subs">
                    {due.map((c) => (
                      <SubscriptionCard key={c.ref} c={c} />
                    ))}
                  </div>
                </section>
              )}
              {rest.length > 0 && (
                <section aria-label="All subscriptions">
                  {due.length > 0 && <SectionTitle>Everything else</SectionTitle>}
                  <div className="money-subs">
                    {rest.map((c) => (
                      <SubscriptionCard key={c.ref} c={c} />
                    ))}
                  </div>
                </section>
              )}
              <NoBankNote />
            </>
          );
        }}
      </Loaded>
      <PaymentEditor target={payment} onClose={() => setPayment(null)} />
    </MoneyPage>
  );
}
