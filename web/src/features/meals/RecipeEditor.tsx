import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, Plus, Trash2 } from 'lucide-react';
import type { FoodFlag, Recipe, RecipeIngredient, RecipeInput, ShopSection } from '@hearth/shared';
import { Button, Chip, Field, IconButton, Modal, Select, Switch, TextArea, TextInput, toast, toastError } from '../../ui';
import { parseIngredients, useCreateRecipe, useDetectedFlags, useUpdateRecipe } from './api';
import { amountText, COMMON_TAGS, FLAG_LABEL, FLAG_ORDER, SECTIONS, UNITS } from './format';
import { CheckLabel, LABEL_CAVEAT, Pill, Stars, Stepper, WordList } from './parts';

interface Row {
  quantity: string;
  unit: string;
  name: string;
  note: string;
  /** Empty = let Hearth choose the aisle. */
  section: ShopSection | '';
  optional: boolean;
}

interface Draft {
  title: string;
  description: string;
  servings: number;
  prep: string;
  cook: string;
  rows: Row[];
  steps: string;
  tags: string[];
  sourceUrl: string;
  rating: number | null;
  favourite: boolean;
  cost: string;
  /** Hand corrections on top of what Hearth reads — kept on every later save. */
  added: FoodFlag[];
  removed: FoodFlag[];
}

const rowOf = (i: Partial<RecipeIngredient> & { name: string }): Row => ({
  quantity: i.quantity === null || i.quantity === undefined ? '' : String(i.quantity),
  unit: i.unit ?? '',
  name: i.name,
  note: i.note ?? '',
  section: i.section ?? '',
  optional: i.optional ?? false,
});

const num = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n));

function draftOf(source: RecipeInput | Recipe | undefined): Draft {
  return {
    title: source?.title ?? '',
    description: source?.description ?? '',
    servings: source?.servings ?? 4,
    prep: num(source?.prepMinutes),
    cook: num(source?.cookMinutes),
    rows: (source?.ingredients ?? []).map(rowOf),
    steps: (source?.steps ?? []).join('\n'),
    tags: source?.tags ?? [],
    sourceUrl: source?.sourceUrl ?? '',
    rating: source?.rating ?? null,
    favourite: source?.favourite ?? false,
    cost: num(source?.estimatedCost),
    added: source?.containsAdded ?? [],
    removed: source?.containsRemoved ?? [],
  };
}

const minutesOf = (text: string): number | null | undefined => {
  if (text.trim() === '') return null;
  const n = Number(text);
  return Number.isInteger(n) && n >= 0 && n <= 1440 ? n : undefined;
};

