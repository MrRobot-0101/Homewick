import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import clsx from 'clsx';
import { useQueryClient } from '@tanstack/react-query';
import { Check, ListPlus } from 'lucide-react';
import type { ID, IsoDate, List, ListItemInput, ShoppingLine } from '@hearth/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useSettings } from '../../lib/hooks';
import { useModuleEnabled } from '../../shell/areas';
import { Button, Card, Checkbox, Chip, EmptyState, Field, LoadingBlock, Page, Select, TextInput, toast, toastError } from '../../ui';
import { useLists, useMealSettings, useSendToList, useShopping } from './api';
import { niceDate, PLACE_LABEL, plusDays, pounds, roughPounds, todayIso, weekStartFor } from './format';
import { MealsTabs } from './parts';
import { PriceModal, type PriceTarget } from './PriceModal';

const isDate = (s: string | null): s is IsoDate => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

/** Everything the planned meals need, with what is already in the house taken off — ready to send to a shopping list. */
export function ShoppingPage() {
  const { isAdult, isDisplay } = useAuth();
  const navigate = useNavigate();
  const settings = useSettings();
  const mealSettings = useMealSettings();
  const [params, setParams] = useSearchParams();
  const qc = useQueryClient();

  const today = todayIso();
  const weekStart = weekStartFor(today, settings?.weekStartsOn === 0 ? 0 : 1);
  const from = isDate(params.get('from')) ? params.get('from')! : today;
  const to = isDate(params.get('to')) && params.get('to')! >= from ? params.get('to')! : plusDays(weekStart, 6) > from ? plusDays(weekStart, 6) : plusDays(from, 6);
  const setRange = (f: IsoDate, t: IsoDate) => setParams({ from: f, to: t < f ? f : t }, { replace: true });

  const shopping = useShopping(from, to);
  const listsOn = useModuleEnabled()('lists');
  const lists = useLists(listsOn);
  const send = useSendToList();

  /** Ticks the person changed, on top of what Hearth suggests. */
  const [overrides, setOverrides] = useState<Map<string, boolean>>(new Map());
  const [listId, setListId] = useState<ID | null>(null);
  const [pricing, setPricing] = useState<PriceTarget | null>(null);
  const [sentTo, setSentTo] = useState<List | null>(null);
  const [making, setMaking] = useState(false);
  /** True straight after a send, until the range, the ticks or the list change — so a second tap cannot double everything. */
  const [justSent, setJustSent] = useState(false);

  useEffect(() => {
    setOverrides(new Map());
    setSentTo(null);
    setJustSent(false);
  }, [from, to]);

  const openLists = (lists.data ?? []).filter((l) => !l.archived);
  const shoppingLists = openLists.filter((l) => l.type === 'shopping');
  const target = openLists.find((l) => l.id === listId) ?? openLists.find((l) => l.id === mealSettings.data?.shoppingListId) ?? shoppingLists[0] ?? null;

  const plan = shopping.data;
  const lines = useMemo(() => plan?.sections.flatMap((s) => s.lines.map((line) => ({ line, listSection: s.listSection }))) ?? [], [plan]);
  const ticked = (line: ShoppingLine) => overrides.get(line.key) ?? line.suggested;
  const chosen = lines.filter(({ line }) => ticked(line));
  const total = chosen.reduce((sum, { line }) => sum + (line.estimatedPrice ?? 0), 0);
  const unpriced = chosen.filter(({ line }) => line.estimatedPrice === null).length;

  const toggle = (line: ShoppingLine, on: boolean) => {
    setJustSent(false);
    setOverrides((old) => new Map(old).set(line.key, on));
  };

  const sendAll = () => {
    if (!target || chosen.length === 0 || justSent || send.isPending) return;
    const sentKeys = chosen.map(({ line }) => line.key);
    const items: ListItemInput[] = chosen.map(({ line, listSection }) => ({
      text: line.name.charAt(0).toUpperCase() + line.name.slice(1),
      quantity: line.buyText,
      ...(listSection ? { section: listSection } : {}),
      notes: line.usedIn.length ? `For ${line.usedIn.slice(0, 3).join(', ')}${line.usedIn.length > 3 ? '…' : ''}` : '',
    }));
    send.mutate(
      { listId: target.id, items },
      {
        onSuccess: (added) => {
          setSentTo(target);
          setJustSent(true);
          // What went on the list is unticked here, so pressing again cannot add it twice.
          setOverrides((old) => {
            const next = new Map(old);
            for (const key of sentKeys) next.set(key, false);
            return next;
          });
          toast(`${added} item${added === 1 ? '' : 's'} added to ${target.name}`, 'success');
        },
        onError: toastError,
      },
    );
  };

  const makeList = async () => {
    setMaking(true);
    try {
      const made = await api.post<List>('/api/lists', { name: 'Shopping', type: 'shopping', icon: '🛒' });
      await qc.invalidateQueries({ queryKey: ['lists'] });
      setListId(made.id);
    } catch (err) {
      toastError(err);
    } finally {
      setMaking(false);
    }
  };

  const sendLabel = justSent ? 'Added' : target ? `Add ${chosen.length} item${chosen.length === 1 ? '' : 's'} to ${target.name}` : 'Add to a list';
  const canSend = !isDisplay && listsOn && !!plan && lines.length > 0;

  return (
    <Page
      title="Shopping"
      subtitle={`For the meals from ${niceDate(from)} to ${niceDate(to)}`}
      className="meals"
      actions={
        canSend && target ? (
          <Button variant="primary" icon={justSent ? <Check size={18} /> : <ListPlus size={18} />} onClick={sendAll} disabled={justSent || chosen.length === 0} loading={send.isPending}>
            {sendLabel}
          </Button>
        ) : undefined
      }
    >
      {!isDisplay && <MealsTabs />}

      <Card className="meals-range">
        <div className="meals-range__dates">
          <Field label="From">
            <TextInput type="date" value={from} onChange={(e) => isDate(e.target.value) && setRange(e.target.value, to)} />
          </Field>
          <Field label="To">
            <TextInput type="date" value={to} min={from} onChange={(e) => isDate(e.target.value) && setRange(from, e.target.value)} />
          </Field>
        </div>
        <div className="meals-chips">
          <Chip selected={from === today && to === plusDays(weekStart, 6)} onClick={() => setRange(today, plusDays(weekStart, 6))}>
            Rest of this week
          </Chip>
          <Chip selected={from === plusDays(weekStart, 7) && to === plusDays(weekStart, 13)} onClick={() => setRange(plusDays(weekStart, 7), plusDays(weekStart, 13))}>
            Next week
          </Chip>
          <Chip selected={from === today && to === plusDays(today, 13)} onClick={() => setRange(today, plusDays(today, 13))}>
            Next two weeks
          </Chip>
        </div>
      </Card>

      {shopping.isLoading && <LoadingBlock label="Adding up the ingredients…" />}
      {shopping.isError && <EmptyState icon="🧺" title="The shopping would not load" body="Check your connection and try again." action={<Button onClick={() => shopping.refetch()}>Try again</Button>} />}

      {plan && lines.length === 0 && (
        <EmptyState
          icon="🧺"
          title={plan.mealCount === 0 ? 'No meals planned for these days' : 'Nothing to buy'}
          body={
            plan.mealCount === 0
              ? 'Plan some meals and Homewick works out the shopping for you.'
              : `The meals planned (${plan.freeTextMeals.join(', ')}) have no recipe, so there are no ingredients to add up.`
          }
          action={<Button onClick={() => navigate('/meals')}>Go to the plan</Button>}
        />
      )}

      {plan && lines.length > 0 && (
        <>
          <p className="muted meals-shopsummary">
            {plan.mealCount} meal{plan.mealCount === 1 ? '' : 's'} planned.
            {plan.freeTextMeals.length > 0 ? ` Nothing to buy for ${plan.freeTextMeals.join(', ')}.` : ''} Things you already have are left unticked; things you may have stay ticked, so check the cupboard.
          </p>

          {plan.sections.map((section) => (
            <Card key={section.section} className="meals-shopsection">
              <h3>{section.label}</h3>
              <ul>
                {section.lines.map((line) => {
                  const on = ticked(line);
                  return (
                    <li key={line.key} className={clsx('meals-shopline', !on && 'is-off')}>
                      <Checkbox
                        checked={on}
                        onChange={(v) => toggle(line, v)}
                        label={
                          <span className="meals-shopline__text">
                            <span>
                              <strong>{line.name}</strong>
                              {line.buyText && <span className="meals-shopline__amount"> {line.buyText}</span>}
                              {line.optional && <span className="muted"> (optional)</span>}
                            </span>
                            {line.have && (
                              <span className="meals-shopline__have">
                                {line.have.covers === 'all' ? 'You have this' : line.have.covers === 'some' ? `You have some, need ${line.quantityText} in all` : 'You may have this'} — {line.have.quantityText ? `${line.have.quantityText} ` : ''}
                                in the {PLACE_LABEL[line.have.place].toLowerCase()}
                              </span>
                            )}
                            <span className="muted meals-shopline__for">For {line.usedIn.join(', ')}</span>
                            {line.dietNote && (
                              <span className="meals-warning meals-warning--allergy" style={{ margin: 0 }}>
                                {line.dietNote} — check the label, or leave it out
                              </span>
                            )}
                          </span>
                        }
                      />
                      {line.estimatedPrice !== null ? (
                        isAdult ? (
                          <button type="button" className="meals-shopline__price" title="Change the price Homewick uses" onClick={() => setPricing({ name: line.name, unit: line.unit })}>
                            {line.priceRough ? '~' : ''}
                            {pounds(line.estimatedPrice)}
                          </button>
                        ) : (
                          <span className="meals-shopline__price">
                            {line.priceRough ? '~' : ''}
                            {pounds(line.estimatedPrice)}
                          </span>
                        )
                      ) : isAdult ? (
                        <button type="button" className="meals-shopline__price meals-shopline__price--none" onClick={() => setPricing({ name: line.name, unit: line.unit })}>
                          Add price
                        </button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </Card>
          ))}

          <Card className="meals-shoptotal">
            <p>
              <strong>
                {chosen.length} item{chosen.length === 1 ? '' : 's'} · about {roughPounds(total)}
              </strong>
              <span className="muted">
                {' '}
                {plan.rough ? 'Prices marked ~ are rough guides from typical UK prices.' : ''}
                {unpriced > 0 ? ` ${unpriced} item${unpriced === 1 ? ' has' : 's have'} no price yet.` : ''}
              </span>
            </p>
            {canSend &&
              (openLists.length === 0 ? (
                <div className="meals-shoptotal__send">
                  <span className="muted">You have no lists yet.</span>
                  <Button onClick={makeList} loading={making}>
                    Make a Shopping list
                  </Button>
                </div>
              ) : (
                <div className="meals-shoptotal__send">
                  <Field label="Send to">
                    <Select
                      value={target?.id ?? ''}
                      onChange={(e) => {
                        setJustSent(false);
                        setListId(e.target.value || null);
                      }}
                    >
                      {openLists.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.icon} {l.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Button variant="primary" icon={justSent ? <Check size={18} /> : <ListPlus size={18} />} onClick={sendAll} disabled={justSent || chosen.length === 0 || !target} loading={send.isPending}>
                    {sendLabel}
                  </Button>
                </div>
              ))}
            {!isDisplay && !listsOn && <p className="muted">Lists are switched off, so this shopping cannot be sent to a list. An admin can turn Lists back on in Settings.</p>}
            {sentTo && (
              <p className="meals-note">
                Added to {sentTo.name}. <Link to={`/lists/${sentTo.id}`}>Open the list</Link>
              </p>
            )}
          </Card>
        </>
      )}

      <PriceModal target={pricing} onClose={() => setPricing(null)} />
    </Page>
  );
}
