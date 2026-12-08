import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronRight, Search } from 'lucide-react';
import clsx from 'clsx';
import type { DvlaLookup, ID, MotJurisdiction, VehicleDetail, VehicleFuel, VehicleInput, VehicleType } from '@hearth/shared';
import { Button, Field, MemberPicker, Modal, Select, TextArea, TextInput, toast, toastError } from '../../ui';
import { useAuth } from '../../lib/auth';
import { calls, useAct, useDvlaStatus } from './api';
import { dateLabel, FUELS, parseNum, plugsIn, str } from './format';
import { MoreOptions, NumField } from './parts';

const TYPES: { value: VehicleType; label: string }[] = [
  { value: 'car', label: 'Car' },
  { value: 'van', label: 'Van (up to 3,500 kg)' },
  { value: 'motorcycle', label: 'Motorbike' },
  { value: 'motorhome', label: 'Motorhome' },
  { value: 'other', label: 'Something else' },
];
const isRegDate = (text: string): boolean => /^\d{4}-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?$/.test(text);

interface Draft {
  nickname: string;
  registration: string;
  make: string;
  model: string;
  year: string;
  colour: string;
  fuel: VehicleFuel;
  driverIds: ID[];
  batteryKwh: string;
  milesPerKwh: string;
  chargerKw: string;
  mpg: string;
  sensorBattery: string;
  sensorCharging: string;
  sensorRange: string;
  sensorPower: string;
  notes: string;
  vehicleType: VehicleType;
  jurisdiction: MotJurisdiction;
  firstRegistered: string;
  annualMiles: string;
  chargingLossPercent: string;
}

const blank: Draft = {
  nickname: '',
  registration: '',
  make: '',
  model: '',
  year: '',
  colour: '',
  fuel: 'electric',
  driverIds: [],
  batteryKwh: '',
  milesPerKwh: '3.5',
  chargerKw: '7.4',
  mpg: '',
  sensorBattery: '',
  sensorCharging: '',
  sensorRange: '',
  sensorPower: '',
  notes: '',
  vehicleType: 'car',
  jurisdiction: 'gb',
  firstRegistered: '',
  annualMiles: '',
  chargingLossPercent: '',
};

const fromVehicle = (v: VehicleDetail): Draft => ({
  nickname: v.nickname,
  registration: v.registration,
  make: v.make,
  model: v.model,
  year: str(v.year),
  colour: v.colour,
  fuel: v.fuel,
  driverIds: v.driverIds,
  batteryKwh: str(v.batteryKwh),
  milesPerKwh: str(v.milesPerKwh ?? 3.5),
  chargerKw: str(v.chargerKw ?? 7.4),
  mpg: str(v.mpg),
  sensorBattery: v.sensors.battery,
  sensorCharging: v.sensors.charging,
  sensorRange: v.sensors.range,
  sensorPower: v.sensors.chargerPower,
  notes: v.notes,
  vehicleType: v.vehicleType,
  jurisdiction: v.jurisdiction,
  firstRegistered: v.firstRegistered ?? '',
  annualMiles: str(v.annualMiles),
  chargingLossPercent: str(v.chargingLossPercent),
});

