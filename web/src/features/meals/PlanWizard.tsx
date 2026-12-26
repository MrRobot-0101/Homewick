import { useCallback, useEffect, useRef, useState } from 'react';
import { Clock, Dices, Shuffle, X } from 'lucide-react';
import type { ID, IsoDate, MealSlot, PlanProposal, ProposedMeal } from '@homewick/shared';
import { Button, IconButton, LoadingBlock, Modal, Switch, toast, toastError } from '../../ui';
import { proposePlan, useApplyPlan } from './api';
import { dayName, mealEmoji, minutesText, roughPounds, SLOT_LABEL, weekLabel, withoutMeal } from './format';
import { CheckLabel, LABEL_CAVEAT, Warnings } from './parts';

const keyOf = (m: { date: IsoDate; slot: MealSlot }) => `${m.date}|${m.slot}`;

/**
 * "Plan my week": Homewick proposes a week (no AI needed) with a reason for every meal. Nothing is
 * saved until "Use this plan" — until then each day can be rolled again or dropped.
 */
export function PlanWizard({ weekStart, slots, onClose }: { weekStart: IsoDate; slots: MealSlot[]; onClose: () => void }) {
  const apply = useApplyPlan();
  const [proposal, setProposal] = useState<PlanProposal | null>(null);
  const [meals, setMeals] = useState<ProposedMeal[]>([]);
  const [busy, setBusy] = useState<string | null>('all');
  const [error, setError] = useState<string | null>(null);
  const [replace, setReplace] = useState(false);
  const [allSlots, setAllSlots] = useState(false);
  /** Recipes rolled away, per day — so a re-roll never offers the same thing twice. */
  const rejected = useRef(new Map<string, ID[]>());
  const seed = useRef(Math.floor(Math.random() * 1_000_000));

  const wanted: MealSlot[] = allSlots ? slots : ['dinner'];

  const propose = useCallback(
    async (opts: { replace: boolean; slots: MealSlot[] }) => {
      setBusy('all');
      setError(null);
      try {
        const next = await proposePlan({ weekStart, slots: opts.slots, replace: opts.replace, seed: seed.current });
        rejected.current = new Map();
        setProposal(next);
        setMeals(next.meals);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Something went wrong');
      } finally {
        setBusy(null);
      }
    },
    [weekStart],
  );

  useEffect(() => {
    void propose({ replace: false, slots: ['dinner'] });
  }, [propose]);

  const shuffle = () => {
    seed.current += 1;
    void propose({ replace, slots: wanted });
  };

  const reroll = async (meal: ProposedMeal) => {
    const key = keyOf(meal);
    const staying = withoutMeal(meals, meal);
    const propose = (day: ProposedMeal, keep: ProposedMeal[], away: ID[]) =>
      proposePlan({
        weekStart,
        slots: [day.slot],
        replace,
        seed: seed.current,
        only: [{ date: day.date, slot: day.slot }],
        keep: keep.map(({ date, slot, recipeId, title, servings, leftoverOf }) => ({ date, slot, recipeId, title, servings, leftoverOf })),
        excludeRecipeIds: away,
      });
    const ask = (away: ID[]) => propose(meal, staying, away);
    const current = meal.recipeId ? [meal.recipeId] : [];
    let away = [...(rejected.current.get(key) ?? []), ...current];
    setBusy(key);
    try {
      seed.current += 1;
      let next = await ask(away);
      if (!next.meals[0] && away.length > current.length) {
        // Been through everything that suits: go round again from the start.
        away = current;
        next = await ask(away);
      }
      rejected.current.set(key, away);
      const fresh = next.meals[0];
      if (!fresh) {
        toast(`Nothing else in your recipes suits ${dayName(meal.date)} without repeating a meal`, 'info');
        return;
      }
      const chosen = [fresh];
      // Its leftovers night has nothing to be leftovers of now: suggest something for that day too.
      for (const left of meals.filter((m) => meal.recipeId && m.leftoverOf === meal.recipeId)) {
        const other = await propose(left, [...staying, ...chosen], current);
        if (other.meals[0]) chosen.push(other.meals[0]);
      }
      setMeals([...staying, ...chosen].sort((a, b) => a.date.localeCompare(b.date) || slots.indexOf(a.slot) - slots.indexOf(b.slot)));
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(null);
    }
  };

  const accept = () => {
    apply.mutate(
      { meals: meals.map(({ date, slot, recipeId, title, servings, cookId, leftoverOf }) => ({ date, slot, recipeId, title: recipeId ? undefined : title, servings, cookId, leftoverOf })), replace },
      {
        onSuccess: (result) => {
          onClose();
          const n = result.applied.length;
          toast(n ? `${n} meal${n === 1 ? '' : 's'} added to the plan` : 'Nothing was added — those days were already planned', n ? 'success' : 'info');
        },
        onError: toastError,
      },
    );
  };

  const total = meals.reduce((sum, m) => sum + (m.estimatedCost ?? 0), 0);
  // Meals already in the plan (or kept during a re-roll) that stay: shown with any clash, never hidden.
  const taken = new Set(meals.map(keyOf));
  const kept = (proposal?.kept ?? []).filter((k) => !taken.has(keyOf(k)));
  const budget = proposal?.weeklyBudget ?? null;
  const loading = busy === 'all';

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={`Plan my week · ${weekLabel(weekStart)}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={accept} disabled={loading || meals.length === 0} loading={apply.isPending}>
            Use this plan
          </Button>
        </>
      }
    >
      <p className="muted">
        Recipes that clash with a diet or allergy, or weren’t checked, are left out.
      </p>
      <p className="meals-caveat">{LABEL_CAVEAT}</p>

      {loading && <LoadingBlock label="Working out a week…" />}
      {error && !loading && (
        <div className="meals-wizard__error">
          <p>{error}</p>
          <Button onClick={() => propose({ replace, slots: wanted })}>Try again</Button>
        </div>
      )}

      {!loading && !error && proposal && (
        <>
          {proposal.notes.map((n) => (
            <p key={n} className="meals-note">
              {n}
            </p>
          ))}
          {meals.length === 0 && proposal.notes.length === 0 && <p className="meals-note">Every day already has a meal.</p>}

          <ol className="meals-proposal">
            {meals.map((m) => (
              <li key={keyOf(m)} className={busy === keyOf(m) ? 'is-busy' : undefined}>
                <span className="meals-proposal__emoji" aria-hidden>
                  {mealEmoji(m.title)}
                </span>
                <div className="meals-proposal__body">
                  <span className="meals-proposal__day">
                    {dayName(m.date)}
                    {wanted.length > 1 ? ` · ${SLOT_LABEL[m.slot]}` : ''}
                  </span>
                  <strong>{m.title}</strong>
                  <span className="meals-proposal__reason">{m.reason.charAt(0).toUpperCase() + m.reason.slice(1)}</span>
                  <span className="meals-proposal__meta">
                    {m.totalMinutes !== null && (
                      <span>
                        <Clock size={13} aria-hidden /> {minutesText(m.totalMinutes)}
                      </span>
                    )}
                    <span>{m.recipeId && meals.some((o) => o.leftoverOf === m.recipeId) ? `Cook double (for ${m.servings})` : `for ${m.servings}`}</span>
                    {m.estimatedCost !== null && m.estimatedCost > 0 && <span>about {roughPounds(m.estimatedCost)}</span>}
                  </span>
                  <Warnings warnings={m.warnings} checkLabel={m.checkLabel} compact />
                  {m.warnings.length === 0 && m.checkLabel.length > 0 && <CheckLabel items={m.checkLabel} compact />}
                </div>
                <div className="meals-proposal__actions">
                  <IconButton label={`Suggest something else for ${dayName(m.date)}`} variant="solid" disabled={busy !== null} onClick={() => reroll(m)}>
                    <Dices size={20} />
                  </IconButton>
                  <IconButton label={`Leave ${dayName(m.date)} out`} disabled={busy !== null} onClick={() => setMeals((current) => withoutMeal(current, m))}>
                    <X size={18} />
                  </IconButton>
                </div>
              </li>
            ))}
          </ol>

          {kept.length > 0 && (
            <section className="meals-kept" aria-label="Staying as they are">
              <h3>Staying as they are</h3>
              <ul>
                {kept.map((k) => (
                  <li key={keyOf(k)}>
                    <span className="meals-proposal__day">
                      {dayName(k.date)}
                      {wanted.length > 1 ? ` · ${SLOT_LABEL[k.slot]}` : ''}
                    </span>
                    <strong>{k.title}</strong>
                    <Warnings warnings={k.warnings} checkLabel={k.checkLabel} compact />
                  </li>
                ))}
              </ul>
            </section>
          )}

          {meals.length > 0 && total > 0 && (
            <p className="meals-wizard__total">
              These meals come to <strong>about {roughPounds(total)}</strong>
              {budget !== null ? ` (your weekly budget is ${roughPounds(budget)})` : ''}. Prices are rough guides.
            </p>
          )}

          <div className="meals-wizard__options">
            <Button icon={<Shuffle size={18} />} onClick={shuffle} disabled={busy !== null}>
              Shuffle the lot
            </Button>
            <Switch
              checked={replace}
              onChange={(v) => {
                setReplace(v);
                void propose({ replace: v, slots: wanted });
              }}
              label="Re-plan days that already have a meal"
            />
            {slots.length > 1 && (
              <Switch
                checked={allSlots}
                onChange={(v) => {
                  setAllSlots(v);
                  void propose({ replace, slots: v ? slots : ['dinner'] });
                }}
                label={`Plan ${slots
                  .filter((s) => s !== 'dinner')
                  .map((s) => SLOT_LABEL[s].toLowerCase())
                  .join(' and ')} too`}
                description="Only from recipes tagged for that meal"
              />
            )}
          </div>
        </>
      )}
    </Modal>
  );
}
