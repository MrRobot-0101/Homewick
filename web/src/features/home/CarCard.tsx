import { Link } from 'react-router-dom';
import { format, parseISO } from 'date-fns';
import { BatteryCharging, BatteryMedium, CalendarClock, Zap } from 'lucide-react';
import clsx from 'clsx';
import type { VehicleSummary } from '@homewick/shared';
import { inDays, useVehicleSummary } from './areas';
import { HomeCard } from './parts';

const MAX_CARS = 2;

const nameOf = (v: VehicleSummary): string => v.nickname || [v.make, v.model].filter(Boolean).join(' ') || 'Car';

/** What is worth saying about one car; null when there is nothing. */
function facts(car: VehicleSummary) {
  const battery = car.battery && car.battery.percent !== null ? car.battery : null;
  const plan = car.tonight && (car.tonight.status === 'plan' || car.tonight.status === 'typical' || car.tonight.status === 'no-need') ? car.tonight : null;
  const next = car.nextDates?.find((d) => d.effectiveDate && d.daysLeft !== null) ?? null;
  return battery || plan || next ? { car, battery, plan, next } : null;
}

function CarBlock({ car, battery, plan, next, named }: NonNullable<ReturnType<typeof facts>> & { named: boolean }) {
  const charging = battery?.charging === 'charging';
  const state = charging ? 'Charging' : battery?.charging === 'plugged-in' ? 'Plugged in' : null;
  const range = battery?.rangeMiles != null ? `${battery.rangeEstimated ? 'about ' : ''}${Math.round(battery.rangeMiles)} miles` : null;

  return (
    <div className="home-car">
      {named && (
        <Link to={`/vehicles/${encodeURIComponent(car.id)}`} className="home-car__name">
          {nameOf(car)}
        </Link>
      )}
      {battery && (
        <div className={clsx('home-car__battery', battery.percent! <= 20 && 'is-low')}>
          <span className="home-car__icon" aria-hidden>
            {charging ? <BatteryCharging size={20} /> : <BatteryMedium size={20} />}
          </span>
          <strong>{Math.round(battery.percent!)}%</strong>
          <span className="home-car__bar" role="img" aria-label={`Battery ${Math.round(battery.percent!)} per cent`}>
            <span style={{ width: `${Math.max(3, Math.min(100, battery.percent!))}%` }} />
          </span>
          <span className="home-car__range">{[range, state, battery.stale ? 'not updated lately' : null].filter(Boolean).join(' · ')}</span>
        </div>
      )}
      {plan && (
        <p className="home-car__line">
          <Zap size={18} aria-hidden />
          <span>{plan.headline}</span>
        </p>
      )}
      {next && (
        <p className={clsx('home-car__line', next.status === 'overdue' && 'is-overdue', next.status === 'due-soon' && 'is-soon')}>
          <CalendarClock size={18} aria-hidden />
          <span>
            <strong>{next.title}</strong> {next.daysLeft! < 0 ? `was due ${inDays(next.daysLeft!)}` : inDays(next.daysLeft!)} · {format(parseISO(next.effectiveDate!), 'd MMM')}
          </span>
        </p>
      )}
    </div>
  );
}

/**
 * The car, for adults who have switched it on: battery, tonight's cheapest time to charge
 * and the next date that matters (MOT, tax, insurance). The card is adults-only (it is never offered
 * to children), and the server refuses children the car summary anyway.
 */
export function CarCard() {
  const cars = useVehicleSummary();
  if (!Array.isArray(cars)) return null;
  const shown = cars
    .filter((c) => !c.archived)
    .map(facts)
    .filter((f) => f !== null)
    .slice(0, MAX_CARS);
  if (shown.length === 0) return null;

  const only = shown.length === 1 ? shown[0]!.car : null;
  return (
    <HomeCard title={only ? nameOf(only) : 'Cars'} link={{ to: only ? `/vehicles/${encodeURIComponent(only.id)}` : '/vehicles', label: only ? 'Car' : 'All' }} className="home-cars">
      {shown.map((f) => (
        <CarBlock key={f.car.id} {...f} named={shown.length > 1} />
      ))}
    </HomeCard>
  );
}