/** Write a recipe in, or change one. Ingredients can be typed the way you would say them ("2 onions", "400g tin chopped tomatoes"). */
export function RecipeEditor({ open, onClose, recipe, initial, notes, onSaved }: { open: boolean; onClose: () => void; recipe?: Recipe; initial?: RecipeInput; notes?: string[]; onSaved?: (r: Recipe) => void }) {
  const create = useCreateRecipe();
  const update = useUpdateRecipe();
  const [draft, setDraft] = useState<Draft>(() => draftOf(recipe ?? initial));
  const [lines, setLines] = useState('');
  const [adding, setAdding] = useState(false);
  const [openRow, setOpenRow] = useState<number | null>(null);
  const [tried, setTried] = useState(false);
  const [fixing, setFixing] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDraft(draftOf(recipe ?? initial));
    setLines('');
    setOpenRow(null);
    setTried(false);
    setFixing(false);
    // Only when it opens: a refresh in the background must not wipe what is being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const setRow = (index: number, patch: Partial<Row>) => setDraft((d) => ({ ...d, rows: d.rows.map((r, i) => (i === index ? { ...r, ...patch } : r)) }));

  // The preview reads what a save reads: the title, every ingredient name and note (lines typed but not
  // yet added included), and the corrections. So what it shows is what gets saved.
  const pending = useMemo(
    () =>
      lines
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean),
    [lines],
  );
  const flagsInput = useMemo(
    () => ({
      title: draft.title.trim(),
      ingredients: [...draft.rows.filter((r) => r.name.trim()).map((r) => ({ name: r.name.trim(), note: r.note.trim() })), ...pending],
      containsAdded: draft.added,
      containsRemoved: draft.removed,
    }),
    [draft.title, draft.rows, draft.added, draft.removed, pending],
  );
  const detected = useDetectedFlags(flagsInput, open);

  const addLines = async () => {
    const wanted = lines
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (!wanted.length) return;
    setAdding(true);
    try {
      const parsed = await parseIngredients(wanted);
      setDraft((d) => ({ ...d, rows: [...d.rows, ...parsed.map(rowOf)] }));
      setLines('');
    } catch (err) {
      toastError(err);
    } finally {
      setAdding(false);
    }
  };

  const prep = minutesOf(draft.prep);
  const cook = minutesOf(draft.cook);
  const cost = draft.cost.trim() === '' ? null : Number(draft.cost);
  const badCost = cost !== null && (!Number.isFinite(cost) || cost < 0);
  const badRows = draft.rows.some((r) => r.quantity.trim() !== '' && !(Number(r.quantity) >= 0));
  const errors = {
    title: draft.title.trim() === '' ? 'Give the recipe a name' : undefined,
    time: prep === undefined || cook === undefined ? 'Use whole minutes, like 25' : undefined,
    cost: badCost ? 'Enter an amount, like 8.50' : undefined,
    rows: badRows ? 'Amounts need to be numbers — put words like “a pinch” in the name' : undefined,
  };
  const valid = !errors.title && !errors.time && !errors.cost && !errors.rows;

  const save = async () => {
    setTried(true);
    if (!valid) return;
    // Anything typed but not yet added still counts.
    let rows = draft.rows;
    if (lines.trim()) {
      try {
        rows = [...rows, ...(await parseIngredients(lines.split('\n'))).map(rowOf)];
      } catch (err) {
        return toastError(err);
      }
    }
    const input: RecipeInput = {
      title: draft.title.trim(),
      description: draft.description.trim(),
      servings: draft.servings,
      prepMinutes: prep ?? null,
      cookMinutes: cook ?? null,
      ingredients: rows
        .filter((r) => r.name.trim())
        .map((r) => ({ quantity: r.quantity.trim() === '' ? null : Number(r.quantity), unit: r.unit, name: r.name.trim(), note: r.note.trim(), ...(r.section ? { section: r.section } : {}), optional: r.optional })),
      steps: draft.steps
        .split('\n')
        .map((s) => s.trim().replace(/^\d+[.)]\s+/, ''))
        .filter(Boolean),
      tags: draft.tags,
      sourceUrl: draft.sourceUrl.trim(),
      rating: draft.rating,
      favourite: draft.favourite,
      estimatedCost: cost,
      containsAdded: draft.added,
      containsRemoved: draft.removed,
    };
    const done = (saved: Recipe) => {
      onClose();
      toast(recipe ? 'Recipe saved' : `${saved.title} added to your recipes`, 'success');
      onSaved?.(saved);
    };
    if (recipe) update.mutate({ id: recipe.id, patch: input }, { onSuccess: done, onError: toastError });
    else create.mutate(input, { onSuccess: done, onError: toastError });
  };

  const flags = detected.data?.contains ?? [];
  const found = detected.data?.detected ?? [];
  const checked = detected.data?.checked ?? false;
  /** Tick or untick a flag: against what Hearth found, that is an explicit addition or "does not contain". */
  const toggle = (f: FoodFlag) => {
    const on = flags.includes(f);
    if (found.includes(f)) set(on ? { removed: [...draft.removed, f], added: draft.added.filter((x) => x !== f) } : { removed: draft.removed.filter((x) => x !== f) });
    else set(on ? { added: draft.added.filter((x) => x !== f) } : { added: [...draft.added, f], removed: draft.removed.filter((x) => x !== f) });
  };
  const spareTags = COMMON_TAGS.filter((t) => !draft.tags.includes(t));

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={recipe ? 'Edit recipe' : 'New recipe'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} loading={create.isPending || update.isPending}>
            {recipe ? 'Save' : 'Add recipe'}
          </Button>
        </>
      }
    >
      {notes && notes.length > 0 && (
        <div className="meals-note">
          <strong>Have a quick look before you save</strong>
          <ul>
            {notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </div>
      )}

      <Field label="Name" error={tried ? errors.title : undefined}>
        <TextInput value={draft.title} maxLength={120} placeholder="Gran’s cottage pie" onChange={(e) => set({ title: e.target.value })} autoFocus={!recipe && !initial} />
      </Field>
      <Field label="A line about it (optional)">
        <TextInput value={draft.description} maxLength={600} placeholder="Proper comfort food — freezes well" onChange={(e) => set({ description: e.target.value })} />
      </Field>

      <div className="meals-editor__numbers">
        <div className="meals-sheet__row">
          <div className="meals-sheet__label">
            <strong>Makes enough for</strong>
          </div>
          <Stepper label="Servings" value={draft.servings} max={100} onChange={(servings) => set({ servings })} />
        </div>
        <div className="meals-editor__times">
          <Field label="Getting ready (min)" error={tried && prep === undefined ? errors.time : undefined}>
            <TextInput inputMode="numeric" value={draft.prep} placeholder="10" onChange={(e) => set({ prep: e.target.value })} />
          </Field>
          <Field label="Cooking (min)" error={tried && cook === undefined ? errors.time : undefined}>
            <TextInput inputMode="numeric" value={draft.cook} placeholder="30" onChange={(e) => set({ cook: e.target.value })} />
          </Field>
        </div>
      </div>

      <section className="meals-editor__section">
        <h3>Ingredients</h3>
        {draft.rows.length > 0 && (
          <ul className="meals-editor__rows">
            {draft.rows.map((row, i) => {
              const expanded = openRow === i;
              const amount = row.quantity.trim() === '' || !Number.isFinite(Number(row.quantity)) ? row.quantity : amountText(Number(row.quantity), row.unit);
              return (
                <li key={i} className={expanded ? 'is-open' : undefined}>
                  <div className="meals-editor__rowhead">
                    <button type="button" className="meals-editor__rowmain" aria-expanded={expanded} onClick={() => setOpenRow(expanded ? null : i)}>
                      <span>
                        {amount && <strong>{amount} </strong>}
                        {row.name || <em>No name yet</em>}
                        {row.note && <span className="muted">, {row.note}</span>}
                        {row.optional && <span className="muted"> (optional)</span>}
                      </span>
                      {expanded ? <ChevronUp size={18} aria-hidden /> : <ChevronDown size={18} aria-hidden />}
                    </button>
                    <IconButton label={`Remove ${row.name || 'ingredient'}`} size="sm" onClick={() => { setOpenRow(null); set({ rows: draft.rows.filter((_r, j) => j !== i) }); }}>
                      <Trash2 size={16} />
                    </IconButton>
                  </div>
                  {expanded && (
                    <div className="meals-editor__rowform">
                      <Field label="How much">
                        <div className="meals-editor__amount">
                          <TextInput inputMode="decimal" value={row.quantity} placeholder="—" aria-label="Amount" onChange={(e) => setRow(i, { quantity: e.target.value })} />
                          <Select value={UNITS.includes(row.unit) ? row.unit : '__other'} aria-label="Unit" onChange={(e) => e.target.value !== '__other' && setRow(i, { unit: e.target.value })}>
                            {UNITS.map((u) => (
                              <option key={u} value={u}>
                                {u || '(a number of them)'}
                              </option>
                            ))}
                            {!UNITS.includes(row.unit) && <option value="__other">{row.unit}</option>}
                          </Select>
                        </div>
                      </Field>
                      <Field label="What">
                        <TextInput value={row.name} maxLength={120} onChange={(e) => setRow(i, { name: e.target.value })} />
                      </Field>
                      <Field label="Preparation (optional)">
                        <TextInput value={row.note} maxLength={200} placeholder="finely chopped" onChange={(e) => setRow(i, { note: e.target.value })} />
                      </Field>
                      <Field label="Where it is in the shop">
                        <Select value={row.section} onChange={(e) => setRow(i, { section: e.target.value as ShopSection | '' })}>
                          <option value="">Let Homewick decide</option>
                          {SECTIONS.map((s) => (
                            <option key={s.value} value={s.value}>
                              {s.label}
                            </option>
                          ))}
                        </Select>
                      </Field>
                      <Switch checked={row.optional} onChange={(optional) => setRow(i, { optional })} label="Optional" description="Left unticked on shopping lists" />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {tried && errors.rows && <p className="meals-editor__error">{errors.rows}</p>}
        <Field label={draft.rows.length ? 'Add more' : undefined} hint="One on each line, just as you would say them: “2 onions”, “400g tin chopped tomatoes”, “a pinch of salt”.">
          <TextArea rows={draft.rows.length ? 2 : 5} value={lines} placeholder={'500g beef mince\n2 onions, chopped\n400g tin chopped tomatoes'} onChange={(e) => setLines(e.target.value)} />
        </Field>
        <Button icon={<Plus size={18} />} onClick={addLines} disabled={!lines.trim()} loading={adding}>
          Add to the ingredients
        </Button>
      </section>

      <section className="meals-editor__section">
        <h3>Method</h3>
        <Field hint="One step on each line. Cook mode shows them one at a time in big text.">
          <TextArea rows={6} value={draft.steps} placeholder={'Fry the onions until soft.\nAdd the mince and brown it.\nStir in the tomatoes and simmer for 20 minutes.'} onChange={(e) => set({ steps: e.target.value })} />
        </Field>
      </section>

      <section className="meals-editor__section">
        <h3>What it contains</h3>
        <p className="muted meals-small">Homewick reads the name, every ingredient and its preparation note, and warns about allergies and diets from what it finds.</p>
        {detected.data && !checked && (
          <p className="meals-warning meals-warning--unchecked" role="status">
            <AlertTriangle size={16} aria-hidden />
            <span>Not checked for allergies — {flagsInput.ingredients.length ? 'the ingredients are too vague to read' : 'there are no ingredients yet'}. Homewick will not plan it for anyone with an allergy until it can read them.</span>
          </p>
        )}
        <div className="meals-chips" aria-live="polite">
          {flags.length === 0 ? (
            <span className="muted">{checked ? 'Nothing that Homewick looks out for was found.' : 'Nothing found so far.'}</span>
          ) : (
            flags.map((f) => (
              <Pill key={f} tone={draft.added.includes(f) ? 'warning' : 'muted'}>
                {FLAG_LABEL[f]}
                {draft.added.includes(f) ? ' (added)' : ''}
              </Pill>
            ))
          )}
        </div>
        {draft.removed.length > 0 && <p className="muted meals-small">You said it does not contain: {draft.removed.map((f) => FLAG_LABEL[f]).join(', ')}.</p>}
        <CheckLabel items={detected.data?.checkLabel ?? []} />
        <Button size="sm" variant="ghost" onClick={() => setFixing(!fixing)} aria-expanded={fixing}>
          {fixing ? 'Done correcting' : 'Something wrong? Correct it'}
        </Button>
        {fixing && (
          <>
            <div className="meals-chips">
              {FLAG_ORDER.map((f) => (
                <Chip key={f} selected={flags.includes(f)} onClick={() => toggle(f)}>
                  {FLAG_LABEL[f]}
                </Chip>
              ))}
            </div>
            <p className="muted meals-small">Your corrections are kept on top of what Homewick reads, so anything you add to the recipe later is still checked.</p>
          </>
        )}
        <p className="muted meals-small">{LABEL_CAVEAT}</p>
      </section>

      <section className="meals-editor__section">
        <h3>The rest</h3>
        <Field label="Tags" hint="Tags like “quick” and “batch-cook” help Homewick plan busy evenings and leftovers.">
          <WordList value={draft.tags} onChange={(tags) => set({ tags: tags.map((t) => t.toLowerCase().slice(0, 24)).slice(0, 12) })} placeholder="Type a tag and press Enter" />
        </Field>
        {spareTags.length > 0 && draft.tags.length < 12 && (
          <div className="meals-chips">
            {spareTags.map((t) => (
              <Chip key={t} onClick={() => set({ tags: [...draft.tags, t] })} icon={<Plus size={14} />}>
                {t}
              </Chip>
            ))}
          </div>
        )}
        <div className="meals-sheet__row">
          <div className="meals-sheet__label">
            <strong>Our rating</strong>
          </div>
          <Stars value={draft.rating} onChange={(rating) => set({ rating })} />
        </div>
        <Switch checked={draft.favourite} onChange={(favourite) => set({ favourite })} label="A family favourite" description="Homewick suggests favourites you have not had for a while" />
        <Field label="What it costs to make (optional)" hint="Leave empty and Homewick adds it up from ingredient prices." error={tried ? errors.cost : undefined}>
          <div className="meals-money">
            <span>£</span>
            <TextInput inputMode="decimal" value={draft.cost} placeholder="0.00" onChange={(e) => set({ cost: e.target.value })} />
          </div>
        </Field>
        <Field label="Where it came from (optional)">
          <TextInput type="url" inputMode="url" value={draft.sourceUrl} maxLength={500} placeholder="https://…" onChange={(e) => set({ sourceUrl: e.target.value })} />
        </Field>
      </section>
    </Modal>
  );
}
