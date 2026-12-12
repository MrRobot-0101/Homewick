import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import clsx from 'clsx';
import { ChefHat, ChevronLeft, ChevronRight, Clock, Copy, Ellipsis, MessageCircleHeart, Plus, ShoppingBasket, Sparkles, Trash2, Users, X } from 'lucide-react';
import type { IsoDate, MealRequest, MealSlot, MealWeek, PlannedMeal } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap, useSettings } from '../../lib/hooks';
import { Avatar, Button, Card, EmptyState, IconButton, LoadingBlock, Modal, Page, confirmDialog, toast, toastError } from '../../ui';
import { useClearWeek, useCopyWeek, useDeclineRequest, useDeleteRequest, useDismissNotice, usePlanRequest, useRecipes, useWeek } from './api';
import { dayName, mealEmoji, minutesText, plusDays, roughPounds, shortDay, SLOT_LABEL, todayIso, weekDays, weekLabel, weekStartFor } from './format';
import { MealSheet, type MealTarget } from './MealSheet';
import { MealsTabs, SafetyNote, SafetyTip, Warnings } from './parts';
import { PlanWizard } from './PlanWizard';
import { RequestSheet } from './RequestSheet';

/** The weekly planner: one card per day, tonight picked out, quick to fill on a phone. */
export function PlanPage() {
  const { isAdult, isDisplay, me } = useAuth();
  const settings = useSettings();
  const navigate = useNavigate();
  const weekStartsOn = settings?.weekStartsOn === 0 ? 0 : 1;
  const today = todayIso();
  const [weekStart, setWeekStart] = useState<IsoDate | null>(null);
  // A link from search ("/meals?week=2026-12-09") opens the week that day is in.
  const [params] = useSearchParams();
  const linked = params.get('week');
  const fromLink = linked && /^\d{4}-\d{2}-\d{2}$/.test(linked) ? weekStartFor(linked, weekStartsOn) : null;
  const start = weekStart ?? fromLink ?? weekStartFor(today, weekStartsOn);
  const week = useWeek(start);
  const recipes = useRecipes();
  const members = useMemberMap();

  const [target, setTarget] = useState<MealTarget | null>(null);
  const [wizard, setWizard] = useState(false);
  const [more, setMore] = useState(false);
  const [asking, setAsking] = useState(false);
  const [placing, setPlacing] = useState<MealRequest | null>(null);

  const copyWeek = useCopyWeek();
  const clearWeek = useClearWeek();
  const deleteRequest = useDeleteRequest();
  const declineRequest = useDeclineRequest();
  const dismissNotice = useDismissNotice();
  const planRequest = usePlanRequest();

  const decline = async (r: MealRequest, who: string) => {
    if (!(await confirmDialog({ title: `Not this time?`, body: `${r.title} comes off the requests and ${who} gets a kind note. The plan stays as it is.`, confirmLabel: 'Not this time' }))) return;
    declineRequest.mutate({ id: r.id }, { onSuccess: () => toast(`Let ${who} know`, 'success'), onError: toastError });
  };

  const data = week.data;
  const slots: MealSlot[] = data?.slots ?? ['dinner'];
  const byKey = useMemo(() => new Map((data?.meals ?? []).map((m) => [`${m.date}|${m.slot}`, m])), [data]);
  const isThisWeek = start === weekStartFor(today, weekStartsOn);
  const goToThisWeek = () => setWeekStart(weekStartFor(today, weekStartsOn));
  const noRecipes = recipes.data?.length === 0;

  const copyLastWeek = async () => {
    setMore(false);
    try {
      const { copied } = await copyWeek.mutateAsync({ fromWeekStart: plusDays(start, -7), toWeekStart: start });
      toast(copied ? `Copied ${copied} meal${copied === 1 ? '' : 's'} from last week` : 'Nothing to copy — last week was empty, or this week is already full', copied ? 'success' : 'info');
    } catch (err) {
      toastError(err);
    }
  };
  const clear = async () => {
    setMore(false);
    if (!(await confirmDialog({ title: 'Clear this week?', body: `Every meal planned for ${weekLabel(start)} will be removed.`, confirmLabel: 'Clear the week', danger: true }))) return;
    try {
      const { removed } = await clearWeek.mutateAsync({ from: start, to: plusDays(start, 6) });
      toast(removed ? `Removed ${removed} meal${removed === 1 ? '' : 's'}` : 'The week was already empty');
    } catch (err) {
      toastError(err);
    }
  };

  const open = (date: IsoDate, slot: MealSlot, meal?: PlannedMeal) => {
    if (isAdult) setTarget({ date, slot, meal });
    else if (meal?.recipeId) navigate(`/meals/recipes/${meal.recipeId}`);
  };

  return (
    <Page
      title="Meals"
      subtitle={isThisWeek ? 'This week' : weekLabel(start)}
      className="meals"
      actions={
        isAdult ? (
          <>
            <Button variant="primary" icon={<Sparkles size={18} />} onClick={() => setWizard(true)}>
              Plan my week
            </Button>
            <IconButton label="More" variant="solid" onClick={() => setMore(true)}>
              <Ellipsis size={20} />
            </IconButton>
          </>
        ) : !isDisplay ? (
          <Button variant="primary" icon={<MessageCircleHeart size={18} />} onClick={() => setAsking(true)}>
            I’d like…
          </Button>
        ) : undefined
      }
    >
      {!isDisplay && <MealsTabs />}

      <div className="meals-weeknav">
        <IconButton label="Previous week" variant="solid" onClick={() => setWeekStart(plusDays(start, -7))}>
          <ChevronLeft size={20} />
        </IconButton>
        <div className="meals-weeknav__label">
          <strong>{weekLabel(start)}</strong>
          {!isThisWeek && (
            <button type="button" className="meals-linkbtn" onClick={goToThisWeek}>
              Back to this week
            </button>
          )}
        </div>
        <IconButton label="Next week" variant="solid" onClick={() => setWeekStart(plusDays(start, 7))}>
          <ChevronRight size={20} />
        </IconButton>
      </div>

      {week.isLoading && <LoadingBlock label="Fetching the plan…" />}
      {week.isError && <EmptyState icon="🍽️" title="The plan would not load" body="Check your connection and try again." action={<Button onClick={() => week.refetch()}>Try again</Button>} />}

      {data && (
        <>
          <CostBar week={data} />

          {isAdult && (data.notices ?? []).length > 0 && (
            <Card className="meals-requests">
              <h3>Worth knowing</h3>
              <ul>
                {data.notices!.map((n) => (
                  <li key={n.id}>
                    <span className="meals-requests__text">
                      <strong>{n.message}</strong>
                      <span className="muted">Tap a meal to choose who is eating.</span>
                    </span>
                    <IconButton label="Dismiss this notice" size="sm" onClick={() => dismissNotice.mutate(n.id, { onError: toastError })}>
                      <X size={16} />
                    </IconButton>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {data.requests.length > 0 && !isDisplay && (
            <Card className="meals-requests">
              <h2 className="meals-requests__title">Requests</h2>
              <ul>
                {data.requests.map((r) => {
                  const who = r.memberId ? members.get(r.memberId) : null;
                  const mine = r.memberId === me?.id;
                  return (
                    <li key={r.id}>
                      <Avatar member={who} size={32} />
                      <span className="meals-requests__text">
                        <strong>
                          {mine ? 'You' : (who?.name ?? 'Someone')} would like {r.title}
                        </strong>
                        {r.note && <span className="muted">“{r.note}”</span>}
                        {(r.warnings?.length ?? 0) > 0 && <Warnings warnings={r.warnings!} compact />}
                      </span>
                      {isAdult && (
                        <Button size="sm" variant="primary" onClick={() => setPlacing(r)}>
                          Add to plan
                        </Button>
                      )}
                      {isAdult && !mine && r.memberId ? (
                        <Button size="sm" onClick={() => decline(r, who?.name ?? 'them')}>
                          Not this time
                        </Button>
                      ) : (
                        (isAdult || mine) && (
                          <IconButton label={mine ? 'Take back this request' : 'Dismiss this request'} size="sm" onClick={() => deleteRequest.mutate(r.id, { onError: toastError })}>
                            <X size={16} />
                          </IconButton>
                        )
                      )}
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}

          {data.meals.length === 0 && isAdult && (
            <Card className="meals-hint">
              <span className="meals-hint__emoji" aria-hidden>
                🧑‍🍳
              </span>
              <div>
                <strong>Nothing planned for this week yet</strong>
                <p className="muted">
                  {noRecipes
                    ? 'Add a few recipes, then let Homewick plan the week.'
                    : 'Tap a day to add a meal, or let Homewick plan the week.'}
                </p>
                <div className="meals-hint__actions">
                  {noRecipes ? (
                    <Button variant="primary" icon={<ChefHat size={18} />} onClick={() => navigate('/meals/recipes')}>
                      Add recipes
                    </Button>
                  ) : (
                    <Button variant="primary" icon={<Sparkles size={18} />} onClick={() => setWizard(true)}>
                      Plan my week
                    </Button>
                  )}
                  <Button icon={<Copy size={18} />} onClick={copyLastWeek}>
                    Copy last week
                  </Button>
                </div>
              </div>
            </Card>
          )}

          <ol className="meals-week">
            {weekDays(start).map((date) => (
              <li key={date} className={clsx('meals-day', date === today && 'is-today', date < today && 'is-past')}>
                <header className="meals-day__head">
                  <span className="meals-day__name">{dayName(date)}</span>
                  <span className="meals-day__date">{shortDay(date).split(' ')[1]}</span>
                  {date === today && <span className="meals-day__badge">{byKey.get(`${date}|dinner`) ? 'Tonight' : 'Today'}</span>}
                </header>
                <div className="meals-day__slots">
                  {slots.map((slot) => {
                    const meal = byKey.get(`${date}|${slot}`);
                    if (!meal) {
                      return isAdult ? (
                        <button key={slot} type="button" className="meals-slot meals-slot--empty" onClick={() => open(date, slot)}>
                          <Plus size={18} aria-hidden />
                          <span>Add {SLOT_LABEL[slot].toLowerCase()}</span>
                        </button>
                      ) : (
                        <div key={slot} className="meals-slot meals-slot--none">
                          {slots.length > 1 && <span className="meals-slot__label">{SLOT_LABEL[slot]}</span>}
                          <span className="muted">Nothing planned</span>
                        </div>
                      );
                    }
                    const cook = meal.cookId ? members.get(meal.cookId) : null;
                    const clickable = isAdult || !!meal.recipeId;
                    const Tag = clickable && !isDisplay ? 'button' : 'div';
                    const loud = date >= today && meal.warnings.some((w) => w.kind === 'allergy' || w.kind === 'unchecked');
                    // The quiet reminder sits beside the card as a tap-to-show shield (a button can't hold another
                    // button). The wall display can't be tapped, so it keeps the written line.
                    const tip = !loud && !isDisplay && date >= today && meal.safetyNote ? meal.safetyNote : null;
                    const card = (
                      <Tag key={slot} type={Tag === 'button' ? 'button' : undefined} className={clsx('meals-slot', loud && 'meals-slot--allergy', tip && 'meals-slot--tip')} onClick={Tag === 'button' ? () => open(date, slot, meal) : undefined}>
                        <span className="meals-slot__emoji" aria-hidden>
                          {mealEmoji(meal.title)}
                        </span>
                        <span className="meals-slot__body">
                          {slots.length > 1 && <span className="meals-slot__label">{SLOT_LABEL[slot]}</span>}
                          <strong className="meals-slot__title">{meal.title}</strong>
                          <span className="meals-slot__meta">
                            {meal.recipe?.totalMinutes != null && (
                              <span>
                                <Clock size={13} aria-hidden /> {minutesText(meal.recipe.totalMinutes)}
                              </span>
                            )}
                            <span>
                              <Users size={13} aria-hidden />{' '}
                              {meal.eaterIds.length ? meal.eaterIds.map((id) => members.get(id)?.name ?? '').filter(Boolean).join(', ') : meal.unassigned ? 'Nobody yet' : `for ${meal.servings}`}
                            </span>
                            {meal.note && <span className="meals-slot__note">{meal.note}</span>}
                          </span>
                          {/* Past meals have been eaten: their warnings are only noise now (someone may have joined since). */}
                          {date >= today && <Warnings warnings={meal.warnings} checkLabel={meal.checkLabel} compact />}
                          {/* The loud warnings already say it; otherwise (and always on the wall display) the plain reminder. */}
                          {!loud && isDisplay && date >= today && <SafetyNote text={meal.safetyNote} compact />}
                        </span>
                        {cook && (
                          <span className="meals-slot__cook" title={`${cook.name} is cooking`}>
                            <Avatar member={cook} size={30} />
                            <span className="meals-slot__cookname">
                              {cook.name}
                              <span className="sr-only"> is cooking</span>
                            </span>
                          </span>
                        )}
                      </Tag>
                    );
                    return tip ? (
                      <div key={slot} className="meals-slotwrap">
                        {card}
                        <SafetyTip text={tip} className="meals-slotwrap__tip" />
                      </div>
                    ) : (
                      card
                    );
                  })}
                </div>
              </li>
            ))}
          </ol>
        </>
      )}

      <MealSheet target={target} weekStart={start} onClose={() => setTarget(null)} />
      {wizard && <PlanWizard weekStart={start} slots={slots} onClose={() => setWizard(false)} />}
      <RequestSheet open={asking} onClose={() => setAsking(false)} />

      <Modal open={more} onClose={() => setMore(false)} title="This week" size="sm">
        <div className="meals-menu">
          <button type="button" onClick={copyLastWeek}>
            <Copy size={20} aria-hidden />
            <span>
              <strong>Copy last week</strong>
              <span className="muted">Fills the empty days with what you had last week</span>
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMore(false);
              navigate(`/meals/shopping?from=${start < today && isThisWeek ? today : start}&to=${plusDays(start, 6)}`);
            }}
          >
            <ShoppingBasket size={20} aria-hidden />
            <span>
              <strong>Shopping list for this week</strong>
              <span className="muted">Everything the planned meals need</span>
            </span>
          </button>
          <button type="button" onClick={() => { setMore(false); setAsking(true); }}>
            <MessageCircleHeart size={20} aria-hidden />
            <span>
              <strong>Ask for a meal</strong>
              <span className="muted">Leave a request for whoever plans the week</span>
            </span>
          </button>
          <button type="button" className="is-danger" onClick={clear}>
            <Trash2 size={20} aria-hidden />
            <span>
              <strong>Clear this week</strong>
              <span className="muted">Remove every planned meal</span>
            </span>
          </button>
        </div>
      </Modal>

      <Modal open={!!placing} onClose={() => setPlacing(null)} title={placing ? `When shall we have ${placing.title}?` : ''} size="sm">
        <div className="meals-daypick">
          {weekDays(start)
            .filter((d) => d >= today || !isThisWeek)
            .map((d) => {
              const taken = byKey.get(`${d}|dinner`);
              return (
                <button
                  key={d}
                  type="button"
                  disabled={planRequest.isPending}
                  onClick={() =>
                    placing &&
                    planRequest.mutate(
                      { id: placing.id, date: d, slot: 'dinner' },
                      {
                        onSuccess: (meal) => {
                          setPlacing(null);
                          toast(`${meal.title} is on for ${dayName(d)}`, 'success');
                        },
                        onError: toastError,
                      },
                    )
                  }
                >
                  <strong>{dayName(d)}</strong>
                  <span className="muted">{taken ? `instead of ${taken.title}` : 'free'}</span>
                </button>
              );
            })}
        </div>
      </Modal>
    </Page>
  );
}

/** The week's estimated cost, against the budget when there is one. */
function CostBar({ week }: { week: MealWeek }) {
  const { cost } = week;
  const money = cost.moneyWeekly ?? null;
  if (!cost.knownMeals && cost.weeklyBudget === null && !money) return null;
  const budget = cost.weeklyBudget;
  const over = budget !== null && cost.estimated > budget;
  const share = budget ? Math.min(100, (cost.estimated / budget) * 100) : 0;
  return (
    <div className={clsx('meals-cost', over && 'is-over')}>
      <div className="meals-cost__line">
        <span>
          <strong>About {roughPounds(cost.estimated)}</strong>
          {budget !== null ? ` of your ${roughPounds(budget)} weekly budget` : ' for the meals planned'}
        </span>
        <span className="muted">
          {cost.knownMeals < cost.plannedMeals ? `${cost.knownMeals} of ${cost.plannedMeals} meals costed` : cost.rough ? 'rough estimate' : ''}
        </span>
      </div>
      {budget !== null && (
        <div className="meals-cost__track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share)} aria-label="Share of the weekly budget">
          <span style={{ width: `${share}%` }} />
        </div>
      )}
      {over && <p className="meals-cost__over">About {roughPounds(cost.estimated - budget!)} over the budget.</p>}
      {/* The same weekly figure the Money page counts, so the two never disagree. */}
      {money && money.estimated && <p className="muted meals-cost__money">Money counts about {roughPounds(money.amount)} a week for food, from your recent meal plans.</p>}
    </div>
  );
}