/** Add a vehicle, or edit one. With DVLA look-up set up, the registration fills in most of it. */
/** `stay`: after adding, stay where we are (the setup guide) instead of opening the new vehicle. */
export function VehicleEditor({ open, onClose, vehicle, stay }: { open: boolean; onClose: () => void; vehicle?: VehicleDetail; stay?: boolean }) {
  const navigate = useNavigate();
  const dvla = useDvlaStatus().data?.configured ?? false;
  const create = useAct(calls.create);
  const update = useAct(calls.update);
  const lookup = useAct(calls.dvlaLookup);
  const refresh = useAct(calls.dvlaRefresh);
  const [d, setD] = useState<Draft>(blank);
  const [found, setFound] = useState<Extract<DvlaLookup, { ok: true }> | null>(null);
  const [lookupNote, setLookupNote] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [showSensors, setShowSensors] = useState(false);
  // Which Home Assistant sensors a car reads from is an admin's choice (the server refuses anyone else).
  const { isAdmin } = useAuth();

  useEffect(() => {
    if (!open) return;
    setD(vehicle ? fromVehicle(vehicle) : blank);
    setFound(null);
    setLookupNote(null);
    setShowErrors(false);
    setShowSensors(Boolean(vehicle && (vehicle.sensors.battery || vehicle.sensors.charging)));
    // Only when the sheet opens: a background refresh of the data must not wipe what is being typed.
  }, [open]);

  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));
  const plugIn = plugsIn(d.fuel);

  const numbers = {
    year: parseNum(d.year),
    batteryKwh: parseNum(d.batteryKwh),
    milesPerKwh: parseNum(d.milesPerKwh),
    chargerKw: parseNum(d.chargerKw),
    mpg: parseNum(d.mpg),
    annualMiles: parseNum(d.annualMiles),
    chargingLossPercent: parseNum(d.chargingLossPercent),
  };
  const errors = {
    nickname: d.nickname.trim() ? null : 'Give it a name, such as “Polestar” or “Mum’s car”',
    year: Number.isNaN(numbers.year) || (numbers.year !== null && (numbers.year < 1900 || numbers.year > 2100 || !Number.isInteger(numbers.year))) ? 'A year, such as 2023' : null,
    batteryKwh: plugIn && (Number.isNaN(numbers.batteryKwh) || (numbers.batteryKwh !== null && (numbers.batteryKwh < 1 || numbers.batteryKwh > 250))) ? 'The usable battery size in kWh, such as 75' : null,
    milesPerKwh: plugIn && (Number.isNaN(numbers.milesPerKwh) || (numbers.milesPerKwh !== null && (numbers.milesPerKwh < 0.5 || numbers.milesPerKwh > 10))) ? 'Usually between 2.5 and 4.5' : null,
    chargerKw: plugIn && (Number.isNaN(numbers.chargerKw) || (numbers.chargerKw !== null && (numbers.chargerKw < 1 || numbers.chargerKw > 50))) ? 'Most home chargers are 7.4' : null,
    mpg: d.fuel !== 'electric' && (Number.isNaN(numbers.mpg) || (numbers.mpg !== null && (numbers.mpg < 5 || numbers.mpg > 300))) ? 'Miles per gallon, such as 48' : null,
    firstRegistered: d.firstRegistered.trim() && !isRegDate(d.firstRegistered.trim()) ? 'Like 2023-06-14, or just 2023-06' : null,
    annualMiles: Number.isNaN(numbers.annualMiles) || (numbers.annualMiles !== null && (numbers.annualMiles < 100 || numbers.annualMiles > 100_000 || !Number.isInteger(numbers.annualMiles))) ? 'Whole miles a year, such as 8000' : null,
    chargingLossPercent: plugIn && (Number.isNaN(numbers.chargingLossPercent) || (numbers.chargingLossPercent !== null && (numbers.chargingLossPercent < 0 || numbers.chargingLossPercent > 40))) ? '0 to 40' : null,
  };
  const invalid = Object.values(errors).some(Boolean);
  const err = (key: keyof typeof errors) => (showErrors ? errors[key] : null);

  const doLookup = () => {
    setLookupNote(null);
    lookup.mutate(d.registration, {
      onSuccess: (res) => {
        if (!res.ok) {
          setFound(null);
          setLookupNote(res.message);
          return;
        }
        setFound(res);
        setD((x) => ({
          ...x,
          registration: res.registration,
          make: x.make || res.make,
          colour: x.colour || res.colour,
          year: x.year || str(res.year),
          firstRegistered: x.firstRegistered || res.firstRegistered || '',
          vehicleType: vehicle ? x.vehicleType : (res.vehicleType ?? x.vehicleType),
          fuel: vehicle ? x.fuel : (res.fuel ?? x.fuel),
          nickname: x.nickname || res.make,
        }));
      },
      onError: (e) => setLookupNote(e instanceof Error ? e.message : 'Something went wrong'),
    });
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (invalid) return toast(errors.firstRegistered || errors.annualMiles || errors.chargingLossPercent ? 'Have a look at the boxes marked in red (some are under “More options”)' : 'Have a look at the boxes marked in red', 'error');
    const input: VehicleInput = {
      nickname: d.nickname.trim(),
      registration: d.registration,
      make: d.make,
      model: d.model,
      year: numbers.year,
      colour: d.colour,
      fuel: d.fuel,
      driverIds: d.driverIds,
      batteryKwh: plugIn ? numbers.batteryKwh : null,
      milesPerKwh: plugIn ? numbers.milesPerKwh : null,
      chargerKw: plugIn ? numbers.chargerKw : null,
      mpg: d.fuel === 'electric' ? null : numbers.mpg,
      ...(isAdmin ? { sensors: { battery: d.sensorBattery, charging: d.sensorCharging, range: d.sensorRange, chargerPower: d.sensorPower } } : {}),
      notes: d.notes,
      firstRegistered: d.firstRegistered.trim() || null,
      annualMiles: numbers.annualMiles,
      chargingLossPercent: plugIn ? numbers.chargingLossPercent : null,
    };
    // The type and where it is registered are worked out unless someone chooses: only send a real choice.
    if (!vehicle || d.vehicleType !== vehicle.vehicleType) input.vehicleType = d.vehicleType;
    if (vehicle ? d.jurisdiction !== vehicle.jurisdiction : d.jurisdiction === 'ni') input.jurisdiction = d.jurisdiction;
    if (vehicle) {
      update.mutate(
        { id: vehicle.id, patch: input },
        {
          onSuccess: () => {
            toast('Saved', 'success');
            onClose();
          },
          onError: toastError,
        },
      );
      return;
    }
    create.mutate(
      { ...input, motDue: found?.motExpiryDate ?? null, taxDue: found?.taxDueDate ?? null },
      {
        onSuccess: (made) => {
          toast(`${made.nickname} added`, 'success');
          onClose();
          // Let DVLA fill in the rest in the background; it does not matter if it cannot.
          if (dvla && made.registration) refresh.mutate(made.id);
          if (!stay) navigate(`/vehicles/${made.id}`);
        },
        onError: toastError,
      },
    );
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={vehicle ? `Edit ${vehicle.nickname}` : 'Add a vehicle'}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="veh-editor" loading={create.isPending || update.isPending}>
            {vehicle ? 'Save' : 'Add vehicle'}
          </Button>
        </>
      }
    >
      <form id="veh-editor" className="veh-form" onSubmit={submit} noValidate>
        <div className="veh-form__row">
          <Field label="Registration" hint={dvla ? undefined : 'Optional'}>
            <span className="veh-lookup">
              <TextInput value={d.registration} onChange={(e) => set({ registration: e.target.value.toUpperCase() })} placeholder="AB12 CDE" autoCapitalize="characters" autoComplete="off" spellCheck={false} />
              {dvla && (
                <Button icon={<Search size={16} />} onClick={doLookup} loading={lookup.isPending} disabled={d.registration.trim().length < 2}>
                  Look up
                </Button>
              )}
            </span>
          </Field>
          <Field label="What do you call it?" error={err('nickname')}>
            <TextInput value={d.nickname} onChange={(e) => set({ nickname: e.target.value })} placeholder="Polestar" maxLength={60} />
          </Field>
        </div>

        {lookupNote && <p className="veh-note veh-note--warning">{lookupNote}</p>}
        {found && (
          <p className="veh-note veh-note--good">
            Found it: {[found.make, found.colour, found.year].filter(Boolean).join(', ')}.{' '}
            {found.taxDueDate ? `Tax due ${dateLabel(found.taxDueDate)}. ` : found.taxStatus ? `Tax: ${found.taxStatus}. ` : ''}
            {found.motExpiryDate
              ? `MOT until ${dateLabel(found.motExpiryDate)}. `
              : found.firstMotEstimate
                ? `No MOT yet — the first is due around ${dateLabel(found.firstMotEstimate)}. `
                : found.motStatus
                  ? `MOT: ${found.motStatus}. `
                  : ''}
            {!vehicle && (found.taxDueDate || found.motExpiryDate) ? 'These dates will be added for you.' : ''}
          </p>
        )}

        <div className="veh-form__row">
          <Field label="Make">
            <TextInput value={d.make} onChange={(e) => set({ make: e.target.value })} placeholder="Polestar" maxLength={60} />
          </Field>
          <Field label="Model">
            <TextInput value={d.model} onChange={(e) => set({ model: e.target.value })} placeholder="2 Long Range" maxLength={60} />
          </Field>
        </div>
        <div className="veh-form__row veh-form__row--3">
          <Field label="Fuel">
            <Select value={d.fuel} onChange={(e) => set({ fuel: e.target.value as VehicleFuel })}>
              {FUELS.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </Select>
          </Field>
          <NumField label="Year" value={d.year} onChange={(year) => set({ year })} decimal={false} placeholder="2023" error={err('year')} />
          <Field label="Colour">
            <TextInput value={d.colour} onChange={(e) => set({ colour: e.target.value })} maxLength={40} />
          </Field>
        </div>

        {plugIn && (
          <div className="veh-form__row veh-form__row--3">
            <NumField label="Usable battery" value={d.batteryKwh} onChange={(batteryKwh) => set({ batteryKwh })} after="kWh" placeholder="75" error={err('batteryKwh')} hint="In the handbook or the maker's website" />
            <NumField label="Efficiency" value={d.milesPerKwh} onChange={(milesPerKwh) => set({ milesPerKwh })} after="mi/kWh" error={err('milesPerKwh')} hint="3.5 is typical" />
            <NumField label="Home charger" value={d.chargerKw} onChange={(chargerKw) => set({ chargerKw })} after="kW" error={err('chargerKw')} hint="7.4 for most wall boxes; 2.3 for a three-pin plug" />
          </div>
        )}
        {d.fuel !== 'electric' && <NumField label="Fuel economy" value={d.mpg} onChange={(mpg) => set({ mpg })} after="mpg" hint="Optional. Used to compare running costs." error={err('mpg')} />}

        <div className="veh-fieldset">
          <span className="h-field__label">Main driver or drivers</span>
          <MemberPicker multiple value={d.driverIds} onChange={(driverIds) => set({ driverIds })} />
        </div>

        {plugIn && (
          <div className="veh-fieldset">
            <button type="button" className="veh-toggle" aria-expanded={showSensors} onClick={() => setShowSensors((s) => !s)}>
              <ChevronRight size={18} aria-hidden className={clsx(showSensors && 'is-open')} /> Read the battery from Home Assistant
            </button>
            {showSensors && !isAdmin && (
              <p className="veh-footnote">
                {vehicle && (vehicle.sensors.battery || vehicle.sensors.charging)
                  ? 'This car’s battery is read from Home Assistant. An admin chose the sensors and is the one who can change them.'
                  : 'An admin sets this up: they choose which Home Assistant sensors the car’s battery and charging state are read from. Until then, type the battery level in by hand.'}
              </p>
            )}
            {showSensors && isAdmin && (
              <>
                <p className="veh-footnote">
                  If the car (or the charger) is in your Home Assistant, type the names of its sensors here and Homewick will show the battery and charging state live. You will find them in Home Assistant under
                  Settings → Devices → the car; they start with “sensor.” or “binary_sensor.”. Leave these empty to type the battery level in by hand instead.
                </p>
                <div className="veh-form__row">
                  <Field label="Battery level">
                    <TextInput value={d.sensorBattery} onChange={(e) => set({ sensorBattery: e.target.value })} placeholder="sensor.polestar_battery_charge_level" autoCapitalize="none" spellCheck={false} />
                  </Field>
                  <Field label="Charging state">
                    <TextInput value={d.sensorCharging} onChange={(e) => set({ sensorCharging: e.target.value })} placeholder="sensor.polestar_charging_status" autoCapitalize="none" spellCheck={false} />
                  </Field>
                  <Field label="Range" hint="Optional">
                    <TextInput value={d.sensorRange} onChange={(e) => set({ sensorRange: e.target.value })} placeholder="sensor.polestar_range" autoCapitalize="none" spellCheck={false} />
                  </Field>
                  <Field label="Charger power" hint="Optional">
                    <TextInput value={d.sensorPower} onChange={(e) => set({ sensorPower: e.target.value })} placeholder="sensor.charger_power" autoCapitalize="none" spellCheck={false} />
                  </Field>
                </div>
              </>
            )}
          </div>
        )}

        <MoreOptions>
          <div className="veh-form__row veh-form__row--3">
            <Field label="Type of vehicle" hint="Decides when the first MOT is due">
              <Select value={d.vehicleType} onChange={(e) => set({ vehicleType: e.target.value as VehicleType })}>
                {TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Registered in">
              <Select value={d.jurisdiction} onChange={(e) => set({ jurisdiction: e.target.value as MotJurisdiction })}>
                <option value="gb">England, Scotland or Wales</option>
                <option value="ni">Northern Ireland</option>
              </Select>
            </Field>
            <Field label="First registered" hint="On the V5C logbook" error={err('firstRegistered')}>
              <TextInput value={d.firstRegistered} onChange={(e) => set({ firstRegistered: e.target.value.trim() })} placeholder="2023-06-14" inputMode="numeric" autoComplete="off" />
            </Field>
          </div>
          <div className="veh-form__row">
            <NumField
              label="Miles a year"
              value={d.annualMiles}
              onChange={(annualMiles) => set({ annualMiles })}
              decimal={false}
              placeholder="From the mileage log"
              error={err('annualMiles')}
              hint="Leave empty and Homewick works it out from the mileage readings (or the finance allowance)."
            />
            {plugIn && (
              <NumField
                label="Lost while charging"
                value={d.chargingLossPercent}
                onChange={(chargingLossPercent) => set({ chargingLossPercent })}
                after="%"
                placeholder="Household figure"
                error={err('chargingLossPercent')}
                hint="Leave empty to use the household figure under Electricity for charging."
              />
            )}
          </div>
        </MoreOptions>

        <Field label="Notes">
          <TextArea value={d.notes} onChange={(e) => set({ notes: e.target.value })} placeholder="Tyre sizes, where the locking wheel nut lives, the paint code…" maxLength={4000} />
        </Field>
      </form>
    </Modal>
  );
}
