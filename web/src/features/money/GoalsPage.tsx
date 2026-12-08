import { useState } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { ChevronRight, Plus } from 'lucide-react';
import type { SavingsGoal } from '@hearth/shared';
import { Button, Card, EmptyState } from '../../ui';
import { useGoals } from './api';
import { daysUntil, gbp, gbp0, longDate } from './format';
import { ContributionSheet, GoalEditor } from './GoalSheets';
import { Loaded, MoneyPage, Pill, Ring, Stat, type Tone } from './parts';

export const GOAL_STATUS: Record<SavingsGoal['status'], { label: string; tone: Tone }> = {
  reached: { label: 'Reached', tone: 'good' },
  ahead: { label: 'Ahead', tone: 'good' },
  'on-track': { label: 'On track', tone: 'good' },
  behind: { label: 'Behind', tone: 'warning' },
  overdue: { label: 'Past its date', tone: 'danger' },
  'no-date': { label: 'No date set', tone: 'quiet' },
};

/** The one line that says what to do next. */
export function goalLine(g: SavingsGoal): string {
  if (g.status === 'reached') return g.reachedAt ? `Reached on ${longDate(g.reachedAt)}. Well done.` : 'Reached. Well done.';
  if (g.status === 'overdue') return `${gbp(g.remaining)} still to go, and the date has passed.`;
  if (g.targetDate && daysUntil(g.targetDate) <= 45) return `${gbp(g.remaining)} to go by ${longDate(g.targetDate)}.`;
  if (g.neededPerMonth !== null && g.targetDate) return `You need ${gbp(g.neededPerMonth)} a month to get there by ${longDate(g.targetDate)}.`;
  return `${gbp(g.remaining)} to go.`;
}

export function GoalCard({ goal, onAdd }: { goal: SavingsGoal; onAdd: (g: SavingsGoal) => void }) {
  const status = GOAL_STATUS[goal.status];
  return (
    <Card className={clsx('money-goal', goal.status === 'reached' && 'money-goal--reached', goal.archived && 'money-goal--archived')}>
      <Link to={`/money/goals/${goal.id}`} className="money-goal__main">
        <Ring percent={goal.percent} tone={goal.status === 'reached' ? 'good' : 'accent'} label={`${goal.percent}% saved`}>
          <span className="money-ring__emoji">{goal.emoji}</span>
          <span className="money-ring__pct tabular">{goal.percent}%</span>
        </Ring>
        <span className="money-goal__text">
          <span className="money-goal__title">
            <strong>{goal.name}</strong>
            <Pill tone={goal.archived ? 'quiet' : status.tone}>{goal.archived ? 'Put away' : status.label}</Pill>
          </span>
          <span className="money-goal__sum tabular">
            <strong>{gbp0(goal.saved)}</strong> of {gbp0(goal.target)}
          </span>
          <span className="money-goal__line">{goalLine(goal)}</span>
        </span>
        <ChevronRight size={18} aria-hidden className="money-goal__go" />
      </Link>
      {!goal.archived && goal.status !== 'reached' && (
        <Button icon={<Plus size={18} />} onClick={() => onAdd(goal)}>
          Add money
        </Button>
      )}
    </Card>
  );
}

/** A little burst for the moment a goal is reached. */
export function Celebration({ show, name, onDone }: { show: boolean; name: string; onDone: () => void }) {
  if (!show) return null;
  return (
    <div className="money-celebrate" role="status" onAnimationEnd={(e) => e.animationName === 'money-celebrate-out' && onDone()} onClick={onDone}>
      <div className="money-celebrate__burst" aria-hidden>
        {['🎉', '✨', '🎊', '💛', '🎉', '✨', '🎊', '🧡'].map((e, i) => (
          <span key={i} style={{ '--i': i } as React.CSSProperties}>
            {e}
          </span>
        ))}
      </div>
      <strong>You did it!</strong>
      <span>{name} is fully saved for.</span>
    </div>
  );
}

/** /money/goals — everything being saved for. */
export function GoalsPage() {
  const query = useGoals(true);
  const [editor, setEditor] = useState(false);
  const [adding, setAdding] = useState<SavingsGoal | null>(null);
  const [celebrate, setCelebrate] = useState<string | null>(null);

  return (
    <MoneyPage
      subtitle="What you are saving for, and how it is going"
      actions={
        <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditor(true)}>
          New goal
        </Button>
      }
    >
      <Loaded query={query} what="your savings goals">
        {(all) => {
          const open = all.filter((g) => !g.archived);
          const archived = all.filter((g) => g.archived);
          const saved = open.reduce((sum, g) => sum + g.saved, 0);
          const target = open.reduce((sum, g) => sum + g.target, 0);
          const monthly = open.filter((g) => g.status !== 'reached').reduce((sum, g) => sum + (g.monthlyContribution ?? 0), 0);
          if (all.length === 0) {
            return (
              <EmptyState
                icon="🐷"
                title="Nothing to save for yet"
                body="Add a goal — a holiday, a new sofa, a rainy-day pot — and Homewick shows how far along you are and what it takes each month to get there."
                action={
                  <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditor(true)}>
                    Add your first goal
                  </Button>
                }
              />
            );
          }
          return (
            <>
              {open.length > 0 && (
                <Card>
                  <div className="money-stats">
                    <Stat label="Saved so far" value={gbp0(saved)} />
                    <Stat label="Across all goals" value={gbp0(target)} note={target > 0 ? `${Math.floor((saved / target) * 100)}% of the way` : undefined} />
                    <Stat label="Going in each month" value={gbp0(monthly)} note={monthly > 0 ? 'counted in the budget' : 'nothing planned'} />
                  </div>
                </Card>
              )}
              <div className="money-goals">
                {open.map((g) => (
                  <GoalCard key={g.id} goal={g} onAdd={setAdding} />
                ))}
              </div>
              {archived.length > 0 && (
                <section aria-label="Put away">
                  <h3 className="money-subhead">Put away</h3>
                  <div className="money-goals">
                    {archived.map((g) => (
                      <GoalCard key={g.id} goal={g} onAdd={setAdding} />
                    ))}
                  </div>
                </section>
              )}
            </>
          );
        }}
      </Loaded>
      <GoalEditor target={editor ? {} : null} onClose={() => setEditor(false)} />
      <ContributionSheet goal={adding} onClose={() => setAdding(null)} onReached={() => setCelebrate(adding?.name ?? 'Your goal')} />
      <Celebration show={celebrate !== null} name={celebrate ?? ''} onDone={() => setCelebrate(null)} />
    </MoneyPage>
  );
}
