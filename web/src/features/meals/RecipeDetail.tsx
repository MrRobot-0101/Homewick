import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import clsx from 'clsx';
import { CalendarPlus, Check, ChefHat, ChevronLeft, Clock, ExternalLink, Heart, MessageCircleHeart, Pencil, Trash2, Users } from 'lucide-react';
import type { IsoDate, Recipe } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap, useSettings } from '../../lib/hooks';
import { Button, Card, EmptyState, IconButton, LoadingBlock, Modal, Page, confirmDialog, toast, toastError } from '../../ui';
import { Attachments } from '../attachments/Attachments';
import { useDeleteRecipe, useLabelsChecked, useMarkCooked, useMyFavourite, useRecipe, useSetMeal, useSuitability, useUpdateRecipe, useWeek } from './api';
import { dayName, FLAG_LABEL, ingredientText, longDate, minutesText, niceDate, plusDays, pounds, todayIso, weekStartFor } from './format';
import { AllergyInfoLine, CheckLabel, LABEL_CAVEAT, MealsTabs, Pill, Stars, Stepper, Warnings } from './parts';
import { PriceModal, type PriceTarget } from './PriceModal';
import { RecipeEditor } from './RecipeEditor';
import { RequestSheet } from './RequestSheet';

/** One recipe: scale it, cook it, plan it. */
export function RecipeDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { isAdult, isDisplay, me } = useAuth();
  const recipe = useRecipe(id);
  const suitability = useSuitability();
  const myFavourite = useMyFavourite();
  const update = useUpdateRecipe();
  const remove = useDeleteRecipe();
  const cooked = useMarkCooked();
  const labels = useLabelsChecked();
  const memberMap = useMemberMap();

  const [servings, setServings] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [asking, setAsking] = useState(false);
  const [pricing, setPricing] = useState<PriceTarget | null>(null);

  const r = recipe.data;
  if (recipe.isLoading) {
    return (
      <Page title="Recipe" className="meals">
        <LoadingBlock label="Fetching the recipe…" />
      </Page>
    );
  }
  if (!r) {
    return (
      <Page title="Recipe" className="meals">
        <EmptyState icon="📖" title="That recipe is not here" body="It may have been removed." action={<Button onClick={() => navigate('/meals/recipes')}>Back to recipes</Button>} />
      </Page>
    );
  }

  const makes = servings ?? r.servings;
  const factor = makes / r.servings;
  const mine = !!me && r.favouriteOf.includes(me.id);
  const warnings = suitability.data?.[r.id] ?? [];

  const del = async () => {
    if (!(await confirmDialog({ title: `Delete ${r.title}?`, body: 'It comes off any days it is planned for from today on (days already past stay as history). You can put it back from Recently deleted for a while.', confirmLabel: 'Delete recipe', danger: true }))) return;
    remove.mutate(r.id, {
      onSuccess: (res) => {
        toast(res.removedMeals ? `Recipe deleted, and taken off ${res.removedMeals} planned meal${res.removedMeals === 1 ? '' : 's'}` : 'Recipe deleted');
        navigate('/meals/recipes');
      },
      onError: toastError,
    });
  };

  return (
    <Page
      title={r.title}
      subtitle={r.description || undefined}
      className="meals"
      actions={
        <>
          {!isDisplay && (
            <IconButton label={mine ? 'Remove from my favourites' : 'Add to my favourites'} variant="solid" className={clsx('meals-heart', mine && 'is-on')} onClick={() => myFavourite.mutate({ id: r.id, favourite: !mine }, { onError: toastError })}>
              <Heart size={20} />
            </IconButton>
          )}
          {isAdult && (
            <IconButton label="Edit recipe" variant="solid" onClick={() => setEditing(true)}>
              <Pencil size={18} />
            </IconButton>
          )}
          {r.steps.length > 0 && !isDisplay && (
            <Button variant="primary" icon={<ChefHat size={18} />} onClick={() => navigate(`/meals/recipes/${r.id}/cook?servings=${makes}`)}>
              Cook
            </Button>
          )}
        </>
      }
    >
      {!isDisplay && <MealsTabs />}
      <Link to="/meals/recipes" className="meals-back">
        <ChevronLeft size={18} aria-hidden /> All recipes
      </Link>

      <div className="meals-facts">
        {r.totalMinutes !== null && (
          <span>
            <Clock size={16} aria-hidden /> {minutesText(r.totalMinutes)}
            {r.prepMinutes !== null && r.cookMinutes !== null && r.prepMinutes > 0 && r.cookMinutes > 0 ? ` (${r.prepMinutes} to get ready, ${r.cookMinutes} cooking)` : ''}
          </span>
        )}
        <span>
          <Users size={16} aria-hidden /> Serves {r.servings}
        </span>
        {r.favourite && <Pill tone="accent" icon={<Heart size={13} aria-hidden />}>Family favourite</Pill>}
        <Stars value={r.rating} />
        {r.tags.map((t) => (
          <Pill key={t}>{t}</Pill>
        ))}
      </div>

      <Warnings warnings={warnings} checkLabel={r.checkLabel} />

      <div className="meals-detail">
        <Card className="meals-detail__ingredients">
          <div className="meals-sheet__row">
            <div className="meals-sheet__label">
              <h3>Ingredients</h3>
              <span className="muted">{makes === r.servings ? `For ${makes}` : `Scaled for ${makes} (the recipe is for ${r.servings})`}</span>
            </div>
            <Stepper label="Servings" value={makes} max={100} onChange={setServings} />
          </div>
          {r.ingredients.length === 0 ? (
            <p className="muted">No ingredients written down yet.</p>
          ) : (
            <ul className="meals-ingredients">
              {r.ingredients.map((ing, i) => {
                const t = ingredientText(ing, factor);
                return (
                  <li key={i}>
                    <span className="meals-ingredients__amount">{t.amount}</span>
                    <span>
                      {t.name}
                      {t.note && <span className="muted">, {t.note}</span>}
                      {ing.optional && <span className="muted"> (optional)</span>}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          {!isDisplay && (
            <div className="meals-contains">
              {!r.checked && <p className="meals-warning meals-warning--unchecked">Not checked for allergies — {r.ingredients.length ? 'the ingredients are too vague to read' : 'no ingredients are listed'}. Homewick will not plan it for anyone with an allergy.</p>}
              {r.contains.length > 0 ? (
                <p>
                  <strong>Contains:</strong> {r.contains.map((f) => FLAG_LABEL[f].toLowerCase()).join(', ')}
                  {r.containsRemoved.length > 0 && <span className="muted"> — you said it does not contain {r.containsRemoved.map((f) => FLAG_LABEL[f].toLowerCase()).join(', ')}</span>}
                </p>
              ) : (
                r.checked && <p className="muted">Nothing that Homewick looks out for was found in the name, ingredients or notes.</p>
              )}
              <CheckLabel items={r.checkLabel} />
              <AllergyInfoLine info={r.allergyInfo} checkedOn={r.labelsChecked ? niceDate(r.labelsChecked.on) : null} checkedBy={r.labelsChecked?.by ? (memberMap.get(r.labelsChecked.by)?.name ?? null) : null} />
              {isAdult && (
                <Button
                  size="sm"
                  icon={<Check size={16} />}
                  disabled={labels.isPending}
                  onClick={() =>
                    labels.mutate(
                      { id: r.id, checked: !r.labelsChecked },
                      { onSuccess: () => toast(r.labelsChecked ? 'Marked as not checked' : 'Noted — the labels were checked today. Editing the ingredients will ask again.', 'success'), onError: toastError },
                    )
                  }
                >
                  {r.labelsChecked ? 'Mark labels as not checked' : 'I’ve checked the labels'}
                </Button>
              )}
              <p className="meals-caveat">{LABEL_CAVEAT}</p>
            </div>
          )}
        </Card>

        <Card className="meals-detail__method">
          <h3>Method</h3>
          {r.steps.length === 0 ? (
            <p className="muted">No method written down yet.</p>
          ) : (
            <ol className="meals-steps">
              {r.steps.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
          )}
          {r.sourceUrl && (
            <a className="meals-source" href={r.sourceUrl} target="_blank" rel="noreferrer noopener">
              <ExternalLink size={15} aria-hidden /> Where this came from
            </a>
          )}
        </Card>
      </div>

      <Card className="meals-detail__about">
        <CostLine recipe={r} makes={makes} canPrice={isAdult} onPrice={setPricing} />
        <p className="muted">
          {r.timesCooked === 0 ? 'Not cooked yet.' : `Cooked ${r.timesCooked === 1 ? 'once' : `${r.timesCooked} times`}${r.lastCooked ? ` — last on ${longDate(r.lastCooked)}` : ''}.`}
        </p>
        {!isDisplay && (
          <div className="meals-detail__actions">
            {isAdult ? (
              <Button icon={<CalendarPlus size={18} />} onClick={() => setPlanning(true)}>
                Add to the plan
              </Button>
            ) : (
              <Button icon={<MessageCircleHeart size={18} />} onClick={() => setAsking(true)}>
                I’d like this
              </Button>
            )}
            <Button icon={<Check size={18} />} loading={cooked.isPending} onClick={() => cooked.mutate(r.id, { onSuccess: () => toast('Noted — cooked today', 'success'), onError: toastError })}>
              We cooked this
            </Button>
            {isAdult && (
              <Button icon={<Heart size={18} />} onClick={() => update.mutate({ id: r.id, patch: { favourite: !r.favourite } }, { onError: toastError })}>
                {r.favourite ? 'Not a family favourite' : 'Make it a family favourite'}
              </Button>
            )}
            {isAdult && (
              <Button variant="ghost" className="meals-sheet__delete" icon={<Trash2 size={18} />} onClick={del} loading={remove.isPending}>
                Delete
              </Button>
            )}
          </div>
        )}
      </Card>

      <Attachments ownerType="meals.recipe" ownerId={r.id} title="Photos" readOnly={!isAdult} accept="image/*" emptyHint="Add a photo of the finished dish, or of the page it came from." />

      <RecipeEditor open={editing} recipe={r} onClose={() => setEditing(false)} />
      {planning && <PlanItModal recipe={r} servings={servings} onClose={() => setPlanning(false)} />}
      <RequestSheet open={asking} recipeId={r.id} onClose={() => setAsking(false)} />
      <PriceModal target={pricing} onClose={() => setPricing(null)} />
    </Page>
  );
}

function CostLine({ recipe, makes, canPrice, onPrice }: { recipe: Recipe; makes: number; canPrice: boolean; onPrice: (t: PriceTarget) => void }) {
  const { cost } = recipe;
  const missing = cost.missing.slice(0, 6);
  return (
    <div className="meals-costline">
      {cost.perServing === null ? (
        <p>
          <strong>No cost estimate yet.</strong> <span className="muted">{canPrice ? 'Tell Homewick what a few of the ingredients cost and it will add it up.' : ''}</span>
        </p>
      ) : (
        <p>
          <strong>About {pounds(cost.perServing * makes)}</strong> to make for {makes} — {pounds(cost.perServing)} each.{' '}
          <span className="muted">{cost.source === 'manual' ? 'Your own figure.' : cost.rough ? 'A rough guide from typical UK prices.' : 'From the prices you have given.'}</span>
        </p>
      )}
      {cost.source !== 'manual' && missing.length > 0 && (
        <div className="meals-costline__missing">
          <span className="muted">No price for:</span>
          {missing.map((name) =>
            canPrice ? (
              <button key={name} type="button" className="meals-linkbtn" onClick={() => onPrice({ name, unit: recipe.ingredients.find((i) => i.name === name)?.unit })}>
                {name}
              </button>
            ) : (
              <span key={name} className="muted">
                {name}
              </span>
            ),
          )}
        </div>
      )}
    </div>
  );
}

/** Pick a day in the next fortnight for this recipe. */
function PlanItModal({ recipe, servings, onClose }: { recipe: Recipe; servings: number | null; onClose: () => void }) {
  const settings = useSettings();
  const today = todayIso();
  const start = weekStartFor(today, settings?.weekStartsOn === 0 ? 0 : 1);
  const thisWeek = useWeek(start);
  const nextWeek = useWeek(plusDays(start, 7));
  const setMeal = useSetMeal();

  const taken = new Map([...(thisWeek.data?.meals ?? []), ...(nextWeek.data?.meals ?? [])].filter((m) => m.slot === 'dinner').map((m) => [m.date, m.title]));
  const days: IsoDate[] = Array.from({ length: 14 }, (_v, i) => plusDays(start, i)).filter((d) => d >= today);

  const pick = (date: IsoDate) =>
    setMeal.mutate(
      { date, slot: 'dinner', recipeId: recipe.id, servings: servings ?? undefined },
      {
        onSuccess: () => {
          onClose();
          toast(`${recipe.title} is on for ${date === today ? 'tonight' : niceDate(date)}`, 'success');
        },
        onError: toastError,
      },
    );

  return (
    <Modal open onClose={onClose} size="sm" title={`When shall we have ${recipe.title}?`}>
      <div className="meals-daypick">
        {days.map((d) => (
          <button key={d} type="button" disabled={setMeal.isPending} onClick={() => pick(d)}>
            <strong>{d === today ? 'Tonight' : `${dayName(d)} ${niceDate(d).split(' ').slice(1).join(' ')}`}</strong>
            <span className="muted">{taken.has(d) ? `instead of ${taken.get(d)}` : 'free'}</span>
          </button>
        ))}
      </div>
    </Modal>
  );
}
