import { Link } from 'react-router-dom';
import { TriangleAlert } from 'lucide-react';
import clsx from 'clsx';
import { dayName, pounds, useMoneySummary, wholePounds } from './areas';
import { HomeCard } from './parts';

const MAX_PAYMENTS = 3;

/**
 * Money at a glance, for adults who have switched it on: what is left to spend this month
 * and the next few payments on their way out. The server refuses everyone else.
 */
export function MoneyCard({ now }: { now: Date }) {
  const s = useMoneySummary();
  if (!s || !s.setUp) return null;

  const payments = (Array.isArray(s.nextPayments) ? s.nextPayments : []).slice(0, MAX_PAYMENTS);
  const warning = (Array.isArray(s.alerts) ? s.alerts : []).find((a) => a.severity === 'warning');
  const over = s.left < 0;

  return (
    <HomeCard title="Money" link={{ to: '/money', label: 'Money' }} className="home-money">
      <p className={clsx('home-figure', over && 'is-over')}>
        <strong>{wholePounds(Math.abs(s.left))}</strong>
        <span>{over ? 'more than came in this month' : 'left to spend this month'}</span>
      </p>

      {warning && (
        <Link to={warning.url} className="home-attn home-attn--soon">
          <span className="home-attn__icon" aria-hidden>
            <TriangleAlert size={18} />
          </span>
          <span className="home-attn__text">
            <strong>{warning.title}</strong>
            {warning.detail && <span>{warning.detail}</span>}
          </span>
        </Link>
      )}

      {payments.length > 0 && (
        <ul className="home-pay">
          {payments.map((p) => (
            <li key={`${p.ref}:${p.date}`}>
              <Link to={p.url} className="home-pay__row">
                <span className="home-pay__label">{p.label}</span>
                <span className="home-pay__when">{dayName(p.date, now)}</span>
                <span className="home-pay__amount">
                  {p.estimated && '~'}
                  {pounds(p.amount)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {s.next7 && s.next7.count > 0 && (
        <p className="home-money__week">
          {wholePounds(s.next7.total)} going out in the next 7 days ({s.next7.count} {s.next7.count === 1 ? 'payment' : 'payments'})
        </p>
      )}
    </HomeCard>
  );
}
