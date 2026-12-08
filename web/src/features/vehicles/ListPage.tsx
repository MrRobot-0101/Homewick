import { useState } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { ChevronRight, Plug, Plus, Zap } from 'lucide-react';
import type { VehicleSummary } from '@hearth/shared';
import { AvatarStack, Button, EmptyState, LoadingBlock, Page, SectionTitle } from '../../ui';
import { useChargingSetup, useVehicles } from './api';
import { DvlaCard } from './DvlaCard';
import { dateLabel, describe, FINANCE_LABEL, kindInfo, money, plugsIn, rate, statusTone } from './format';
import { BatteryMeter, LoadError, Plate } from './parts';
import { VehicleEditor } from './VehicleEditor';

function VehicleCard({ v }: { v: VehicleSummary }) {
  const about = describe(v);
  return (
    <Link to={`/vehicles/${v.id}`} className={clsx('veh-card', v.archived && 'veh-card--archived')}>
      <div className="veh-card__head">
        <span className="veh-card__icon" aria-hidden>
          {plugsIn(v.fuel) ? '⚡' : '🚗'}
        </span>
        <div className="veh-card__titles">
          <strong>{v.nickname}</strong>
          {about && <span>{about}</span>}
        </div>
        <Plate registration={v.registration} />
      </div>

      {v.battery && !v.archived && (v.battery.percent !== null || v.battery.charging !== 'unknown') && <BatteryMeter battery={v.battery} />}

      {v.tonight && !v.archived && (v.tonight.status === 'plan' || v.tonight.status === 'typical' || v.tonight.status === 'no-need') && (
        <p className="veh-card__tonight">
          <Plug size={16} aria-hidden /> <span>{v.tonight.headline}</span>
        </p>
      )}

      {!v.archived && v.nextDates.length > 0 && (
        <ul className="veh-card__dates">
          {v.nextDates.map((d) => (
            <li key={d.id} className={`veh-datechip veh-datechip--${statusTone(d.status)}`}>
              <span aria-hidden>{kindInfo(d.kind).emoji}</span>
              <span>
                <strong>{d.title}</strong> {d.effectiveDate ? dateLabel(d.effectiveDate) : ''}
              </span>
            </li>
          ))}
        </ul>
      )}

      {!v.archived && v.nextDates.length === 0 && <p className="veh-card__hint">Add its MOT, tax and insurance dates to be reminded in good time.</p>}

      <div className="veh-card__foot">
        <span>
          {v.archived
            ? 'No longer ours'
            : v.finance && v.finance.paymentsRemaining > 0
              ? `${FINANCE_LABEL[v.finance.type]} · ${money(v.finance.monthlyPayment)} a month · ${v.finance.paymentsRemaining} to go`
              : v.mileage
                ? `${v.mileage.latestMiles.toLocaleString('en-GB')} miles`
                : ''}
        </span>
        <AvatarStack memberIds={v.driverIds} size={22} />
        <ChevronRight size={18} aria-hidden className="veh-card__go" />
      </div>
    </Link>
  );
}

function ElectricityEntry() {
  const setup = useChargingSetup().data;
  const line = !setup
    ? 'What you pay for electricity, and the cheapest time to charge'
    : !setup.ready
      ? 'Tell Homewick what you pay, to see charging costs and the cheapest time'
      : setup.mode === 'agile'
        ? 'Half-hourly prices (Octopus Agile)'
        : setup.mode === 'overnight' && setup.offPeakRate !== null
          ? `${rate(setup.offPeakRate)} a unit from ${setup.offPeakStart} to ${setup.offPeakEnd}, ${setup.effectiveStandardRate === null ? '' : rate(setup.effectiveStandardRate)} otherwise`
          : setup.effectiveStandardRate !== null
            ? `${rate(setup.effectiveStandardRate)} a unit, all day`
            : '';
  return (
    <Link to="/vehicles/charging" className={clsx('veh-entry', setup && !setup.ready && 'veh-entry--todo')}>
      <span className="veh-entry__icon">
        <Zap size={20} aria-hidden />
      </span>
      <span className="veh-entry__text">
        <strong>Electricity for charging</strong>
        <span>{line}</span>
      </span>
      <ChevronRight size={18} aria-hidden className="veh-card__go" />
    </Link>
  );
}

/** /vehicles — every car at a glance. */
export function ListPage() {
  const query = useVehicles();
  const [adding, setAdding] = useState(false);
  const [showOld, setShowOld] = useState(false);
  const all = query.data ?? [];
  const current = all.filter((v) => !v.archived);
  const old = all.filter((v) => v.archived);

  return (
    <Page
      title="Vehicles"
      className="veh"
      actions={
        all.length > 0 && (
          <Button variant="primary" icon={<Plus size={18} />} onClick={() => setAdding(true)}>
            Add a vehicle
          </Button>
        )
      }
    >
      {query.isPending ? (
        <LoadingBlock />
      ) : query.isError ? (
        <LoadError what="your vehicles" error={query.error} onRetry={() => void query.refetch()} />
      ) : all.length === 0 ? (
        <EmptyState
          icon="🚗"
          title="Add your first car"
          body="Keep its MOT, tax, insurance and servicing dates in one place, track the mileage and the finance, and — for an electric car — see the cheapest time to charge."
          action={
            <Button variant="primary" icon={<Plus size={18} />} onClick={() => setAdding(true)}>
              Add a vehicle
            </Button>
          }
        />
      ) : (
        <>
          {current.length === 0 && <p className="veh-quiet">No current vehicles. Add one, or look back at the ones you used to have below.</p>}
          <div className="veh-cards">
            {current.map((v) => (
              <VehicleCard key={v.id} v={v} />
            ))}
          </div>

          {current.some((v) => plugsIn(v.fuel)) && <ElectricityEntry />}

          {old.length > 0 && (
            <section className="veh-section">
              <button type="button" className="veh-toggle" aria-expanded={showOld} onClick={() => setShowOld((s) => !s)}>
                <ChevronRight size={18} aria-hidden className={clsx(showOld && 'is-open')} /> Cars you no longer have ({old.length})
              </button>
              {showOld && (
                <div className="veh-cards">
                  {old.map((v) => (
                    <VehicleCard key={v.id} v={v} />
                  ))}
                </div>
              )}
            </section>
          )}
        </>
      )}

      {!query.isPending && !query.isError && (
        <section className="veh-section">
          <SectionTitle>Set-up</SectionTitle>
          <DvlaCard />
        </section>
      )}

      <VehicleEditor open={adding} onClose={() => setAdding(false)} />
    </Page>
  );
}
