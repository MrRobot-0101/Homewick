import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, PiggyBank, Plus, TrendingUp } from 'lucide-react';
import type { RenewalView } from '@hearth/shared';
import { useModuleEnabled } from '../../shell/areas';
import { Button, SectionTitle } from '../../ui';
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
            ? 'Archived renewals are not counted in Money.'
            : 'Note what this costs (Edit, above) and Homewick counts it in the monthly budget and the forecast for the year.'}
        </p>
      ) : !c ? (
        <p className="rnw-quiet">{query.isPending ? 'Checking the budget…' : 'Homewick could not check the budget just now.'}</p>
      ) : (
        <>
          <Link to={costPath(c.paidBy ? c.paidBy.ref : c.ref)} className="rnw-inline-link">
            <PiggyBank size={18} aria-hidden />
            <span>
              {c.paidBy ? (
                <>
                  <strong>Paid by “{c.paidBy.label}”</strong>
                  <span>Counted once in Money, as that payment — a price change goes on that payment</span>
                </>
              ) : c.duplicateOf ? (
                <>
                  <strong>Counted once — also in {c.duplicateOf.sourceLabel}</strong>
                  <span>The same bill as “{c.duplicateOf.label}”, which is the one counted</span>
                </>
              ) : c.ignored ? (
                <>
                  <strong>Not counted in the budget</strong>
                  <span>You asked Money to leave this one out</span>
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
              {rise.difference ? ` — ${rise.difference > 0 ? 'up' : 'down'} ${gbp(Math.abs(rise.difference))}` : ''}.
            </p>
          ))}
          <div className="rnw-hero__actions">
            {c.trackable && (
              <Button icon={<TrendingUp size={18} />} onClick={() => setPrice({ ref: c.ref, label: c.label, price: c.price, unit: c.priceUnit, frequency: c.frequency })}>
                Price is changing
              </Button>
            )}
            {!c.paidBy && (
              <Button variant="ghost" icon={<Plus size={18} />} onClick={() => setPayment({ linked: { module: 'renewals', id: renewal.id }, name: renewal.title, category: c.category })}>
                Paid monthly? Add the payment
              </Button>
            )}
          </div>
        </>
      )}
      <PriceChangeSheet target={price} onClose={() => setPrice(null)} />
      <PaymentEditor target={payment} onClose={() => setPayment(null)} />
    </section>
  );
}
