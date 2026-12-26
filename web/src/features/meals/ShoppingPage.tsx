import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import clsx from 'clsx';
import { isValid, parseISO } from 'date-fns';
import { useQueryClient } from '@tanstack/react-query';
import { Check, ListPlus } from 'lucide-react';
import type { ID, IsoDate, List, ShoppingAddInput, ShoppingAddResult, ShoppingLine, ShoppingPlan } from '@homewick/shared';
import { api, ApiRequestError, readFailed } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useSettings } from '../../lib/hooks';
import { useModuleEnabled } from '../../shell/areas';
import { Button, Card, Checkbox, Chip, EmptyState, Field, LoadingBlock, Page, Select, TextInput, toast, toastError } from '../../ui';
import { useAddShopping, useLists, useMealSettings, useShopping } from './api';
import { dayAndDate, daysText, lastShoppingDay, niceDate, PLACE_LABEL, plusDays, pounds, roughPounds, todayIso, weekStartFor } from './format';
import { MealsTabs } from './parts';
import { PriceModal, type PriceTarget } from './PriceModal';

const isDate = (s: string | null): s is IsoDate => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && isValid(parseISO(s));

/** "Fajitas", "Fajitas and Roast chicken", "Fajitas, Soup and Roast chicken". */
const listOf = (names: string[]) => (names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

const things = (n: number) => `${n} thing${n === 1 ? '' : 's'}`;

/** "Added 12 things to Shopping. 3 were already on it." */
export function addedText(r: ShoppingAddResult): string {
  if (r.added === 0) return r.alreadyOn === 1 ? `It was already on ${r.listName}.` : `All ${r.alreadyOn} were already on ${r.listName}.`;
  const already = r.alreadyOn === 0 ? '' : ` ${r.alreadyOn} ${r.alreadyOn === 1 ? 'was' : 'were'} already on it.`;
  return `Added ${things(r.added)} to ${r.listName}.${already}`;
}

/** "Next shop: Saturday 19 December". */
function shopTitle(shop: NonNullable<ShoppingPlan['shop']>): string {
  if (shop.which === 'next') return `Next week’s shop: ${dayAndDate(shop.day)}`;
  return `${shop.isToday ? 'Today’s shop' : 'Next shop'}: ${dayAndDate(shop.day)}`;
}

/** A choice of shop that says whether it is the one showing. */
function ShopChoice({ on, onClick, children }: { on: boolean; onClick: () => void; children: string }) {
  return (
    <button type="button" className={clsx('h-chip h-chip--clickable', on && 'is-selected')} aria-pressed={on} onClick={onClick}>
      {children}
    </button>
  );
}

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
  const asked = isDate(params.get('to')) && params.get('to')! >= from ? params.get('to')! : plusDays(weekStart, 6) > from ? plusDays(weekStart, 6) : plusDays(from, 6);
  const to = asked > lastShoppingDay(from) ? lastShoppingDay(from) : asked;
  const setRange = (f: IsoDate, t: IsoDate) => setParams({ from: f, to: t < f ? f : t }, { replace: true });

  // With a shopping day set, the page opens on the next shop; picking dates (or a link with dates) shows those instead.
  const shopDay = mealSettings.data?.shoppingDay ?? null;
  const shopMode = shopDay !== null && !isDate(params.get('from'));
  const which: 'this' | 'next' = params.get('shop') === 'next' ? 'next' : 'this';
  const setShop = (w: 'this' | 'next') => setParams(w === 'next' ? { shop: 'next' } : {}, { replace: true });
  const rangeKey = shopMode ? `shop:${which}` : `${from}/${to}`;

  // Wait for the meal settings, so the page does not load one range and then jump to another.
  const shopping = useShopping(shopMode ? { shop: which } : { from, to }, !mealSettings.isLoading);
  const listsOn = useModuleEnabled()('lists');
  const lists = useLists(listsOn);
  const send = useAddShopping();

  /** Ticks the person changed, on top of what Homewick suggests. */
  const [overrides, setOverrides] = useState<Map<string, boolean>>(new Map());
  const [listId, setListId] = useState<ID | null>(null);
  const [pricing, setPricing] = useState<PriceTarget | null>(null);
  const [result, setResult] = useState<ShoppingAddResult | null>(null);
  const [making, setMaking] = useState(false);
  /** True straight after a send, until the range, the ticks or the list change — so a second tap cannot double everything. */
  const [justSent, setJustSent] = useState(false);

  useEffect(() => {
    setOverrides(new Map());
    setResult(null);
    setJustSent(false);
  }, [rangeKey]);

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
    // Not while the lines on screen are still the last range's, waiting for the new ones.
    if (!target || chosen.length === 0 || justSent || send.isPending || shopping.isPlaceholderData) return;
    const sentKeys = chosen.map(({ line }) => line.key);
    const items: ShoppingAddInput['items'] = chosen.map(({ line, listSection }) => ({
      text: line.name.charAt(0).toUpperCase() + line.name.slice(1),
      quantity: line.buyText,
      ...(listSection ? { section: listSection } : {}),
      notes: [line.checkOnly ? 'Check you have some' : '', line.usedIn.length ? `For ${line.usedIn.slice(0, 3).join(', ')}${line.usedIn.length > 3 ? '…' : ''}` : ''].filter(Boolean).join('. '),
    }));
    send.mutate(
      { listId: target.id, items },
      {
        onSuccess: (done) => {
          setResult(done);
          setJustSent(true);
          // What went on the list is unticked here, so pressing again cannot add it twice.
          setOverrides((old) => {
            const next = new Map(old);
            for (const key of sentKeys) next.set(key, false);
            return next;
          });
          toast(addedText(done), 'success');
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

  const sendLabel = justSent ? 'Added' : target ? `Add ${things(chosen.length)} to ${target.name}` : 'Add to a list';
  const sendOff = justSent || chosen.length === 0 || !target || shopping.isPlaceholderData;
  const canSend = !isDisplay && listsOn && !!plan && lines.length > 0;

  return (
    <Page
      title="Shopping"
      subtitle={shopMode ? undefined : `For the meals from ${niceDate(from)} to ${niceDate(to)}`}
      className="meals"
      actions={
        canSend && target ? (
          <Button variant="primary" icon={justSent ? <Check size={18} /> : <ListPlus size={18} />} className="meals-addbtn" onClick={sendAll} disabled={sendOff} loading={send.isPending}>
            {sendLabel}
          </Button>
        ) : undefined
      }
    >
      {!isDisplay && <MealsTabs />}

      {shopMode ? (
        <Card className="meals-range meals-shopday">
          {plan?.shop ? (
            <div>
              <h2 className="meals-shopday__title">{shopTitle(plan.shop)}</h2>
              <p className="meals-shopday__days">For meals from {daysText(plan.from, plan.to)}</p>
            </div>
          ) : (
            <p className="muted">Finding the next shopping day…</p>
          )}
          <div className="meals-chips" role="group" aria-label="Which shop">
            <ShopChoice on={which === 'this'} onClick={() => setShop('this')}>
              This week
            </ShopChoice>
            <ShopChoice on={which === 'next'} onClick={() => setShop('next')}>
              Next week
            </ShopChoice>
            <ShopChoice on={false} onClick={() => (plan ? setRange(plan.from, plan.to) : setRange(from, to))}>
              Choose dates
            </ShopChoice>
          </div>
        </Card>
      ) : (
        <Card className="meals-range">
          <div className="meals-range__dates">
            <Field label="From">
              <TextInput type="date" value={from} onChange={(e) => isDate(e.target.value) && setRange(e.target.value, to)} />
            </Field>
            <Field label="To">
              <TextInput type="date" value={to} min={from} max={lastShoppingDay(from)} onChange={(e) => isDate(e.target.value) && setRange(from, e.target.value)} />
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
            {shopDay !== null && <Chip onClick={() => setShop('this')}>Back to shopping day</Chip>}
          </div>
        </Card>
      )}

      {result && (
        <p className="meals-note meals-shopday__result" role="status">
          {addedText(result)} <Link to={`/lists/${result.listId}`}>Open {result.listName}</Link>
        </p>
      )}

      {shopping.isLoading && <LoadingBlock label="Adding up the ingredients…" />}
      {readFailed(shopping) && <EmptyState icon="🧺" title="The shopping would not load" body={shopping.error instanceof ApiRequestError && shopping.error.status === 400 ? shopping.error.message : 'Check your connection and try again.'} action={<Button onClick={() => shopping.refetch()}>Try again</Button>} />}

      {plan && lines.length === 0 && (
        <EmptyState
          icon="🧺"
          title={plan.mealCount === 0 ? 'No meals planned for these days' : 'Nothing to buy'}
          body={plan.mealCount === 0 ? 'Plan some meals first.' : `No recipe for ${plan.freeTextMeals.join(', ')}.`}
          action={<Button onClick={() => navigate('/meals')}>Go to the plan</Button>}
        />
      )}

      {plan && lines.length > 0 && (
        <>
          <p className="muted meals-shopsummary">
            {plan.mealCount} meal{plan.mealCount === 1 ? '' : 's'} planned.
            {plan.freeTextMeals.length > 0 ? ` Nothing to buy for ${plan.freeTextMeals.join(', ')}.` : ''} What you have is unticked.
          </p>
          {(plan.earlierMeals?.length ?? 0) > 0 && (
            <p className="meals-note">
              Counting what {listOf(plan.earlierMeals!)} will use from the cupboard before then.
            </p>
          )}

          {plan.sections.map((section) => (
            <Card key={section.section} className="meals-shopsection">
              <h2 className="meals-shopsection__title">{section.label}</h2>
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
                              {line.checkOnly && <span className="meals-shopline__amount"> — check you have some</span>}
                              {line.optional && <span className="muted"> (optional)</span>}
                            </span>
                            {line.have && (
                              <span className="meals-shopline__have">
                                {line.have.covers === 'all' ? 'You have this' : line.have.covers === 'some' ? `You have some, need ${line.quantityText} in all` : 'You may have this'} — {line.have.quantityText ? `${line.have.quantityText} ` : ''}
                                in the {PLACE_LABEL[line.have.place].toLowerCase()}
                              </span>
                            )}
                            {(line.usedEarlier?.length ?? 0) > 0 && <span className="muted meals-shopline__for">{listOf(line.usedEarlier!)} will use some first</span>}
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
                {things(chosen.length)} · about {roughPounds(total)}
              </strong>
              <span className="muted">
                {' '}
                {plan.rough ? '~ means a rough guide.' : ''}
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
                  <Button variant="primary" icon={justSent ? <Check size={18} /> : <ListPlus size={18} />} className="meals-addbtn" onClick={sendAll} disabled={sendOff} loading={send.isPending}>
                    {sendLabel}
                  </Button>
                </div>
              ))}
            {!isDisplay && !listsOn && <p className="muted">Lists are switched off.</p>}
          </Card>
        </>
      )}

      <PriceModal target={pricing} onClose={() => setPricing(null)} />
    </Page>
  );
}
