import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import clsx from 'clsx';
import { Archive, ArchiveRestore, ChevronLeft, Pencil, Plus, Trash2 } from 'lucide-react';
import { ApiRequestError } from '../../lib/api';
import { useMemberMap } from '../../lib/hooks';
import { Button, Card, EmptyState, IconButton, LoadingBlock, SectionTitle, confirmDialog, toast, toastError } from '../../ui';
import { useDeleteContribution, useDeleteGoal, useGoal, useSaveGoal } from './api';
import { gbp, gbp0, longDate } from './format';
import { Celebration, GOAL_STATUS, goalLine } from './GoalsPage';
import { ContributionSheet, GoalEditor } from './GoalSheets';
import { LoadError, MoneyPage, PersonName, Pill, Ring, Stat } from './parts';

const Back = () => (
  <Link to="/money/goals" className="money-back">
    <ChevronLeft size={18} aria-hidden /> Savings
  </Link>
);

/** /money/goals/:id — one goal: the ring, the plan, and everything that has gone in. */
export function GoalDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const members = useMemberMap();
  const query = useGoal(id);
  const save = useSaveGoal();
  const remove = useDeleteGoal();
  const removeContribution = useDeleteContribution();
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [celebrate, setCelebrate] = useState(false);

  const g = query.data;
  if (!g) {
    const missing = query.error instanceof ApiRequestError && query.error.status === 404;
    return (
      <MoneyPage nav={false}>
        <Back />
        {query.isPending ? (
          <LoadingBlock />
        ) : missing ? (
          <EmptyState icon="🐷" title="That goal isn't here any more" action={<Button onClick={() => navigate('/money/goals')}>Back to savings</Button>} />
        ) : (
          <LoadError what="this goal" error={query.error} onRetry={() => void query.refetch()} />
        )}
      </MoneyPage>
    );
  }

  const status = GOAL_STATUS[g.status];
  const del = async () => {
    if (!(await confirmDialog({ title: `Delete ${g.name}?`, body: 'The goal and its record of what went in are removed. The money itself is wherever you keep it.', confirmLabel: 'Delete', danger: true }))) return;
    remove.mutate(g.id, { onSuccess: () => toast('Deleted'), onError: toastError });
    navigate('/money/goals', { replace: true });
  };
  const setArchived = (archived: boolean) => save.mutate({ id: g.id, input: { archived } }, { onSuccess: () => toast(archived ? 'Put away' : 'Back with your goals', 'success'), onError: toastError });
  const dropContribution = async (contributionId: string, amount: number) => {
    if (!(await confirmDialog({ title: `Remove this ${gbp(Math.abs(amount))} entry?`, confirmLabel: 'Remove', danger: true }))) return;
    removeContribution.mutate({ goalId: g.id, id: contributionId }, { onError: toastError });
  };

  return (
    <MoneyPage nav={false} title={null}>
      <Back />
      <Card className={clsx('money-goalhero', g.status === 'reached' && 'money-goalhero--reached')}>
        <Ring percent={g.percent} size={148} stroke={13} tone={g.status === 'reached' ? 'good' : 'accent'} label={`${g.percent}% saved`}>
          <span className="money-ring__emoji money-ring__emoji--lg">{g.emoji}</span>
          <span className="money-ring__pct tabular">{g.percent}%</span>
        </Ring>
        <div className="money-goalhero__text">
          <div className="money-goalhero__title">
            <h1>{g.name}</h1>
            <Pill tone={g.archived ? 'quiet' : status.tone}>{g.archived ? 'Put away' : status.label}</Pill>
          </div>
          <p className="money-goalhero__sum tabular">
            <strong>{gbp(g.saved)}</strong> of {gbp(g.target)}
          </p>
          <p className="money-goalhero__line">{goalLine(g)}</p>
          <div className="money-actions">
            {!g.archived && (
              <Button variant="primary" icon={<Plus size={18} />} onClick={() => setAdding(true)}>
                {g.status === 'reached' ? 'Add or take out' : 'Add money'}
              </Button>
            )}
            <Button icon={<Pencil size={18} />} onClick={() => setEditing(true)}>
              Edit
            </Button>
          </div>
        </div>
      </Card>

      <Card>
        <div className="money-stats">
          <Stat label="Still to save" value={gbp0(g.remaining)} />
          <Stat label="Target date" value={g.targetDate ? longDate(g.targetDate) : '—'} />
          <Stat
            label="Planned each month"
            value={g.monthlyContribution ? gbp(g.monthlyContribution) : '—'}
            note={g.monthlyContribution && g.neededPerMonth !== null ? (g.monthlyContribution >= g.neededPerMonth ? 'enough to get there' : `${gbp(g.neededPerMonth - g.monthlyContribution)} short of what is needed`) : undefined}
          />
        </div>
        {g.expectedByNow !== null && g.status !== 'reached' && (
          <p className="money-quiet">
            A steady pace would have {gbp0(g.expectedByNow)} saved by today; you have {gbp0(g.saved)}.
          </p>
        )}
      </Card>

      <section aria-label="What has gone in">
        <SectionTitle>What has gone in</SectionTitle>
        {g.contributions.length === 0 ? (
          <p className="money-quiet">Nothing yet. Each time you put something aside, add it here and watch the ring fill.</p>
        ) : (
          <Card padded={false}>
            <ul className="money-rows money-rows--padded">
              {g.contributions.map((c) => (
                <li key={c.id} className="money-row">
                  <span className="money-row__main">
                    <strong>{longDate(c.date)}</strong>
                    <span>
                      {c.memberId ? <PersonName member={members.get(c.memberId)} /> : null}
                      {c.note && <span>{c.note}</span>}
                    </span>
                  </span>
                  <strong className={clsx('tabular', c.amount < 0 && 'money-over')}>{c.amount < 0 ? gbp(c.amount) : `+${gbp(c.amount)}`}</strong>
                  <IconButton label="Remove this entry" size="sm" onClick={() => void dropContribution(c.id, c.amount)}>
                    <Trash2 size={16} />
                  </IconButton>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </section>

      <div className="money-danger">
        {g.archived ? (
          <Button icon={<ArchiveRestore size={18} />} onClick={() => setArchived(false)}>
            Bring back
          </Button>
        ) : (
          <Button icon={<Archive size={18} />} onClick={() => setArchived(true)}>
            Put away
          </Button>
        )}
        <Button variant="ghost" icon={<Trash2 size={18} />} className="money-danger__delete" onClick={() => void del()}>
          Delete
        </Button>
      </div>

      <GoalEditor target={editing ? { goal: g } : null} onClose={() => setEditing(false)} />
      <ContributionSheet goal={adding ? g : null} onClose={() => setAdding(false)} onReached={() => setCelebrate(true)} />
      <Celebration show={celebrate} name={g.name} onDone={() => setCelebrate(false)} />
    </MoneyPage>
  );
}
