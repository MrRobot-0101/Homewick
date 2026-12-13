import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { ChevronRight, Zap } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { useEntitled } from '../../lib/licence';
import { Card } from '../../ui';
import { useEnergyComparison, useRenewals } from './api';
import { dueLabel, pounds } from './format';
import { stagePill } from './kinds';
import { KindIcon, Pill } from './parts';
import './renewals.css';

const MAX_ITEMS = 3;

/**
 * Today-page card: the renewals that want attention now (overdue, due soon or
 * in their shop-around window) and a line about energy when it is worth a
 * look. Grown-ups only; renders nothing when all is quiet, while loading, or
 * if this part of Homewick cannot be reached.
 */
export function RenewalsCard() {
  const { isAdult } = useAuth();
  const renewals = useRenewals(isAdult);
  const entitled = useEntitled('renewals.advanced');
  // Tariff checks are part of Plus: only asked for when the household has them.
  const energy = useEnergyComparison(isAdult && entitled);
  if (!isAdult) return null;

  const wanting = (renewals.data ?? []).filter((r) => !r.archived && r.stage !== 'ok');
  const items = wanting.slice(0, MAX_ITEMS);
  const comparison = energy.data;
  const energyLine =
    comparison?.available && comparison.verdict !== 'stay'
      ? comparison.verdict === 'switch'
        ? (() => {
            const best = comparison.references.filter((r) => r.source !== 'price-cap').sort((a, b) => b.saving - a.saving)[0];
            return best && best.saving >= 1 ? `You could save about ${pounds(best.saving)} a year` : 'A cheaper tariff may be on offer';
          })()
        : 'Worth checking what else is on offer'
      : null;

  if (items.length === 0 && !energyLine) return null;

  return (
    <Card className="rnw-today">
      <header className="rnw-today__head">
        <div className="rnw-today__titles">
          <h2>Renewals</h2>
          {wanting.length > 0 && <span>{wanting.length === 1 ? '1 needs attention' : `${wanting.length} need attention`}</span>}
        </div>
        <Link to="/renewals" className="rnw-today__all">
          All renewals
          <ChevronRight size={16} aria-hidden />
        </Link>
      </header>
      <ul className="rnw-today__list">
        {items.map((r) => {
          const pill = stagePill(r.kind, r.stage, false, r.autoRenews);
          return (
            <li key={r.id}>
              <Link to={`/renewals/${r.id}`} className={clsx('rnw-today__item', `rnw-today__item--${r.stage}`)}>
                <KindIcon kind={r.kind} size="sm" />
                <span className="rnw-today__text">
                  <strong>{r.title}</strong>
                  <span>
                    {r.daysLeft < 0 ? `Was due ${dueLabel(r.daysLeft)}` : `Due ${dueLabel(r.daysLeft)}`}
                    {r.provider ? ` · ${r.provider}` : ''}
                  </span>
                </span>
                <Pill tone={pill.tone}>{pill.label}</Pill>
              </Link>
            </li>
          );
        })}
        {energyLine && (
          <li>
            <Link to="/renewals/energy" className="rnw-today__item rnw-today__item--energy">
              <span className="rnw-icon rnw-icon--sm rnw-today__zap" aria-hidden>
                <Zap size={18} />
              </span>
              <span className="rnw-today__text">
                <strong>Energy check</strong>
                <span>{energyLine}</span>
              </span>
              <ChevronRight size={18} aria-hidden className="rnw-today__go" />
            </Link>
          </li>
        )}
      </ul>
    </Card>
  );
}
