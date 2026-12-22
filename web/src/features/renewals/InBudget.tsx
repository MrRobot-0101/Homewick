import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, PiggyBank, Plus, TrendingUp } from 'lucide-react';
import type { RenewalView } from '@homewick/shared';
import { useModuleEnabled } from '../../shell/areas';
import { PlusButton } from '../../lib/licence';
import { SectionTitle } from '../../ui';
import { useCategories, useCommitment } from '../money/api';
import { costPath, gbp, longDate } from '../money/format';
import { PaymentEditor, type PaymentTarget } from '../money/PaymentEditor';
import { PriceChangeSheet, type PriceChangeTarget } from '../money/PriceChangeSheet';

/**
 * Where a renewal sits in the household budget (the Money area): what it counts as each month,
 * any price change on the way, and the way to say it is really paid by a monthly direct debit so
 * it is only counted once. Shows nothing when Money is switched off.
 */
export function InBudget({ renewal }: { renewal: RenewalView }) {
  const moneyOn = useModuleEnabled()('money');
  const counted = !renewal.archived && renewal.price !== null && renewal.price > 0;
  const ref = `renewals:${renewal.id}`;
  const query = useCommitment(ref, moneyOn && counted);
  const categories = useCategories(false).data;
  const [price, setPrice] = useState<PriceChangeTarget | null>(null);
  const [payment, setPayment] = useState<PaymentTarget | null>(null);

  if (!moneyOn) return null;
  const c = counted ? query.data : undefined;
  const category = c ? categories?.find((x) => x.id === c.category) : undefined;

  return (
    <section aria-label="In the household budget">
      <SectionTitle>In the household budget</SectionTitle>
      {!counted ? (
        <p className="rnw-quiet">
          {renewal.archived
            ? 'Archived, so not counted.'
            : 'Add a price to count it in the budget.'}
        </p>
      ) : !c ? (
        <p className="rnw-quiet">{query.isPending ? 'Checking the budget…' : 'Couldn’t check the budget.'}</p>
      ) : (
        <>
          <Link to={costPath(c.paidBy ? c.paidBy.ref : c.ref)} className="rnw-inline-link">
            <PiggyBank size={18} aria-hidden />
            <span>
              {c.paidBy ? (
                <>
                  <strong>Paid by “{c.paidBy.label}”</strong>
                  <span>Counted once, as that payment</span>
                </>
              ) : c.duplicateOf ? (
                <>
                  <strong>Counted once, also in {c.duplicateOf.sourceLabel}</strong>
                  <span>Same bill as “{c.duplicateOf.label}”, which is counted</span>
                </>
              ) : c.ignored ? (
                <>
                  <strong>Not counted in the budget</strong>
                  <span>Left out in Money</span>
                </>
              ) : (
                <>
                  <strong>
                    {c.frequency === 'one-off' ? `${gbp(c.amount)}, counted when it is due` : `${gbp(c.monthly)} a month in the budget`}
                  </strong>
                  <span>
                    {category ? `${category.emoji} ${category.name}` : 'Money'}
                    {c.frequency !== 'one-off' && c.frequency !== 'monthly' ? ` · ${gbp(c.yearly)} a year` : ''}
                  </span>
                </>
              )}
            </span>
            <ChevronRight size={18} aria-hidden style={{ marginLeft: 'auto' }} />
          </Link>
          {c.rises.map((rise) => (
            <p key={rise.id} className="rnw-tip">
              <strong>
                Price changes to {gbp(rise.newAmount)} {c.priceUnit}
              </strong>{' '}
              on {longDate(rise.effectiveDate)}
              {rise.difference ? `, ${rise.difference > 0 ? 'up' : 'down'} ${gbp(Math.abs(rise.difference))}` : ''}.
            </p>
          ))}
          <div className="rnw-hero__actions">
            {c.trackable && (
              <PlusButton feature="money.budget" icon={<TrendingUp size={18} />} onClick={() => setPrice({ ref: c.ref, label: c.label, price: c.price, unit: c.priceUnit, frequency: c.frequency })}>
                Price is changing
              </PlusButton>
            )}
            {!c.paidBy && (
              <PlusButton feature="money.budget" variant="ghost" icon={<Plus size={18} />} onClick={() => setPayment({ linked: { module: 'renewals', id: renewal.id }, name: renewal.title, category: c.category })}>
                Paid monthly? Add the payment
              </PlusButton>
            )}
          </div>
        </>
      )}
      <PriceChangeSheet target={price} onClose={() => setPrice(null)} />
      <PaymentEditor target={payment} onClose={() => setPayment(null)} />
    </section>
  );
}
