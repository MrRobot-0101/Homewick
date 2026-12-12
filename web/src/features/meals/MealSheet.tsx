import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeftRight, BookOpen, Search, Trash2 } from 'lucide-react';
import type { ID, IsoDate, MealSlot, PlannedMeal } from '@hearth/shared';
import { Button, Chip, confirmDialog, Field, MemberPicker, Modal, SegmentedControl, Select, TextInput, toast, toastError } from '../../ui';
import { useMembers } from '../../lib/hooks';
import { useDeleteMeal, useMealSettings, useMoveMeal, useRecipes, useSetMeal, useSuitability } from './api';
import { dayName, FREE_TEXT_IDEAS, niceDate, SLOT_LABEL, weekDays } from './format';
import { Group, RecipeRow, Stepper, Warnings } from './parts';

export interface MealTarget {
  date: IsoDate;
  slot: MealSlot;
  meal?: PlannedMeal;
}

interface Draft {
  mode: 'recipe' | 'text';
  recipeId: ID | null;
  title: string;
  /** Null = let Hearth work it out from who is eating. */
  servings: number | null;
  eaterIds: ID[];
  cookId: ID | null;
  note: string;
  cost: string;
}

const draftFor = (t: MealTarget): Draft =>
  t.meal
    ? {
        mode: t.meal.recipeId ? 'recipe' : 'text',
        recipeId: t.meal.recipeId,
        title: t.meal.recipeId ? '' : t.meal.title,
        servings: t.meal.servings,
        eaterIds: t.meal.eaterIds,
        cookId: t.meal.cookId,
        note: t.meal.note,
        cost: t.meal.cost === null ? '' : String(t.meal.cost),
      }
    : { mode: 'recipe', recipeId: null, title: '', servings: null, eaterIds: [], cookId: null, note: '', cost: '' };

