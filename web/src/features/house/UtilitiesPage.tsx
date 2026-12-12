import { useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import clsx from 'clsx';
import { ChevronRight, Globe, Pencil, Phone, Plus } from 'lucide-react';
import { PLACEHOLDERS } from '@hearth/shared';
import type { HouseMeter, HouseMeterInput, HouseMeterKind, HouseReading, HouseReadingKind, HouseReadingSource, HouseUtility, HouseUtilityInput, HouseUtilityKind } from '@hearth/shared';
import { AttachmentCount, Attachments } from '../attachments/Attachments';
import { Button, Card, EmptyState, Field, LoadingBlock, Modal, SegmentedControl, Select, Switch, confirmDialog, toast } from '../../ui';
import { useMembers } from '../../lib/hooks';
import { AREAS } from '../../shell/areas';
import { useRenewals } from '../renewals/api';
import { houseApi, useAct, useAllCosts, useHouseSettings, useMeters, useUtilities } from './api';
import { METER_KINDS, PAYMENT_METHODS, UTILITY_KINDS, fromNumber, inDays, meterMeta, money, num, orNull, pounds, shortDate, telHref, toNumber, useToday, utilityMeta, webHref } from './format';
import { muchHigherThanUsual } from './readings';
import { DateField, Fact, FieldRow, HousePage, IconTile, LoadError, MoneyField, MoreDetails, NotesField, NumberField, Pill, SelectField, SheetFooter, TextField, useFields } from './parts';
import { UsageChart } from './UsageChart';

type Tab = 'providers' | 'meters';

/* ───────── Providers ───────── */

const blankUtility = (kind: string) => ({ kind, supplier: '', accountNumber: '', tariff: '', phone: '', website: '', paymentMethod: 'direct-debit' as string, cost: '', costPeriod: (kind === 'tv-licence' || kind === 'home-insurance' ? 'year' : 'month') as string, paymentDay: '', contractEnds: '', inBudget: true, notes: '' });

/**
 * The area that already reports a bill like this one (same real-world bill, e.g. energy in Renewals),
 * or null. Only a hint: Money matches the two and counts the bill once.
 */
function useAlreadyCounted(open: boolean, subject: string | null): string | null {
  const costs = useAllCosts(open && Boolean(subject));
  if (!subject) return null;
  const other = costs.data?.find((c) => c.module !== 'house' && c.subject === subject);
  if (!other) return null;
  return AREAS.find((a) => a.module === other.module)?.label ?? 'another part of Homewick';
}

export function UtilitySheet({ target, onClose }: { target: { utility?: HouseUtility; kind?: HouseUtilityKind } | null; onClose: () => void }) {
  const utility = target?.utility;
  const { run, busy } = useAct();
  const [f, set, setAll] = useFields(blankUtility('energy'));
  const [bad, setBad] = useState('');

  useEffect(() => {
    if (!target) return;
    setBad('');
    setAll(
      utility
        ? {
            kind: utility.kind,
            supplier: utility.supplier,
            accountNumber: utility.accountNumber,
            tariff: utility.tariff,
            phone: utility.phone,
            website: utility.website,
            paymentMethod: utility.paymentMethod ?? '',
            cost: fromNumber(utility.cost),
            costPeriod: utility.costPeriod,
            paymentDay: fromNumber(utility.paymentDay),
            contractEnds: utility.contractEnds ?? '',
            inBudget: utility.inBudget,
            notes: utility.notes,
          }
        : blankUtility(target.kind ?? 'energy'),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(target), utility?.id, target?.kind]);

  const meta = utilityMeta(f.kind as HouseUtilityKind);
  const elsewhere = useAlreadyCounted(Boolean(target), meta.subject);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const cost = toNumber(f.cost);
    if (cost === undefined) return setBad('cost');
    const paymentDay = toNumber(f.paymentDay);
    if (paymentDay === undefined || (paymentDay !== null && (!Number.isInteger(paymentDay) || paymentDay < 1 || paymentDay > 31))) return setBad('paymentDay');
    const input: HouseUtilityInput = {
      kind: f.kind as HouseUtilityKind,
      supplier: f.supplier.trim(),
      accountNumber: f.accountNumber.trim(),
      tariff: f.tariff.trim(),
      phone: f.phone.trim(),
      website: f.website.trim(),
      paymentMethod: (orNull(f.paymentMethod) as HouseUtilityInput['paymentMethod']) ?? null,
      cost,
      costPeriod: f.costPeriod as 'month' | 'year',
      paymentDay,
      contractEnds: orNull(f.contractEnds),
      inBudget: f.inBudget,
      notes: f.notes.trim(),
    };
    const saved = await run(() => (utility ? houseApi.updateUtility(utility.id, input) : houseApi.createUtility(input)), utility ? 'Saved' : `${meta.label} added`);
    if (saved) onClose();
  };
  const remove = async () => {
    if (!utility) return;
    if (!(await confirmDialog({ title: `Delete ${utilityMeta(utility.kind).label.toLowerCase()}?`, body: utility.supplier ? `${utility.supplier} and its details will go.` : undefined, confirmLabel: 'Delete', danger: true }))) return;
    if (await run(() => houseApi.deleteUtility(utility.id), 'Deleted')) onClose();
  };

  return (
    <Modal
      open={Boolean(target)}
      onClose={onClose}
      title={utility ? `${meta.label}${utility.supplier ? ` · ${utility.supplier}` : ''}` : 'Add a provider'}
      size="lg"
      footer={<SheetFooter formId="house-utility-form" saving={busy} saveLabel={utility ? 'Save' : 'Add'} onCancel={onClose} onDelete={utility ? () => void remove() : undefined} />}
    >
      <form id="house-utility-form" className="house-form" onSubmit={(e) => void submit(e)}>
        <FieldRow>
          <SelectField label="What is it for?" value={f.kind} onChange={set('kind')} options={UTILITY_KINDS.map((k) => ({ value: k.value, label: k.label }))} />
          <TextField label="Who is it with?" value={f.supplier} onChange={set('supplier')} placeholder={f.kind === 'council-tax' ? PLACEHOLDERS.council : f.kind === 'water' ? 'Wessex Water' : 'Octopus Energy'} maxLength={80} autoFocus={!utility} />
        </FieldRow>
        {elsewhere && (
          <p className="house-elsewhere" role="note">
            This looks like it is already in {elsewhere} — Homewick will count it once.
          </p>
        )}
        <FieldRow>
          <TextField label={f.kind === 'home-insurance' ? 'Policy number' : 'Account number'} value={f.accountNumber} onChange={set('accountNumber')} maxLength={60} />
          <TextField label={f.kind === 'council-tax' ? 'Band' : 'Tariff or plan'} value={f.tariff} onChange={set('tariff')} placeholder={f.kind === 'council-tax' ? 'Band C' : f.kind === 'broadband' ? 'Full Fibre 300' : ''} maxLength={80} />
        </FieldRow>
        <FieldRow>
          <MoneyField label="What it costs" value={f.cost} onChange={(v) => (setBad(''), set('cost')(v))} error={bad === 'cost' ? 'Enter an amount like 148' : undefined} placeholder="148" />
          <Field label="Each">
            <SegmentedControl
              value={f.costPeriod as 'month' | 'year'}
              onChange={set('costPeriod')}
              options={[
                { value: 'month', label: 'Month' },
                { value: 'year', label: 'Year' },
              ]}
            />
          </Field>
        </FieldRow>
        <FieldRow>
          <SelectField label="How it is paid" value={f.paymentMethod} onChange={set('paymentMethod')} options={[{ value: '', label: 'Not sure' }, ...PAYMENT_METHODS]} />
          <NumberField label="Paid on" value={f.paymentDay} onChange={(v) => (setBad(''), set('paymentDay')(v))} error={bad === 'paymentDay' ? 'A day from 1 to 31' : undefined} suffix="of the month" placeholder="15" inputMode="numeric" />
        </FieldRow>
        <DateField label={f.kind === 'home-insurance' ? 'Renewal date' : 'Contract or fixed deal ends'} value={f.contractEnds} onChange={set('contractEnds')} />
        <Switch
          checked={f.inBudget}
          onChange={set('inBudget')}
          label="Count this in the household budget"
        />
        <MoreDetails label="Phone, website and notes" open={Boolean(utility && (utility.phone || utility.website || utility.notes))}>
          <FieldRow>
            <TextField label="Phone" value={f.phone} onChange={set('phone')} type="tel" maxLength={40} />
            <TextField label="Website" value={f.website} onChange={set('website')} placeholder="octopus.energy" maxLength={200} inputMode="url" autoCapitalize="none" />
          </FieldRow>
          <NotesField value={f.notes} onChange={set('notes')} placeholder="Login email, who the account is in the name of…" />
        </MoreDetails>
      </form>
      {utility && <Attachments ownerType="house.utility" ownerId={utility.id} title="Bills and contract" labels={['Bill', 'Contract', 'Policy']} />}
    </Modal>
  );
}

function ProviderCard({ u, onOpen }: { u: HouseUtility; onOpen: () => void }) {
  const meta = utilityMeta(u.kind);
  const ending = u.contractDaysLeft !== null && u.contractDaysLeft <= 30;
  return (
    <li className="house-provider">
      <button type="button" className="house-row" onClick={onOpen}>
        <IconTile>{meta.icon}</IconTile>
        <span className="house-row__text">
          <span className="house-row__title">{u.supplier || meta.label}</span>
          <span className="house-row__sub">{[u.supplier ? meta.label : null, u.tariff, u.accountNumber && `Acct ${u.accountNumber}`].filter(Boolean).join(' · ')}</span>
          {(u.contractEnds || !u.inBudget) && (
            <span className="house-row__meta">
              {u.contractEnds && u.contractDaysLeft !== null && (
                <Pill tone={u.contractDaysLeft < 0 ? 'danger' : ending ? 'warning' : 'quiet'}>{u.contractDaysLeft < 0 ? `Ended ${shortDate(u.contractEnds)}` : `${u.kind === 'home-insurance' ? 'Renews' : 'Ends'} ${ending ? inDays(u.contractDaysLeft) : shortDate(u.contractEnds)}`}</Pill>
              )}
              {!u.inBudget && <Pill tone="quiet">Not in the budget</Pill>}
              <AttachmentCount ownerType="house.utility" ownerId={u.id} />
            </span>
          )}
        </span>
        <span className="house-row__end">
          {u.cost !== null && (
            <>
              <span className="tabular">{money(u.cost)}</span>
              <span className="muted">a {u.costPeriod}</span>
            </>
          )}
        </span>
      </button>
      {(u.phone || u.website) && (
        <div className="house-provider__links">
          {u.phone && (
            <a href={telHref(u.phone)} className="house-callchip">
              <Phone size={14} aria-hidden /> {u.phone}
            </a>
          )}
          {u.website && (
            <a href={webHref(u.website)} target="_blank" rel="noopener noreferrer" className="house-callchip">
              <Globe size={14} aria-hidden /> Website
            </a>
          )}
        </div>
      )}
    </li>
  );
}

function Providers({ onAdd, onOpen }: { onAdd: (kind?: HouseUtilityKind) => void; onOpen: (u: HouseUtility) => void }) {
  const query = useUtilities();
  const renewals = useRenewals();
  const list = query.data;
  if (query.isPending) return <LoadingBlock label="Loading your providers…" />;
  if (query.isError || !list) return <LoadError what="your providers" error={query.error} onRetry={() => void query.refetch()} />;

  const have = new Set(list.map((u) => u.kind));
  // Something already kept in Renewals (the TV licence, home insurance…) is not "still to add" here as well.
  const inRenewals = new Set((renewals.data ?? []).filter((r) => !r.archived).map((r) => r.kind as string));
  // Dual fuel covers both gas and electricity.
  const missing = UTILITY_KINDS.filter((k) => k.value !== 'other' && k.value !== 'phone' && !have.has(k.value) && !(k.subject && inRenewals.has(k.subject)) && !((k.value === 'electricity' || k.value === 'gas') && have.has('energy')) && !(k.value === 'energy' && (have.has('electricity') || have.has('gas'))));
  const monthly = list.reduce((sum, u) => sum + (u.monthlyCost ?? 0), 0);

  return (
    <>
      {list.length === 0 ? (
        <EmptyState icon="🧾" title="No providers yet" body="Note who supplies the house and the account numbers." />
      ) : (
        <>
          {monthly > 0 && (
            <p className="house-summaryline">
              <strong>About {pounds(monthly)} a month</strong> across {list.filter((u) => u.cost !== null).length} {list.filter((u) => u.cost !== null).length === 1 ? 'bill' : 'bills'}
            </p>
          )}
          <ul className="house-rows house-rows--cards">
            {list.map((u) => (
              <ProviderCard key={u.id} u={u} onOpen={() => onOpen(u)} />
            ))}
          </ul>
        </>
      )}
      {missing.length > 0 && (
        <section className="house-section" aria-label="Add a provider">
          <p className="house-help">{list.length ? 'Still to add:' : 'Start with:'}</p>
          <div className="house-quickadd">
            {missing.map((k) => (
              <Button key={k.value} onClick={() => onAdd(k.value)}>
                <span aria-hidden>{k.icon}</span> {k.label}
              </Button>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

/* ───────── Meters ───────── */

function MeterSheet({ target, onClose }: { target: { meter?: HouseMeter; kind?: HouseMeterKind } | null; onClose: () => void }) {
  const meter = target?.meter;
  const { run, busy } = useAct();
  const [f, set, setAll] = useFields({ kind: 'electricity' as string, name: '', serial: '', supplyNumber: '', location: '', unit: 'kWh', notes: '' });

  useEffect(() => {
    if (!target) return;
    const kind = meter?.kind ?? target.kind ?? 'electricity';
    setAll(meter ? { kind, name: meter.name, serial: meter.serial, supplyNumber: meter.supplyNumber, location: meter.location, unit: meter.unit, notes: meter.notes } : { kind, name: '', serial: '', supplyNumber: '', location: '', unit: meterMeta(kind).unit, notes: '' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(target), meter?.id, target?.kind]);

  const meta = meterMeta(f.kind as HouseMeterKind);
  const units = f.kind === 'electricity' ? ['kWh'] : f.kind === 'gas' ? ['m³', 'ft³', 'kWh'] : ['m³', 'litres'];
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const input: HouseMeterInput = { kind: f.kind as HouseMeterKind, name: f.name.trim(), serial: f.serial.trim(), supplyNumber: f.supplyNumber.trim(), location: f.location.trim(), unit: f.unit, notes: f.notes.trim() };
    if (await run(() => (meter ? houseApi.updateMeter(meter.id, input) : houseApi.createMeter(input)), meter ? 'Saved' : `${meta.label} meter added`)) onClose();
  };
  const remove = async () => {
    if (!meter) return;
    if (!(await confirmDialog({ title: `Delete the ${meterMeta(meter.kind).label.toLowerCase()} meter?`, body: meter.readings.length ? `Its ${meter.readings.length} readings and their photos go too.` : undefined, confirmLabel: 'Delete', danger: true }))) return;
    if (await run(() => houseApi.deleteMeter(meter.id), 'Deleted')) onClose();
  };

  return (
    <Modal
      open={Boolean(target)}
      onClose={onClose}
      title={meter ? `${meta.label} meter` : 'Add a meter'}
      footer={<SheetFooter formId="house-meter-form" saving={busy} saveLabel={meter ? 'Save' : 'Add'} onCancel={onClose} onDelete={meter ? () => void remove() : undefined} />}
    >
      <form id="house-meter-form" className="house-form" onSubmit={(e) => void submit(e)}>
        <FieldRow>
          <SelectField
            label="Which meter?"
            value={f.kind}
            onChange={(kind) => setAll((v) => ({ ...v, kind, unit: meterMeta(kind as HouseMeterKind).unit }))}
            options={METER_KINDS.map((k) => ({ value: k.value, label: k.label }))}
          />
          <SelectField label="It counts in" value={f.unit} onChange={set('unit')} hint={f.kind === 'gas' ? 'Newer meters count m³; older ones ft³.' : undefined} options={(units.includes(f.unit) ? units : [f.unit, ...units]).map((u) => ({ value: u, label: u }))} />
        </FieldRow>
        <TextField label="Where is it?" value={f.location} onChange={set('location')} placeholder="Cupboard under the stairs" maxLength={200} />
        <FieldRow>
          <TextField label="Serial number" value={f.serial} onChange={set('serial')} hint="Printed on the meter itself." maxLength={60} />
          <TextField label={meta.numberLabel} value={f.supplyNumber} onChange={set('supplyNumber')} hint="On your bill." maxLength={60} />
        </FieldRow>
        <TextField label="Name (only if you have two)" value={f.name} onChange={set('name')} placeholder="Garage" maxLength={60} />
        <NotesField value={f.notes} onChange={set('notes')} placeholder="How to read it, which button to press…" rows={2} />
      </form>
    </Modal>
  );
}

const READING_SOURCE_OPTIONS: { value: HouseReadingSource; label: string }[] = [
  { value: 'manual', label: 'Read off the meter' },
  { value: 'photo', label: 'From a photo of the meter' },
  { value: 'smart-meter', label: 'Smart meter display or app' },
  { value: 'supplier', label: 'From the supplier (bill or app)' },
  { value: 'estimate', label: 'An estimate' },
];
const SOURCE_WORDS: Record<HouseReadingSource, string> = { manual: 'Read off the meter', photo: 'From a photo', 'smart-meter': 'Smart meter', supplier: 'From the supplier', estimate: 'Estimate' };
const KIND_WORDS: Record<HouseReadingKind, string | null> = { reading: null, 'meter-change': 'New meter', correction: 'Correction' };
const sortKey = (r: HouseReading) => `${r.date} ${r.time} ${r.createdAt}`;
/** "Mon 7 Dec, 08:30" — the time only when it was kept (older readings are all at 12:00). */
const when = (r: Pick<HouseReading, 'date' | 'time'>) => `${shortDate(r.date)}${r.time && r.time !== '12:00' ? `, ${r.time}` : ''}`;
const usageWords = (r: HouseReading, unit: string) =>
  r.kind === 'meter-change'
    ? 'New meter: counting starts again'
    : r.usage !== null && r.days !== null
      ? r.days === 0
        ? `${num(r.usage, 1)} ${unit} since earlier that day`
        : `${num(r.usage, 1)} ${unit} in ${r.days === 1 ? '1 day' : `${r.days} days`}`
      : r.days !== null
        ? 'Reading went down'
        : 'First reading';

/** Take a reading for every meter in one go — the monthly job. */
function ReadingsSheet({ open, meters, only, onClose }: { open: boolean; meters: HouseMeter[]; only: HouseMeter | null; onClose: () => void }) {
  const today = useToday();
  const { run, busy } = useAct();
  const list = only ? [only] : meters;
  const [date, setDate] = useState(today);
  const [time, setTime] = useState('');
  const [source, setSource] = useState<HouseReadingSource>('manual');
  const [values, setValues] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<{ meter: HouseMeter; reading: HouseReading }[] | null>(null);

  useEffect(() => {
    if (!open) return;
    setDate(today);
    setTime('');
    setSource('manual');
    setValues({});
    setErrors({});
    setSaved(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, only?.id]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const entries: { meter: HouseMeter; value: number; kind?: HouseReadingKind }[] = [];
    const problems: Record<string, string> = {};
    for (const m of list) {
      const n = toNumber(values[m.id] ?? '');
      if (n === undefined) problems[m.id] = 'Just the numbers, like 12640';
      else if (n !== null) entries.push({ meter: m, value: n });
    }
    setErrors(problems);
    if (Object.keys(problems).length) return;
    if (!entries.length) return setErrors({ [list[0].id]: 'Type the number on the meter' });
    // A meter only counts up: a lower number is nearly always a slip of the finger (or a new meter).
    const on = date || today;
    const at = `${on} ${time || (on === today ? '99:99' : '12:00')}`;
    for (const entry of entries) {
      const before = entry.meter.readings.filter((r) => `${r.date} ${r.time}` <= at).sort((a, b) => sortKey(b).localeCompare(sortKey(a)))[0];
      if (before && entry.value < before.value) {
        const newMeter = await confirmDialog({
          title: `${label(entry.meter)}: lower than last time?`,
          body: `${num(entry.value)} is less than the ${num(before.value)} read on ${when(before)}. Check the number first. If the meter has been replaced, save it as a new meter. If the last reading was wrong, cancel and tap that reading to correct it.`,
          confirmLabel: 'It’s a new meter',
        });
        if (!newMeter) return;
        entry.kind = 'meter-change';
        continue;
      }
      // The same question the other way: an extra digit makes a meter look like it ran for months in a day.
      const nowTime = new Date().toTimeString().slice(0, 5);
      const high = muchHigherThanUsual(entry.meter.readings, entry.value, on, time || (on === today ? nowTime : '12:00'));
      if (high) {
        const unit = entry.meter.unit ? ` ${entry.meter.unit}` : '';
        const days = Math.round(high.days);
        const ok = await confirmDialog({
          title: `${label(entry.meter)}: much higher than usual?`,
          body: `${num(entry.value)} would mean ${num(high.used)}${unit} used since ${when(high.before)}${days > 1 ? ` (${days} days)` : ''}${high.usualPerDay !== null ? `, when it is usually about ${num(high.usualPerDay)}${unit} a day` : ''}. Check the number on the meter — an extra digit is easy to type.`,
          confirmLabel: 'The number is right',
          cancelLabel: 'Check it',
        });
        if (!ok) return;
      }
    }
    const done: { meter: HouseMeter; reading: HouseReading }[] = [];
    let repeats = 0;
    for (const entry of entries) {
      const after = await run(() =>
        houseApi.addReading(entry.meter.id, { date: on, ...(time ? { time } : {}), value: entry.value, ...(source !== 'manual' ? { source } : {}), ...(entry.kind ? { kind: entry.kind } : {}) }),
      );
      if (!after) continue;
      if (after.alreadySaved) {
        repeats++;
        continue;
      }
      const reading = after.readings.filter((r) => r.value === entry.value && r.date === on).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      if (reading) done.push({ meter: after, reading });
    }
    if (repeats) toast(repeats === 1 && entries.length === 1 ? 'Already saved — that reading was saved a moment ago.' : `${repeats === entries.length ? 'All' : repeats} of those were already saved a moment ago.`, 'info');
    if (done.length) setSaved(done);
    else if (repeats) onClose();
  };

  const label = (m: HouseMeter) => `${meterMeta(m.kind).label}${m.name ? ` (${m.name})` : ''}`;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={saved ? 'Readings saved' : only ? `${label(only)} reading` : 'Take your meter readings'}
      footer={
        saved ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <SheetFooter formId="house-readings-form" saving={busy} saveLabel="Save" onCancel={onClose} />
        )
      }
    >
      {saved ? (
        <div className="house-form">
          {saved.map(({ meter, reading }) => (
            <div key={reading.id} className="house-saved">
              <p>
                <strong>
                  {meterMeta(meter.kind).icon} {label(meter)}: {num(reading.value)}
                </strong>
                <span className="muted"> · {usageWords(reading, meter.unit)}</span>
              </p>
              <Attachments ownerType="house.reading" ownerId={reading.id} title="Photo of the meter" labels={['Meter photo']} accept="image/*" compact emptyHint="Add a photo as proof of the reading." />
            </div>
          ))}
        </div>
      ) : (
        <form id="house-readings-form" className="house-form" onSubmit={(e) => void submit(e)}>
          <DateField label="Read on" value={date} onChange={setDate} max={today} required />
          {list.map((m, i) => (
            <NumberField
              key={m.id}
              label={`${meterMeta(m.kind).icon} ${label(m)}`}
              value={values[m.id] ?? ''}
              onChange={(v) => (setErrors({}), setValues((cur) => ({ ...cur, [m.id]: v })))}
              error={errors[m.id]}
              suffix={m.unit}
              placeholder={m.latest ? String(m.latest.value) : ''}
              hint={[m.latest ? `Last time: ${num(m.latest.value)} on ${when(m.latest)}` : 'First reading', m.location].filter(Boolean).join(' · ')}
              autoFocus={i === 0}
            />
          ))}
          {!only && list.length > 1 && <p className="house-help">Leave one blank to skip it.</p>}
          <MoreDetails label="More options">
            <TextField label="Time" type="time" value={time} onChange={setTime} hint={date === today ? 'Leave blank for now' : 'Leave blank for midday'} />
            <SelectField label="Where the number came from" value={source} onChange={(v) => setSource(v as HouseReadingSource)} options={READING_SOURCE_OPTIONS} />
          </MoreDetails>
        </form>
      )}
    </Modal>
  );
}

function ReadingSheet({ target, onClose }: { target: { meter: HouseMeter; reading: HouseReading } | null; onClose: () => void }) {
  const { run, busy } = useAct();
  const members = useMembers();
  const [fixing, setFixing] = useState(false);
  const [value, setValue] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | undefined>();
  useEffect(() => {
    setFixing(false);
    setValue('');
    setNote('');
    setError(undefined);
  }, [target?.reading.id]);
  if (!target) return null;
  const { meter, reading } = target;
  const who = (id: string | null) => (id ? (members.find((m) => m.id === id)?.name ?? 'someone who has left') : 'someone');
  const isCorrected = Boolean(reading.correctedAt);
  const replaced = reading.corrects ? meter.corrected.find((r) => r.id === reading.corrects) : undefined;
  const remove = async () => {
    const body = reading.corrects ? `${num(reading.value)} on ${when(reading)}. The reading it corrected comes back.` : `${num(reading.value)} on ${when(reading)}.`;
    if (!(await confirmDialog({ title: 'Delete this reading?', body, confirmLabel: 'Delete', danger: true }))) return;
    if (await run(() => houseApi.deleteReading(meter.id, reading.id), 'Reading deleted')) onClose();
  };
  const correct = async (e: FormEvent) => {
    e.preventDefault();
    const n = toNumber(value);
    if (n === undefined || n === null) return setError('Just the numbers, like 12640');
    if (n === reading.value) return setError('That is the same number');
    const after = await run(() => houseApi.correctReading(meter.id, reading.id, { value: n, ...(note.trim() ? { note: note.trim() } : {}) }), 'Corrected — the old reading is kept in the history');
    if (after) onClose();
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={`${meterMeta(meter.kind).label} · ${when(reading)}`}
      footer={
        fixing ? (
          <SheetFooter formId="house-correct-form" saving={busy} saveLabel="Save correction" onCancel={() => setFixing(false)} />
        ) : (
          <>
            {!isCorrected && (
              <Button variant="ghost" onClick={() => void remove()} disabled={busy} className="house-sheetfoot__delete">
                Delete
              </Button>
            )}
            {!isCorrected && (
              <Button variant="secondary" icon={<Pencil size={16} />} onClick={() => setFixing(true)}>
                Correct it
              </Button>
            )}
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </>
        )
      }
    >
      {isCorrected && (
        <p className="house-note house-warn" role="status">
          Corrected by {who(reading.correctedBy)} on {shortDate(reading.correctedAt!.slice(0, 10))}. It is kept here for the record but no longer counts.
        </p>
      )}
      {fixing ? (
        <form id="house-correct-form" className="house-form" onSubmit={(e) => void correct(e)}>
          <NumberField label="The right number" value={value} onChange={(v) => (setError(undefined), setValue(v))} error={error} suffix={meter.unit} placeholder={String(reading.value)} autoFocus />
          <TextField label="Why (optional)" value={note} onChange={setNote} placeholder="Misread a digit" maxLength={200} />
        </form>
      ) : (
        <>
          <dl className="house-facts">
            <Fact label="Reading">
              {num(reading.value)} {meter.unit}
            </Fact>
            <Fact label="Used since the one before">{isCorrected ? null : usageWords(reading, meter.unit)}</Fact>
            <Fact label="A day">{reading.perDay !== null && !isCorrected ? `${num(reading.perDay, 1)} ${meter.unit}` : null}</Fact>
            <Fact label="Where it came from">{SOURCE_WORDS[reading.source]}</Fact>
            <Fact label="Type">{KIND_WORDS[reading.kind]}</Fact>
            <Fact label="Meter serial">{reading.serial || null}</Fact>
            <Fact label="Replaces">{replaced ? `${num(replaced.value)} ${meter.unit}, read on ${when(replaced)}` : null}</Fact>
            <Fact label="Saved by">{reading.createdBy ? who(reading.createdBy) : null}</Fact>
            <Fact label="Note">{reading.note}</Fact>
          </dl>
          <Attachments ownerType="house.reading" ownerId={reading.id} title="Photo of the meter" labels={['Meter photo']} accept="image/*" emptyHint="Add a photo as proof of the reading." />
        </>
      )}
    </Modal>
  );
}

function MeterCard({ meter, onRead, onEdit, onReading }: { meter: HouseMeter; onRead: () => void; onEdit: () => void; onReading: (r: HouseReading) => void }) {
  const meta = meterMeta(meter.kind);
  const [all, setAll] = useState(false);
  const [showCorrected, setShowCorrected] = useState(false);
  const shown = all ? meter.readings : meter.readings.slice(0, 4);
  const stale = meter.daysSinceReading !== null && meter.daysSinceReading >= 35;
  const corrected = meter.corrected ?? [];
  return (
    <Card className="house-meter">
      <header className="house-meter__head">
        <IconTile>{meta.icon}</IconTile>
        <div className="house-row__text">
          <h2>
            {meta.label}
            {meter.name && ` · ${meter.name}`}
          </h2>
          <span className="house-row__sub">{[meter.location, meter.serial && `S/N ${meter.serial}`, meter.supplyNumber && `${meter.kind === 'electricity' ? 'Supply number (MPAN)' : meter.kind === 'gas' ? 'Supply number (MPRN)' : 'Supply number'} ${meter.supplyNumber}`].filter(Boolean).join(' · ') || 'Tap the pencil to note where it is and its serial number'}</span>
        </div>
        <Button size="sm" variant="ghost" icon={<Pencil size={16} />} onClick={onEdit} aria-label={`Edit the ${meta.label.toLowerCase()} meter`} />
      </header>

      {meter.latest ? (
        <div className="house-meter__latest">
          <div>
            <span className="house-stat__label">Latest reading</span>
            <span className="house-meter__value tabular">
              {num(meter.latest.value)} <small>{meter.unit}</small>
            </span>
            <span className={clsx('house-stat__note', stale && 'house-warn')}>
              {when(meter.latest)} · {meter.daysSinceReading === 0 ? 'today' : inDays(-(meter.daysSinceReading ?? 0))}
            </span>
          </div>
          {meter.averagePerDay !== null && (
            <div>
              <span className="house-stat__label">On average</span>
              <span className="house-meter__value tabular">
                {num(meter.averagePerDay, 1)} <small>{meter.unit} a day</small>
              </span>
              {meter.estimatedCostPerDay !== null && <span className="house-stat__note">about {money(meter.estimatedCostPerDay)} a day at your tariff, before standing charges</span>}
            </div>
          )}
        </div>
      ) : (
        <p className="house-help">No readings yet.</p>
      )}

      <UsageChart readings={meter.readings} unit={meter.unit} />

      <Button variant={stale || !meter.latest ? 'primary' : 'secondary'} icon={<Plus size={18} />} onClick={onRead}>
        Add a reading
      </Button>

      {meter.readings.length > 0 && (
        <>
          <ul className="house-log">
            {shown.map((r) => (
              <li key={r.id}>
                <button type="button" className="house-log__button" onClick={() => onReading(r)}>
                  <span className="house-log__main">
                    <strong>{when(r)}</strong>
                    <span className="muted">
                      {usageWords(r, meter.unit)}
                      {r.kind === 'correction' && ' · corrected'}
                      {r.source !== 'manual' && ` · ${SOURCE_WORDS[r.source].toLowerCase()}`}
                      {r.note && ` · ${r.note}`}
                    </span>
                  </span>
                  <AttachmentCount ownerType="house.reading" ownerId={r.id} />
                  <span className="tabular">{num(r.value)}</span>
                  <ChevronRight size={16} aria-hidden className="house-chevron" />
                </button>
              </li>
            ))}
          </ul>
          {meter.readings.length > 4 && (
            <button type="button" className="house-toggle" aria-expanded={all} onClick={() => setAll((v) => !v)}>
              <ChevronRight size={18} aria-hidden className={clsx(all && 'is-open')} />
              {all ? 'Show fewer' : `Show all ${meter.readings.length} readings`}
            </button>
          )}
        </>
      )}
      {corrected.length > 0 && (
        <>
          <button type="button" className="house-toggle" aria-expanded={showCorrected} onClick={() => setShowCorrected((v) => !v)}>
            <ChevronRight size={18} aria-hidden className={clsx(showCorrected && 'is-open')} />
            {showCorrected ? 'Hide corrected readings' : `${corrected.length === 1 ? '1 corrected reading' : `${corrected.length} corrected readings`} kept for the record`}
          </button>
          {showCorrected && (
            <ul className="house-log house-log--corrected">
              {corrected.map((r) => (
                <li key={r.id}>
                  <button type="button" className="house-log__button" onClick={() => onReading(r)}>
                    <span className="house-log__main">
                      <strong>{when(r)}</strong>
                      <span className="muted">Corrected{r.correctedAt ? ` on ${shortDate(r.correctedAt.slice(0, 10))}` : ''}</span>
                    </span>
                    <span className="tabular house-struck">{num(r.value)}</span>
                    <ChevronRight size={16} aria-hidden className="house-chevron" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}

function Meters() {
  const query = useMeters();
  const settings = useHouseSettings();
  const { run } = useAct();
  const [sheet, setSheet] = useState<{ meter?: HouseMeter; kind?: HouseMeterKind } | null>(null);
  const [reading, setReading] = useState<{ open: boolean; only: HouseMeter | null }>({ open: false, only: null });
  const [viewing, setViewing] = useState<{ meter: HouseMeter; reading: HouseReading } | null>(null);
  const meters = query.data;

  if (query.isPending) return <LoadingBlock label="Loading your meters…" />;
  if (query.isError || !meters) return <LoadError what="your meters" error={query.error} onRetry={() => void query.refetch()} />;

  const have = new Set(meters.map((m) => m.kind));
  const missing = METER_KINDS.filter((k) => !have.has(k.value));
  const s = settings.data;

  return (
    <>
      {meters.length === 0 ? (
        <EmptyState
          icon="🔢"
          title="No meters yet"
          body="Add your electricity, gas and water meters, then take a reading each month."
        />
      ) : (
        <>
          {meters.length > 1 && (
            <Button variant="primary" icon={<Plus size={18} />} onClick={() => setReading({ open: true, only: null })} className="house-readall">
              Take all the readings
            </Button>
          )}
          <div className="house-meters">
            {meters.map((m) => (
              <MeterCard key={m.id} meter={m} onRead={() => setReading({ open: true, only: m })} onEdit={() => setSheet({ meter: m })} onReading={(r) => setViewing({ meter: m, reading: r })} />
            ))}
          </div>
        </>
      )}

      {missing.length > 0 && (
        <section className="house-section" aria-label="Add a meter">
          <p className="house-help">{meters.length ? 'Add another meter:' : 'Add your meters:'}</p>
          <div className="house-quickadd">
            {missing.map((k) => (
              <Button key={k.value} onClick={() => setSheet({ kind: k.value })}>
                <span aria-hidden>{k.icon}</span> {k.label}
              </Button>
            ))}
          </div>
        </section>
      )}
      {missing.length === 0 && (
        <Button icon={<Plus size={18} />} onClick={() => setSheet({})} className="house-readall">
          Add another meter
        </Button>
      )}

      {s && meters.length > 0 && (
        <Card className="house-reminder">
          <Switch checked={s.meterReminder} onChange={(v) => void run(() => houseApi.patchSettings({ meterReminder: v }))} label="Remind us to take readings" description="Once a month." />
          {s.meterReminder && (
            <label className="house-reminder__day">
              <span>On the</span>
              <Select value={String(s.meterReminderDay)} onChange={(e) => void run(() => houseApi.patchSettings({ meterReminderDay: Number(e.target.value) }))} aria-label="Day of the month">
                {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </Select>
              <span>of each month</span>
            </label>
          )}
        </Card>
      )}

      <MeterSheet target={sheet} onClose={() => setSheet(null)} />
      <ReadingsSheet open={reading.open} meters={meters} only={reading.only} onClose={() => setReading({ open: false, only: null })} />
      <ReadingSheet target={viewing} onClose={() => setViewing(null)} />
    </>
  );
}

/* ───────── The page ───────── */

/** /house/utilities — who supplies the house, and the meter readings. */
export function UtilitiesPage() {
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get('tab') === 'meters' ? 'meters' : 'providers';
  const utilities = useUtilities();
  const [sheet, setSheet] = useState<{ utility?: HouseUtility; kind?: HouseUtilityKind } | null>(null);

  // A link from a reminder (?provider=…) opens that provider.
  const wanted = params.get('provider');
  useEffect(() => {
    if (!wanted || !utilities.data) return;
    const found = utilities.data.find((u) => u.id === wanted);
    if (found) setSheet({ utility: found });
    setParams({}, { replace: true });
  }, [wanted, utilities.data, setParams]);

  const open = sheet?.utility ? (utilities.data?.find((u) => u.id === sheet.utility!.id) ?? sheet.utility) : undefined;

  return (
    <HousePage
      title="Bills and meters"
      subtitle="Who supplies the house, what it costs, and the meter readings"
      actions={
        tab === 'providers' ? (
          <Button variant="primary" icon={<Plus size={18} />} onClick={() => setSheet({})}>
            Add
          </Button>
        ) : undefined
      }
    >
      <SegmentedControl<Tab>
        value={tab}
        onChange={(t) => setParams(t === 'meters' ? { tab: 'meters' } : {}, { replace: true })}
        options={[
          { value: 'providers', label: 'Providers' },
          { value: 'meters', label: 'Meter readings' },
        ]}
      />
      {tab === 'providers' ? <Providers onAdd={(kind) => setSheet({ kind })} onOpen={(utility) => setSheet({ utility })} /> : <Meters />}
      <UtilitySheet target={sheet ? { ...sheet, utility: open } : null} onClose={() => setSheet(null)} />
    </HousePage>
  );
}
