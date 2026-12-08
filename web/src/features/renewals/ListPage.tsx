import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { ChevronRight, Plus, Zap } from 'lucide-react';
import type { EnergyComparison, RenewalView } from '@hearth/shared';
import { useModuleEnabled } from '../../shell/areas';
import { Button, EmptyState, LoadingBlock, Page, SectionTitle, toast, toastError } from '../../ui';
import { useEnergyComparison, useRenewals, useUpdateRenewal } from './api';
import { CompareSheet } from './CompareSheet';
import { pounds, useToday, yearlyCost } from './format';
import { KINDS } from './kinds';
import { LoadError, Pill } from './parts';
import { RenewalCard } from './RenewalCard';
import { RenewalEditor, type EditorTarget } from './RenewalEditor';
import { RenewedSheet } from './RenewedSheet';

interface Group {
  key: string;
  title: string;
  hint?: string;
  items: RenewalView[];
}

function groupRenewals(active: RenewalView[], thisYear: string): Group[] {
  const attention = active.filter((r) => r.stage !== 'ok');
  const later = active.filter((r) => r.stage === 'ok' && r.renewalDate.slice(0, 4) <= thisYear);
  const beyond = active.filter((r) => r.stage === 'ok' && r.renewalDate.slice(0, 4) > thisYear);
  return [
    { key: 'attention', title: 'Needs attention', hint: 'Overdue, due soon, or at the point where looking around pays off.', items: attention },
    { key: 'later', title: 'Later this year', items: later },
    { key: 'beyond', title: 'Next year and beyond', items: beyond },
  ].filter((g) => g.items.length > 0);
}

/** The entry card for the Energy check page, with the current verdict when there is one. */
function EnergyEntry({ comparison }: { comparison: EnergyComparison | undefined }) {
  let line = 'See how your gas and electricity tariff compares with the price cap.';
  let pill: { tone: 'accent' | 'warning' | 'good'; label: string } | null = null;
  if (comparison?.available && comparison.currentAnnualCost !== null) {
    const cost = `About ${pounds(comparison.currentAnnualCost)} a year`;
    if (comparison.verdict === 'switch') {
      pill = { tone: 'accent', label: 'You could save' };
      line = `${cost}. One of the reference tariffs looks clearly cheaper.`;
    } else if (comparison.verdict === 'check') {
      pill = { tone: 'warning', label: 'Worth checking' };
      line = `${cost}. It is worth a look at what else is on offer.`;
    } else {
      pill = { tone: 'good', label: 'Looks fine' };
      line = `${cost}. Nothing Homewick can see clearly beats it.`;
    }
  } else if (comparison && !comparison.available) {
    line = 'Add your tariff from a bill to see how it compares with the price cap.';
  }
  return (
    <Link to="/renewals/energy" className={clsx('rnw-energy-entry', pill && `rnw-energy-entry--${pill.tone}`)}>
      <span className="rnw-energy-entry__icon" aria-hidden>
        <Zap size={22} />
      </span>
      <span className="rnw-energy-entry__text">
        <span className="rnw-energy-entry__title">
          <strong>Energy check</strong>
          {pill && <Pill tone={pill.tone}>{pill.label}</Pill>}
        </span>
        <span>{line}</span>
      </span>
      <ChevronRight size={20} aria-hidden className="rnw-energy-entry__go" />
    </Link>
  );
}

const STARTERS = KINDS.filter((k) => ['car-insurance', 'home-insurance', 'energy', 'mot', 'broadband'].includes(k.kind));

