import { Link } from 'react-router-dom';
import { ChefHat, Hourglass, Snowflake } from 'lucide-react';
import type { InventoryItem } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { lowerFirst } from './nextUp';
import { dayName, useMealsToday } from './areas';
import { HomeCard } from './parts';

const MAX_USE_UP = 3;

function minutes(n: number): string {
  if (n < 60) return `${n} minutes`;
  const h = Math.floor(n / 60);
  const m = n % 60;
  return m ? `${h} hr ${m} min` : h === 1 ? '1 hour' : `${h} hours`;
}

function useBy(item: InventoryItem, now: Date): string {
  if (!item.expiresOn || item.daysLeft === null) return item.name;
  return `${item.name} (${item.daysLeft < 0 ? 'past its date' : dayName(item.expiresOn, now)})`;
}

/**
 * Tonight's dinner: what it is, who is cooking, what needs to come out of the freezer
 * and what in the fridge wants eating soon. Nothing planned and nothing to use up = no card.
 */
export function DinnerCard({ now }: { now: Date }) {
  const { me } = useAuth();
  const data = useMealsToday();
  if (!data) return null;

  const meal = data.tonight;
  const defrost = Array.isArray(data.defrost) ? data.defrost : [];
  const useUp = Array.isArray(data.expiringSoon) ? data.expiringSoon : [];
  if (!meal && defrost.length === 0 && useUp.length === 0) return null;

  const cook = data.cook ? (data.cook.id === me?.id ? 'You are cooking' : `${data.cook.name} is cooking`) : null;
  const time = meal?.recipe?.totalMinutes ? `about ${minutes(meal.recipe.totalMinutes)}` : null;
  const shown = useUp.slice(0, MAX_USE_UP);
  const more = useUp.length - shown.length;

  return (
    <HomeCard title="Dinner tonight" link={{ to: '/meals', label: 'Meals' }} className="home-dinner">
      {meal ? (
        <Link to={meal.recipeId ? `/meals/recipes/${encodeURIComponent(meal.recipeId)}` : '/meals'} className="home-dinner__meal">
          <span className="home-dinner__icon" aria-hidden>
            <ChefHat size={22} />
          </span>
          <span className="home-dinner__text">
            <strong>{meal.title}</strong>
            {(cook || time) && <span>{[cook, time].filter(Boolean).join(' · ')}</span>}
            {meal.note && <span>{meal.note}</span>}
          </span>
        </Link>
      ) : (
        <p className="home-dinner__none">Nothing planned for tonight yet.</p>
      )}

      {defrost.length > 0 && (
        <p className="home-dinner__note home-dinner__note--freezer">
          <Snowflake size={18} aria-hidden />
          <span>
            <strong>Defrost {defrost.map((d) => (d.spot ? `${lowerFirst(d.name)} (${d.spot.toLowerCase()})` : lowerFirst(d.name))).join(', ')}</strong>
          </span>
        </p>
      )}

      {shown.length > 0 && (
        <p className="home-dinner__note">
          <Hourglass size={18} aria-hidden />
          <span>
            <strong>Use up soon:</strong> {shown.map((i) => useBy(i, now)).join(', ')}
            {more > 0 && ` and ${more} more`}
          </span>
        </p>
      )}

      {meal && data.tomorrow && (
        <p className="home-dinner__next">
          Tomorrow: <span>{data.tomorrow.title}</span>
        </p>
      )}
    </HomeCard>
  );
}
