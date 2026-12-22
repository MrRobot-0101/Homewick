import { ChefHat, Hourglass, ShieldAlert, Snowflake } from 'lucide-react';
import type { MealsToday, PlannedMeal } from '@homewick/shared';
import { minutesAt, parseHm, useClock, useZone } from '../time';
import { lowerFirst } from '../../home/nextUp';

/** Until the household chooses otherwise, from 20:00 tonight's meal is done with and the strip looks ahead to tomorrow's. */
const DEFAULT_ROLLOVER = '20:00';

/** Is it past the household's dinner rollover time ("HH:mm" household time, Settings → Wall display)? */
export function useDinnerRolledOver(rollover: string | undefined): boolean {
  const at = parseHm(rollover) ?? parseHm(DEFAULT_ROLLOVER)!;
  const zone = useZone();
  return useClock((m) => minutesAt(m, zone) >= at);
}

function minutes(n: number): string {
  if (n < 60) return `${n} min`;
  const h = Math.floor(n / 60);
  const m = n % 60;
  return m ? `${h} hr ${m} min` : `${h} hr`;
}

/** Which meal the strip is about, if any: tonight's, or tomorrow's once the evening is over. */
export function dinnerToShow(
  data: MealsToday | null | undefined,
  rolledOver: boolean,
): { meal: PlannedMeal | null; tomorrow: boolean; defrost: MealsToday['defrost']; useUp: MealsToday['expiringSoon'] } | null {
  if (!data) return null;
  const defrost = Array.isArray(data.defrost) ? data.defrost : [];
  const useUp = Array.isArray(data.expiringSoon) ? data.expiringSoon : [];
  if (rolledOver) return data.tomorrow ? { meal: data.tomorrow, tomorrow: true, defrost: [], useUp: [] } : null;
  if (!data.tonight && defrost.length === 0) return null;
  return { meal: data.tonight ?? null, tomorrow: false, defrost, useUp };
}

/**
 * Tonight's dinner as a slim strip: what it is, who is cooking, anything to take out of the freezer and
 * food to use up soon (which "Coming up" then leaves out). No prices and no food warnings belong on the
 * wall — only the plain "Check ingredients before serving" when someone eating has an allergy, which never
 * says whose (the server decides; it sends `safetyNote`).
 */
export function DinnerPanel({ data, rolledOver }: { data: MealsToday; rolledOver: boolean }) {
  const show = dinnerToShow(data, rolledOver);
  if (!show) return null;
  const { meal, tomorrow, defrost, useUp } = show;
  const cook = !tomorrow && data.cook ? `${data.cook.name} is cooking` : null;
  const time = meal?.recipe?.totalMinutes ? minutes(meal.recipe.totalMinutes) : null;
  const sub = [cook, time].filter(Boolean).join(' · ');

  return (
    <section className="wd-strip wd-dinner" aria-label={tomorrow ? 'Dinner tomorrow' : 'Dinner tonight'}>
      <span className="wd-strip__icon">
        <ChefHat aria-hidden />
      </span>
      <div className="wd-strip__text">
        <p className="wd-strip__kicker">{tomorrow ? 'Dinner tomorrow' : 'Dinner tonight'}</p>
        <p className="wd-strip__title">{meal ? meal.title : 'Nothing planned yet'}</p>
        {sub && (
          <p className="wd-strip__sub">
            <span>{sub}</span>
          </p>
        )}
        {meal?.safetyNote && (
          <p className="wd-strip__sub wd-dinner__check">
            <ShieldAlert aria-hidden />
            <span>{meal.safetyNote}</span>
          </p>
        )}
        {defrost.length > 0 && (
          <p className="wd-strip__sub wd-dinner__freezer">
            <Snowflake aria-hidden />
            <span>Defrost {defrost.map((d) => lowerFirst(d.name)).join(', ')}</span>
          </p>
        )}
        {useUp.length > 0 && (
          <p className="wd-strip__sub">
            <Hourglass aria-hidden />
            <span>Use up soon: {useUp.map((i) => i.name.toLowerCase()).join(', ')}</span>
          </p>
        )}
      </div>
    </section>
  );
}