/** /renewals — everything coming up, soonest first. */
export function ListPage() {
  const today = useToday();
  const moneyOn = useModuleEnabled()('money');
  const query = useRenewals();
  const comparison = useEnergyComparison();
  const update = useUpdateRenewal();
  const [editor, setEditor] = useState<EditorTarget | null>(null);
  const [comparing, setComparing] = useState<RenewalView | null>(null);
  const [renewing, setRenewing] = useState<RenewalView | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  const all = query.data;
  const active = useMemo(() => (all ?? []).filter((r) => !r.archived), [all]);
  const archived = useMemo(() => (all ?? []).filter((r) => r.archived).sort((a, b) => b.renewalDate.localeCompare(a.renewalDate)), [all]);
  const groups = useMemo(() => groupRenewals(active, today.slice(0, 4)), [active, today]);

  const summary = useMemo(() => {
    const costs = active.map(yearlyCost).filter((c): c is number => c !== null);
    return { total: costs.reduce((sum, c) => sum + c, 0), priced: costs.length, count: active.length };
  }, [active]);

  const restore = (r: RenewalView) =>
    update.mutate({ id: r.id, patch: { archived: false } }, { onSuccess: () => toast(`${r.title} is back on the list`, 'success'), onError: toastError });

  const cardProps = { onCompare: setComparing, onRenewed: setRenewing, onEdit: (renewal: RenewalView) => setEditor({ renewal }) };

  return (
    <Page
      title="Renewals"
      subtitle="Insurance, bills and anything else that comes round"
      className="rnw"
      actions={
        <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditor({})}>
          Add
        </Button>
      }
    >
      <EnergyEntry comparison={comparison.data} />

      {query.isPending ? (
        <LoadingBlock label="Loading your renewals…" />
      ) : query.isError || !all ? (
        <LoadError what="your renewals" error={query.error} onRetry={() => void query.refetch()} />
      ) : active.length === 0 ? (
        <EmptyState
          icon="🗓️"
          title={archived.length ? 'Nothing coming up' : 'Nothing to renew yet'}
          body="Add the things that come round every year — insurance, the MOT, your energy deal — and Homewick will remind you when it is the right time to look around."
          action={
            <div className="rnw-starters">
              {STARTERS.map((k) => (
                <Button key={k.kind} onClick={() => setEditor({ kind: k.kind })}>
                  <span aria-hidden>{k.emoji}</span> {k.label}
                </Button>
              ))}
              <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditor({})}>
                Something else
              </Button>
            </div>
          }
        />
      ) : (
        <>
          {summary.priced > 0 && (
            <p className="rnw-summary">
              <strong>About {pounds(summary.total)} a year</strong> across {summary.priced === 1 ? '1 renewal' : `${summary.priced} renewals`}
              {summary.priced < summary.count && <span className="muted"> · {summary.count - summary.priced} with no price noted</span>}
              {moneyOn && (
                <>
                  {' · '}
                  <Link to="/money/costs">See them in the household budget</Link>
                </>
              )}
            </p>
          )}
          {groups.map((group) => (
            <section key={group.key} className={clsx('rnw-group', `rnw-group--${group.key}`)} aria-label={group.title}>
              <SectionTitle>{group.title}</SectionTitle>
              {group.hint && <p className="rnw-group__hint">{group.hint}</p>}
              <div className="rnw-cards">
                {group.items.map((r) => (
                  <RenewalCard key={r.id} renewal={r} {...cardProps} />
                ))}
              </div>
            </section>
          ))}
        </>
      )}

      {all && archived.length > 0 && (
        <section className="rnw-group rnw-group--archived" aria-label="Archived">
          <button type="button" className="rnw-archived-toggle" aria-expanded={showArchived} onClick={() => setShowArchived((v) => !v)}>
            <ChevronRight size={18} aria-hidden className={clsx(showArchived && 'is-open')} />
            {showArchived ? 'Hide archived' : `Show archived (${archived.length})`}
          </button>
          {showArchived && (
            <div className="rnw-cards">
              {archived.map((r) => (
                <RenewalCard key={r.id} renewal={r} {...cardProps} onRestore={restore} />
              ))}
            </div>
          )}
        </section>
      )}

      <p className="rnw-footnote rnw-footnote--page">
        Homewick keeps track of dates and prices and points you to the right places to compare. It can’t fetch quotes or see every deal on the market.
      </p>

      <RenewalEditor target={editor} onClose={() => setEditor(null)} />
      <CompareSheet renewal={comparing} onClose={() => setComparing(null)} onRenewed={setRenewing} />
      <RenewedSheet renewal={renewing} onClose={() => setRenewing(null)} />
    </Page>
  );
}