/** Add or change the meal for one day and slot: a recipe or free text, who is eating, who is cooking. */
export function MealSheet({ target, weekStart, onClose }: { target: MealTarget | null; weekStart: IsoDate; onClose: () => void }) {
  const navigate = useNavigate();
  const recipes = useRecipes();
  const suitability = useSuitability();
  const setMeal = useSetMeal();
  const deleteMeal = useDeleteMeal();
  const moveMeal = useMoveMeal();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [search, setSearch] = useState('');
  const [picking, setPicking] = useState(false);
  const members = useMembers();
  const mealSettings = useMealSettings();
  /** How many "everyone" is, when nobody in particular is ticked. */
  const everyone = mealSettings.data?.defaultServings ?? (members.length || 4);

  useEffect(() => {
    if (!target) return;
    const next = draftFor(target);
    setDraft(next);
    setSearch('');
    setPicking(!target.meal);
  }, [target]);

  const list = recipes.data ?? [];
  const chosen = draft?.recipeId ? list.find((r) => r.id === draft.recipeId) : undefined;
  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    const found = q ? list.filter((r) => r.title.toLowerCase().includes(q) || r.tags.some((t) => t.includes(q))) : list;
    // Ones that suit everybody first; then favourites; then the ones not had for longest.
    const trouble = (id: ID) => {
      const w = suitability.data?.[id] ?? [];
      return w.some((x) => x.kind === 'allergy') ? 2 : w.some((x) => x.kind === 'diet') ? 1 : 0;
    };
    const fav = (r: (typeof found)[number]) => Number(r.favourite || r.favouriteOf.length > 0);
    return [...found].sort((a, b) => trouble(a.id) - trouble(b.id) || fav(b) - fav(a) || (a.lastCooked ?? '').localeCompare(b.lastCooked ?? '') || a.title.localeCompare(b.title));
  }, [list, search, suitability.data]);

  if (!target || !draft) return null;
  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const existing = target.meal;
  const cost = draft.cost.trim() === '' ? null : Number(draft.cost);
  const badCost = cost !== null && (!Number.isFinite(cost) || cost < 0);
  const ready = (draft.mode === 'recipe' ? !!draft.recipeId : draft.title.trim() !== '') && !badCost;

  const save = () => {
    if (!ready) return;
    setMeal.mutate(
      {
        date: target.date,
        slot: target.slot,
        recipeId: draft.mode === 'recipe' ? draft.recipeId : null,
        title: draft.mode === 'text' ? draft.title.trim() : undefined,
        servings: draft.servings,
        eaterIds: draft.eaterIds,
        cookId: draft.cookId,
        note: draft.note.trim(),
        cost: draft.mode === 'text' ? cost : null,
      },
      {
        onSuccess: (meal) => {
          onClose();
          const allergy = meal.warnings.find((w) => w.kind === 'allergy');
          if (allergy) toast(`Saved — but ${allergy.message.charAt(0).toLowerCase()}${allergy.message.slice(1)}`, 'error');
        },
        onError: toastError,
      },
    );
  };

  const remove = async () => {
    if (!existing) return;
    if (!(await confirmDialog({ title: `Take ${existing.title} off the plan?`, body: 'You can get it back from Settings → Recently deleted.', confirmLabel: 'Take it off', danger: true }))) return;
    deleteMeal.mutate(existing.id, {
      onSuccess: () => {
        onClose();
        toast(`${existing.title} is off the plan`, 'success');
      },
      onError: toastError,
    });
  };
  const move = (date: IsoDate) =>
    existing &&
    moveMeal.mutate(
      { id: existing.id, date, slot: target.slot },
      {
        onSuccess: (moved) => {
          onClose();
          toast(moved.length > 1 ? `Swapped with ${dayName(date)}` : `Moved to ${dayName(date)}`, 'success');
        },
        onError: toastError,
      },
    );

  const warnings = chosen ? (suitability.data?.[chosen.id] ?? []).filter((w) => !draft.eaterIds.length || draft.eaterIds.includes(w.memberId)) : [];

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={`${SLOT_LABEL[target.slot]} · ${niceDate(target.date)}`}
      footer={
        <>
          {existing && (
            <Button variant="ghost" className="meals-sheet__delete" icon={<Trash2 size={18} />} onClick={remove} loading={deleteMeal.isPending}>
              Remove
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} disabled={!ready} loading={setMeal.isPending}>
            {existing ? 'Save' : 'Add to plan'}
          </Button>
        </>
      }
    >
      <SegmentedControl
        value={draft.mode}
        onChange={(mode) => {
          set({ mode });
          setPicking(mode === 'recipe' && !draft.recipeId);
        }}
        options={[
          { value: 'recipe', label: 'A recipe' },
          { value: 'text', label: 'Something else' },
        ]}
      />

      {draft.mode === 'recipe' && chosen && !picking && (
        <>
          <RecipeRow
            recipe={chosen}
            trailing={
              <Button size="sm" onClick={() => setPicking(true)}>
                Change
              </Button>
            }
          />
          <Warnings warnings={warnings} checkLabel={chosen.checkLabel} />
        </>
      )}

      {draft.mode === 'recipe' && (picking || !chosen) && (
        <div className="meals-picker">
          {list.length > 6 && (
            <div className="meals-search">
              <Search size={18} aria-hidden />
              <TextInput type="search" placeholder="Search recipes" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search recipes" />
            </div>
          )}
          {recipes.isLoading && <p className="muted">Fetching recipes…</p>}
          {!recipes.isLoading && list.length === 0 && (
            <div className="meals-picker__empty">
              <p className="muted">No recipes yet. Choose “Something else” and type what you are having.</p>
              <Button icon={<BookOpen size={18} />} onClick={() => navigate('/meals/recipes')}>
                Go to recipes
              </Button>
            </div>
          )}
          {list.length > 0 && matches.length === 0 && <p className="muted">No recipes match “{search}”.</p>}
          <div className="meals-picker__list">
            {matches.map((r) => (
              <RecipeRow
                key={r.id}
                recipe={r}
                warnings={suitability.data?.[r.id]}
                onClick={() => {
                  set({ recipeId: r.id });
                  setPicking(false);
                }}
              />
            ))}
          </div>
        </div>
      )}

      {draft.mode === 'text' && (
        <>
          <Field label="What are you having?">
            <TextInput value={draft.title} placeholder="Takeaway, leftovers, out at Gran’s…" maxLength={120} onChange={(e) => set({ title: e.target.value })} autoFocus={!existing} />
          </Field>
          <div className="meals-chips">
            {FREE_TEXT_IDEAS.map((idea) => (
              <Chip key={idea} selected={draft.title === idea} onClick={() => set({ title: idea })}>
                {idea}
              </Chip>
            ))}
          </div>
          <Field label="What will it cost? (optional)" error={badCost ? 'Enter an amount, like 25' : undefined}>
            <div className="meals-money">
              <span>£</span>
              <TextInput inputMode="decimal" value={draft.cost} placeholder="0.00" onChange={(e) => set({ cost: e.target.value })} />
            </div>
          </Field>
        </>
      )}

      {(draft.mode === 'text' || (chosen && !picking)) && (
        <>
          <div className="meals-sheet__row">
            <div className="meals-sheet__label">
              <strong>How many is it for?</strong>
              <span className="muted">{draft.servings === null ? 'Everyone who is eating' : chosen ? `The recipe makes ${chosen.servings}` : ''}</span>
            </div>
            <Stepper label="Servings" value={draft.servings ?? (draft.eaterIds.length || everyone)} onChange={(servings) => set({ servings })} />
          </div>
          <Group
            label="Who is eating?"
            hint={target.meal?.unassigned ? 'Nobody yet — the person it was for has left. Tick who is eating. Tick no one = everyone.' : 'Tick no one = everyone.'}
          >
            <MemberPicker multiple value={draft.eaterIds} onChange={(eaterIds) => set({ eaterIds, servings: existing ? draft.servings : null })} />
          </Group>
          <Group label="Who is cooking?">
            <MemberPicker value={draft.cookId} onChange={(cookId) => set({ cookId })} />
          </Group>
          <Field label="Note (optional)">
            <TextInput value={draft.note} maxLength={300} placeholder="Get the mince out in the morning" onChange={(e) => set({ note: e.target.value })} />
          </Field>
        </>
      )}

      {existing && (
        <Field label="Move it to another day" hint="If that day already has a meal, the two swap.">
          <div className="meals-move">
            <ArrowLeftRight size={18} aria-hidden />
            <Select value="" onChange={(e) => e.target.value && move(e.target.value)} aria-label="Move to another day" disabled={moveMeal.isPending}>
              <option value="">Choose a day…</option>
              {weekDays(weekStart)
                .filter((d) => d !== target.date)
                .map((d) => (
                  <option key={d} value={d}>
                    {niceDate(d)}
                  </option>
                ))}
            </Select>
          </div>
        </Field>
      )}
    </Modal>
  );
}
