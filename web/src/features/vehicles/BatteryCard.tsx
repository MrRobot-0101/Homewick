import { useEffect, useState, type FormEvent } from 'react';
import type { VehicleChargingState, VehicleDetail } from '@hearth/shared';
import { Button, Card, Modal, SegmentedControl, toast, toastError } from '../../ui';
import { calls, useAct } from './api';
import { ago, duration, parseNum, pence2 } from './format';
import { BatteryMeter, NumField } from './parts';

const STATES: { value: VehicleChargingState; label: string }[] = [
  { value: 'not-charging', label: 'Not plugged in' },
  { value: 'plugged-in', label: 'Plugged in' },
  { value: 'charging', label: 'Charging' },
];

/** Type the battery level in by hand. Hearth remembers it with the time. */
export function BatterySheet({ v, open, onClose }: { v: VehicleDetail; open: boolean; onClose: () => void }) {
  const save = useAct(calls.setBattery);
  const [percent, setPercent] = useState('');
  const [state, setState] = useState<VehicleChargingState>('not-charging');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setPercent(v.battery?.source === 'manual' && v.battery.percent !== null ? String(Math.round(v.battery.percent)) : '');
    setState(v.battery?.charging && v.battery.charging !== 'unknown' ? v.battery.charging : 'not-charging');
    setError(null);
    // Only when the sheet opens: a background refresh of the data must not wipe what is being typed.
  }, [open]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const n = parseNum(percent);
    if (n === null || Number.isNaN(n) || n < 0 || n > 100) {
      setError('A number from 0 to 100');
      return;
    }
    save.mutate(
      { id: v.id, input: { percent: n, charging: state } },
      {
        onSuccess: () => {
          toast('Battery level saved', 'success');
          onClose();
        },
        onError: toastError,
      },
    );
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Battery level"
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="veh-battery" loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="veh-battery" className="veh-form" onSubmit={submit} noValidate>
        <NumField label="What does the car say?" value={percent} onChange={setPercent} after="%" decimal={false} placeholder="62" error={error} />
        <div className="veh-fieldset">
          <span className="h-field__label">Is it plugged in?</span>
          <SegmentedControl options={STATES} value={state} onChange={setState} size="sm" />
        </div>
      </form>
    </Modal>
  );
}

const HA_NOTE: Record<string, string> = {
  'not-connected': 'Home Assistant is not connected at the moment, so the level below is the last one typed in.',
  'no-reading': "Home Assistant is connected, but those sensors are not giving a reading. Check their names in the car's details.",
};

/** Battery, range and charging state — from Home Assistant when it is there, otherwise typed in. */
export function BatteryCard({ v, onOpenCharging }: { v: VehicleDetail; onOpenCharging?: () => void }) {
  const [editing, setEditing] = useState(false);
  const b = v.battery;
  if (!b) return null;
  const live = b.source === 'home-assistant';
  const updated = ago(b.updatedAt);
  const note = HA_NOTE[b.homeAssistant];
  const noLevel = b.percent === null;

  return (
    <Card className="veh-batterycard">
      <div className="veh-cardhead">
        <h2>Battery</h2>
        {!live && (
          <Button size="sm" onClick={() => setEditing(true)}>
            {noLevel ? 'Enter level' : 'Update'}
          </Button>
        )}
      </div>

      {noLevel && b.charging === 'unknown' ? (
        <p className="veh-quiet">
          {b.homeAssistant === 'not-connected'
            ? "Home Assistant is not connected, so Homewick can't see the car just now. You can type the battery level in instead."
            : b.homeAssistant === 'no-reading'
              ? HA_NOTE['no-reading']
              : 'Type in what the car says and Homewick will work out the range, and how long and how much it takes to charge.'}
        </p>
      ) : (
        <>
          <BatteryMeter battery={b} size="lg" />
          <p className="veh-meta">
            {live ? 'Live from Home Assistant' : 'Typed in'}
            {updated ? ` · ${updated}` : ''}
            {b.stale ? ' — probably out of date' : ''}
            {b.chargerPowerKw !== null && b.charging === 'charging' ? ` · charging at ${b.chargerPowerKw} kW` : ''}
          </p>
          {note && !live && <p className="veh-footnote">{note}</p>}
          {b.toTarget && (
            <p className="veh-totarget">
              To reach {b.toTarget.targetPercent}%: about <strong>{duration(b.toTarget.hours)}</strong> on the charger
              {b.toTarget.cost !== null ? (
                <>
                  {' '}
                  and <strong>{pence2(b.toTarget.cost)}</strong>
                </>
              ) : null}{' '}
              ({b.toTarget.energyKwh} kWh).
            </p>
          )}
        </>
      )}

      {v.tonight && onOpenCharging && (v.tonight.status === 'plan' || v.tonight.status === 'typical' || v.tonight.status === 'no-prices') && (
        <button type="button" className="veh-tonightlink" onClick={onOpenCharging}>
          <span>
            {v.tonight.headline}
            {v.tonight.reading === 'stale' ? <span className="veh-meta"> Based on an old battery level — update it for a proper plan.</span> : null}
          </span>
          <span className="veh-tonightlink__go">Charging plan</span>
        </button>
      )}

      <BatterySheet v={v} open={editing} onClose={() => setEditing(false)} />
    </Card>
  );
}
