import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import { Check, Plus, Trash2 } from 'lucide-react';
import type { DateKind, InventoryInput, InventoryItem, StorePlace } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { PlusBadge, usePlusLocked } from '../../lib/licence';
import { Button, Card, EmptyState, Field, IconButton, LoadingBlock, Modal, Page, SegmentedControl, Select, TextInput, toast, toastError } from '../../ui';
import { useAddItem, useDateSuggestion, useDeleteItem, useInventory, useMoveItem, useUpdateItem, useUseItem, useUseItUp } from './api';
import { amountText, expiryText, foodEmoji, splitAmount, lowerFirst, niceDate, PLACE_ICON, PLACE_LABEL, PLACES, STATE_TONE, UNITS } from './format';
import { Group, MealsTabs, Pill, RecipeRow } from './parts';

type Filter = 'all' | StorePlace;

/** What is in the freezer, fridge and cupboards — the things that need using first at the top. */
export function InventoryPage() {
  const { isDisplay } = useAuth();
  const navigate = useNavigate();
  const inventory = useInventory();
  const needsUsing = useUseItUp();
  const addItem = useAddItem();
  const consume = useUseItem();
  const locked = usePlusLocked('meals.pantry');

  const [filter, setFilter] = useState<Filter>('all');
  const [name, setName] = useState('');
  const [place, setPlace] = useState<StorePlace>('freezer');
  const [editing, setEditing] = useState<InventoryItem | null>(null);
  const [adding, setAdding] = useState(false);
  // The last thing marked "used up", for a few seconds, so a mis-tap can be put back.
  const [undo, setUndo] = useState<{ item: InventoryItem; key: number } | null>(null);
  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => setUndo(null), 8000);
    return () => window.clearTimeout(timer);
  }, [undo]);

  const items = inventory.data ?? [];
  const shown = useMemo(() => (filter === 'all' ? items : items.filter((i) => i.place === filter)), [items, filter]);
  const counts = useMemo(() => {
    const c: Record<StorePlace, number> = { freezer: 0, fridge: 0, cupboard: 0 };
    for (const i of items) c[i.place]++;
    return c;
  }, [items]);

  const quickAdd = () => {
    const text = name.trim();
    if (!text) return;
    // "2 packs of chicken thighs" is two packs of chicken thighs, not a food called that.
    const typed = splitAmount(text);
    addItem.mutate(
      { name: typed.name, place, suggestDate: true, ...(typed.quantity !== null ? { quantity: typed.quantity, unit: typed.unit } : {}) },
      {
        onSuccess: (item) => {
          setName('');
          toast(`${item.quantity !== null ? `${amountText(item.quantity, item.unit)} ` : ''}${item.name} added to the ${PLACE_LABEL[item.place].toLowerCase()}${item.expiresOn ? ` · ${lowerFirst(expiryText(item))}` : ''}`, 'success');
        },
        onError: toastError,
      },
    );
  };

  const usedUp = (item: InventoryItem) => consume.mutate({ id: item.id }, { onSuccess: () => setUndo({ item, key: Date.now() }), onError: toastError });
  const putBack = (item: InventoryItem) => {
    setUndo(null);
    addItem.mutate(restoreInput(item), { onSuccess: () => toast(`${item.name} put back`, 'success'), onError: toastError });
  };
  const urgent = needsUsing.data;

  return (
    <Page
      title="Kitchen"
      subtitle="What’s in the freezer, fridge and cupboards"
      className="meals"
      actions={
        !isDisplay ? (
          <Button variant="primary" icon={<Plus size={18} />} disabled={locked} onClick={() => setAdding(true)}>
            Add food {locked && <PlusBadge />}
          </Button>
        ) : undefined
      }
    >
      {!isDisplay && <MealsTabs />}

      {!isDisplay && !locked && (
        <Card className="meals-quickadd">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              quickAdd();
            }}
          >
            <TextInput value={name} maxLength={80} placeholder="Quick add — chicken thighs, peas, bread…" aria-label="What is it?" onChange={(e) => setName(e.target.value)} />
            <div className="meals-quickadd__row">
              <SegmentedControl size="sm" value={place} onChange={setPlace} options={PLACES.map((p) => ({ value: p.value, label: p.label }))} />
              <Button type="submit" variant="primary" disabled={!name.trim()} loading={addItem.isPending}>
                Add
              </Button>
            </div>
          </form>
        </Card>
      )}

      {inventory.isLoading && <LoadingBlock label="Looking in the cupboards…" />}
      {inventory.isError && <EmptyState icon="🧊" title="The kitchen list would not load" body="Check your connection and try again." action={<Button onClick={() => inventory.refetch()}>Try again</Button>} />}

      {inventory.data && items.length === 0 && (
        <EmptyState icon="🧊" title="Nothing here yet" body="Add what is in the freezer, fridge and cupboards." />
      )}

      {urgent && urgent.items.length > 0 && (
        <Card className="meals-useup">
          <h2 className="meals-useup__title">Use it up</h2>
          <p className="muted">
            {urgent.items
              .slice(0, 5)
              .map((i) => `${i.name} (${lowerFirst(expiryText(i))})`)
              .join(' · ')}
            {urgent.items.length > 5 ? ` · and ${urgent.items.length - 5} more` : ''}
          </p>
          {urgent.recipes.length > 0 ? (
            <div className="meals-lately__list">
              {urgent.recipes.slice(0, 4).map(({ recipe, uses, warnings }) => (
                <RecipeRow key={recipe.id} recipe={recipe} warnings={warnings} detail={<span className="meals-recipe__meta">Uses the {uses.join(' and the ')}</span>} onClick={() => navigate(`/meals/recipes/${recipe.id}`)} />
              ))}
            </div>
          ) : (
            <p className="muted meals-small">None of your recipes use these — time for something inventive.</p>
          )}
        </Card>
      )}

      {items.length > 0 && (
        <>
          <SegmentedControl
            value={filter}
            onChange={setFilter}
            options={[{ value: 'all' as Filter, label: 'All' }, ...PLACES.map((p) => ({ value: p.value as Filter, label: p.label }))]}
          />
          {shown.length === 0 ? (
            <p className="muted meals-empty-line">Nothing in the {PLACE_LABEL[filter as StorePlace].toLowerCase()}.</p>
          ) : (
            <ul className="meals-items" aria-label={filter === 'all' ? `${items.length} things in the kitchen` : `${counts[filter]} in the ${PLACE_LABEL[filter].toLowerCase()}`}>
              {shown.map((item) => {
                const body = (
                  <>
                    <span className="meals-item__icon" aria-hidden>
                      {foodEmoji(item.name, item.place)}
                    </span>
                    <span className="meals-item__text">
                      <strong>{item.name}</strong>
                      <span className="muted">
                        {[item.quantity !== null ? amountText(item.quantity, item.unit) : '', filter === 'all' ? PLACE_LABEL[item.place] : '', item.spot, item.openedOn && item.expiresOn ? 'opened' : ''].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <Pill tone={STATE_TONE[item.state]}>{expiryText(item)}</Pill>
                  </>
                );
                return (
                  <li key={item.id} className={clsx('meals-item', `meals-item--${STATE_TONE[item.state]}`)}>
                    {isDisplay || locked ? (
                      <div className="meals-item__main">{body}</div>
                    ) : (
                      <>
                        <button type="button" className="meals-item__main" onClick={() => setEditing(item)}>
                          {body}
                        </button>
                        <IconButton label={`Used up the ${item.name}`} variant="solid" onClick={() => usedUp(item)}>
                          <Check size={18} />
                        </IconButton>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      {(editing || adding) && (
        <ItemSheet
          item={editing}
          startPlace={filter === 'all' ? place : filter}
          onClose={() => {
            setEditing(null);
            setAdding(false);
          }}
          onUsedUp={(item) => setUndo({ item, key: Date.now() })}
        />
      )}

      {undo &&
        createPortal(
          <div className="meals-undo" role="status" aria-live="polite" key={undo.key}>
            <span>{undo.item.name} used up</span>
            <button type="button" className="meals-undo__action" onClick={() => putBack(undo.item)}>
              Undo
            </button>
          </div>,
          document.body,
        )}
    </Page>
  );
}

interface Draft {
  name: string;
  place: StorePlace;
  spot: string;
  quantity: string;
  unit: string;
  dateKind: DateKind;
  expiresOn: string;
  notes: string;
}

/** Everything needed to put an item back exactly as it was (undoing "used up"). */
function restoreInput(item: InventoryItem): InventoryInput {
  return {
    name: item.name,
    place: item.place,
    spot: item.spot,
    quantity: item.quantity,
    unit: item.unit,
    addedOn: item.addedOn,
    dateKind: item.dateKind,
    expiresOn: item.expiresOn,
    dateSuggested: item.dateSuggested,
    openedOn: item.openedOn,
    notes: item.notes,
  };
}

/** Add something with all its details, or change, use or move something that is already there. */
function ItemSheet({ item, startPlace, onClose, onUsedUp }: { item: InventoryItem | null; startPlace: StorePlace; onClose: () => void; onUsedUp: (item: InventoryItem) => void }) {
  const add = useAddItem();
  const update = useUpdateItem();
  const remove = useDeleteItem();
  const consume = useUseItem();
  const move = useMoveItem();
  const [start] = useState<Draft>(() => ({
    name: item?.name ?? '',
    place: item?.place ?? startPlace,
    spot: item?.spot ?? '',
    quantity: item?.quantity === null || item?.quantity === undefined ? '' : String(item.quantity),
    unit: item?.unit ?? '',
    dateKind: item?.dateKind ?? 'use-by',
    expiresOn: item?.expiresOn ?? '',
    notes: item?.notes ?? '',
  }));
  const [draft, setDraft] = useState<Draft>(start);
  const [dateTouched, setDateTouched] = useState(false);
  const [some, setSome] = useState('');
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));

  // For something new, offer a typical date for this kind of food in this place.
  const suggestion = useDateSuggestion(draft.name, draft.place, !item && !dateTouched);
  useEffect(() => {
    if (item || dateTouched) return;
    const s = suggestion.data;
    setDraft((d) => (s ? { ...d, expiresOn: s.date, dateKind: s.dateKind } : { ...d, expiresOn: '' }));
  }, [suggestion.data, item, dateTouched]);

  const quantity = draft.quantity.trim() === '' ? null : Number(draft.quantity);
  const badQuantity = quantity !== null && !(quantity > 0);
  const ready = draft.name.trim() !== '' && !badQuantity;

  const save = () => {
    if (!ready) return;
    const fields = {
      name: draft.name.trim(),
      spot: draft.spot.trim(),
      quantity,
      unit: draft.unit,
      notes: draft.notes.trim(),
    };
    if (item) {
      // Only send what was changed here: someone else may have used some since this sheet opened
      // (a stale "6 eggs" must not undo their "used 2"), and an untouched suggested date stays a suggestion.
      const patch: Partial<InventoryInput> = {};
      if (draft.name !== start.name) patch.name = fields.name;
      if (draft.spot !== start.spot) patch.spot = fields.spot;
      if (draft.quantity.trim() !== start.quantity.trim()) patch.quantity = quantity;
      if (draft.unit !== start.unit) patch.unit = fields.unit;
      if (draft.notes !== start.notes) patch.notes = fields.notes;
      if (dateTouched) Object.assign(patch, { expiresOn: draft.expiresOn || null, dateKind: draft.expiresOn ? draft.dateKind : null });
      if (Object.keys(patch).length === 0) return onClose();
      update.mutate({ id: item.id, patch }, { onSuccess: onClose, onError: toastError });
    } else {
      const dated = dateTouched ? { expiresOn: draft.expiresOn || null, dateKind: draft.expiresOn ? draft.dateKind : null } : { suggestDate: true };
      add.mutate(
        { ...fields, place: draft.place, ...dated },
        {
          onSuccess: (made) => {
            onClose();
            toast(`${made.name} added to the ${PLACE_LABEL[made.place].toLowerCase()}`, 'success');
          },
          onError: toastError,
        },
      );
    }
  };

  const usedAll = () =>
    item &&
    consume.mutate(
      { id: item.id },
      {
        onSuccess: () => {
          onClose();
          onUsedUp(item);
        },
        onError: toastError,
      },
    );
  const usedSome = () => {
    const amount = Number(some);
    if (!item || !(amount > 0)) return;
    consume.mutate(
      { id: item.id, amount },
      {
        onSuccess: ({ item: left }) => {
          onClose();
          toast(left && left.quantity !== null ? `${amountText(left.quantity, left.unit)} of ${left.name} left` : `${item.name} used up`);
        },
        onError: toastError,
      },
    );
  };
  const moveTo = (to: StorePlace) =>
    item &&
    move.mutate(
      { id: item.id, place: to },
      {
        onSuccess: (moved) => {
          onClose();
          toast(item.place === 'freezer' ? `${moved.name} moved to the ${PLACE_LABEL[to].toLowerCase()} to defrost — ${lowerFirst(expiryText(moved))}` : `${moved.name} moved to the ${PLACE_LABEL[to].toLowerCase()}`, 'success');
        },
        onError: toastError,
      },
    );

  const moveLabel = (to: StorePlace) => (item?.place === 'freezer' && to === 'fridge' ? 'Take out to defrost' : to === 'freezer' ? 'Put in the freezer' : `Move to the ${PLACE_LABEL[to].toLowerCase()}`);

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={item ? item.name : 'Add food'}
      footer={
        <>
          {item && (
            <Button
              variant="ghost"
              className="meals-sheet__delete"
              icon={<Trash2 size={18} />}
              loading={remove.isPending}
              onClick={() => remove.mutate(item.id, { onSuccess: onClose, onError: toastError })}
            >
              Remove
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} disabled={!ready} loading={add.isPending || update.isPending}>
            {item ? 'Save' : 'Add'}
          </Button>
        </>
      }
    >
      {item && (
        <div className="meals-itemactions">
          <Pill tone={STATE_TONE[item.state]}>{expiryText(item)}</Pill>
          {item.dateSuggested && <span className="muted meals-small">A typical date for this kind of food — go by the packet if it has one.</span>}
          <div className="meals-itemactions__buttons">
            <Button variant="primary" icon={<Check size={18} />} onClick={usedAll} loading={consume.isPending}>
              Used it all
            </Button>
            {PLACES.filter((p) => p.value !== item.place).map((p) => (
              <Button key={p.value} onClick={() => moveTo(p.value)} disabled={move.isPending}>
                {moveLabel(p.value)}
              </Button>
            ))}
          </div>
          {item.quantity !== null && (
            <div className="meals-usesome">
              <TextInput inputMode="decimal" value={some} placeholder={`How ${item.unit ? 'much' : 'many'}?`} aria-label="How much was used" onChange={(e) => setSome(e.target.value)} />
              <span className="muted">{item.unit || 'of them'}</span>
              <Button onClick={usedSome} disabled={!(Number(some) > 0)}>
                Used some
              </Button>
            </div>
          )}
        </div>
      )}

      <Field label="What is it?">
        <TextInput value={draft.name} maxLength={80} placeholder="Chicken thighs" onChange={(e) => set({ name: e.target.value })} autoFocus={!item} />
      </Field>
      {!item && (
        <Group label="Where is it going?">
          <SegmentedControl value={draft.place} onChange={(p) => set({ place: p })} options={PLACES.map((p) => ({ value: p.value, label: `${p.icon} ${p.label}` }))} />
        </Group>
      )}
      <Field label="How much (optional)" error={badQuantity ? 'Enter a number, like 500' : undefined}>
        <div className="meals-editor__amount">
          <TextInput inputMode="decimal" value={draft.quantity} placeholder="—" aria-label="Amount" onChange={(e) => set({ quantity: e.target.value })} />
          <Select value={UNITS.includes(draft.unit) ? draft.unit : '__other'} aria-label="Unit" onChange={(e) => e.target.value !== '__other' && set({ unit: e.target.value })}>
            {UNITS.map((u) => (
              <option key={u} value={u}>
                {u || '(a number of them)'}
              </option>
            ))}
            {!UNITS.includes(draft.unit) && <option value="__other">{draft.unit}</option>}
          </Select>
        </div>
      </Field>
      <Field
        label="Date on it (optional)"
        hint={
          !item && !dateTouched && suggestion.data
            ? `${suggestion.data.text}. Change it if the packet says otherwise.`
            : undefined
        }
      >
        <div className="meals-editor__amount">
          <Select
            value={draft.dateKind}
            aria-label="Kind of date"
            onChange={(e) => {
              setDateTouched(true);
              set({ dateKind: e.target.value as DateKind });
            }}
          >
            <option value="use-by">Use by</option>
            <option value="best-before">Best before</option>
          </Select>
          <TextInput
            type="date"
            value={draft.expiresOn}
            aria-label="Date"
            onChange={(e) => {
              setDateTouched(true);
              set({ expiresOn: e.target.value });
            }}
          />
        </div>
      </Field>
      <Field label="Shelf or drawer (optional)">
        <TextInput value={draft.spot} maxLength={40} placeholder="Top drawer" onChange={(e) => set({ spot: e.target.value })} />
      </Field>
      <Field label="Note (optional)">
        <TextInput value={draft.notes} maxLength={300} placeholder="Two portions, labelled" onChange={(e) => set({ notes: e.target.value })} />
      </Field>
      {item && <p className="muted meals-small">Added {niceDate(item.addedOn)}{item.openedOn ? ` · opened ${niceDate(item.openedOn)}` : ''}</p>}
    </Modal>
  );
}
