import { useEffect, useState, type FormEvent } from 'react';
import { Check, Plus, RefreshCw } from 'lucide-react';
import type { VehicleDetail, VehicleKeyDate, VehicleKeyDateInput, VehicleKeyDateKind } from '@homewick/shared';
import { PlusButton, usePlusLocked } from '../../lib/licence';
import { Button, Card, Field, Modal, SectionTitle, SegmentedControl, Select, TextArea, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { ApiRequestError } from '../../lib/api';
import { calls, useAct, useDvlaStatus } from './api';
import { ago, dateLabel, isDate, kindInfo, KINDS, money, NOT_LOGGED, num, parseNum, str, todayIso } from './format';
import { useAuth } from '../../lib/auth';
import { Basis, DuePill, NumField, whenLine } from './parts';
import { safeHref } from '../../lib/safeLink';

const SOURCE_LABEL: Record<VehicleKeyDate['source'], string> = { dvla: 'From DVLA', calculated: 'Worked out from first registration', manual: 'Entered by you' };

type Repeat = 'yearly' | 'two-yearly' | 'once';
const repeatOf = (months: number | null): Repeat => (months === null ? 'once' : months === 24 ? 'two-yearly' : 'yearly');
const monthsOf = (r: Repeat): number | null => (r === 'once' ? null : r === 'two-yearly' ? 24 : 12);

interface Draft {
  kind: VehicleKeyDateKind;
  title: string;
  dueDate: string;
  repeat: Repeat;
  provider: string;
  policyNumber: string;
  cost: string;
  costPeriod: 'year' | 'month';
  intervalMiles: string;
  lastDoneMiles: string;
  notes: string;
}

const draftFor = (kind: VehicleKeyDateKind): Draft => ({
  kind,
  title: '',
  dueDate: '',
  repeat: repeatOf(kindInfo(kind).repeatMonths),
  provider: '',
  policyNumber: '',
  cost: '',
  costPeriod: 'year',
  intervalMiles: '',
  lastDoneMiles: '',
  notes: '',
});
const draftFrom = (d: VehicleKeyDate): Draft => ({
  kind: d.kind,
  title: d.kind === 'custom' ? d.title : '',
  dueDate: d.dueDate ?? '',
  repeat: repeatOf(d.repeatMonths),
  provider: d.provider,
  policyNumber: d.policyNumber,
  cost: str(d.cost),
  costPeriod: d.costPeriod,
  intervalMiles: str(d.intervalMiles),
  lastDoneMiles: str(d.lastDoneMiles),
  notes: d.notes,
});

export type DateTarget = { date: VehicleKeyDate } | { kind: VehicleKeyDateKind | null };

/** Add or edit a key date. Adding starts with "what is it?", which fills in sensible defaults. */
export function KeyDateEditor({ v, target, onClose }: { v: VehicleDetail; target: DateTarget | null; onClose: () => void }) {
  const add = useAct(calls.addDate);
  const update = useAct(calls.updateDate);
  const remove = useAct(calls.removeDate);
  const editing = target && 'date' in target ? target.date : null;
  const [d, setD] = useState<Draft | null>(null);
  const [showErrors, setShowErrors] = useState(false);

  useEffect(() => {
    if (!target) return;
    setShowErrors(false);
    if ('date' in target) setD(draftFrom(target.date));
    else setD(target.kind ? draftFor(target.kind) : null);
  }, [target]);

  if (!target) return null;

  if (!d) {
    return (
      <Modal open onClose={onClose} title="What is the date for?" size="lg">
        <div className="veh-kinds" role="list">
          {KINDS.map((k) => (
            <button key={k.kind} type="button" role="listitem" className="veh-kind" onClick={() => setD(draftFor(k.kind))}>
              <span className="veh-kind__emoji" aria-hidden>
                {k.emoji}
              </span>
              <span className="veh-kind__label">{k.label}</span>
            </button>
          ))}
        </div>
      </Modal>
    );
  }

  const info = kindInfo(d.kind);
  const set = (patch: Partial<Draft>) => setD((x) => (x ? { ...x, ...patch } : x));
  const cost = parseNum(d.cost);
  const interval = parseNum(d.intervalMiles);
  const lastMiles = parseNum(d.lastDoneMiles);
  const byMiles = d.kind === 'service' && interval !== null;
  const errors = {
    title: d.kind === 'custom' && !d.title.trim() ? 'Say what it is for' : null,
    dueDate: d.dueDate ? (isDate(d.dueDate) ? null : 'Pick a date') : byMiles ? null : 'Pick a date',
    cost: Number.isNaN(cost) || (cost !== null && cost < 0) ? 'An amount in pounds' : null,
    intervalMiles: Number.isNaN(interval) || (interval !== null && (interval < 500 || !Number.isInteger(interval))) ? 'A number of miles, such as 18000' : null,
    lastDoneMiles: Number.isNaN(lastMiles) || (lastMiles !== null && (lastMiles < 0 || !Number.isInteger(lastMiles))) ? 'The odometer reading at the last service' : byMiles && lastMiles === null ? 'Needed for the next due date (0 for a new car)' : null,
  };
  const invalid = Object.values(errors).some(Boolean);
  const err = (key: keyof typeof errors) => (showErrors ? errors[key] : null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (invalid) return;
    const input: VehicleKeyDateInput = {
      kind: d.kind,
      title: d.kind === 'custom' ? d.title.trim() : '',
      dueDate: d.dueDate || null,
      repeatMonths: monthsOf(d.repeat),
      provider: d.provider,
      policyNumber: d.policyNumber,
      cost,
      costPeriod: d.costPeriod,
      intervalMiles: d.kind === 'service' ? interval : null,
      lastDoneMiles: d.kind === 'service' ? lastMiles : null,
      notes: d.notes,
    };
    const done = { onSuccess: () => (toast('Saved', 'success'), onClose()), onError: toastError };
    if (editing) update.mutate({ id: v.id, dateId: editing.id, patch: input }, done);
    else add.mutate({ id: v.id, input }, done);
  };

  const del = async () => {
    if (!editing) return;
    if (!(await confirmDialog({ title: `Delete ${editing.title}?`, body: 'Its reminders go too.', confirmLabel: 'Delete', danger: true }))) return;
    remove.mutate({ id: v.id, dateId: editing.id }, { onSuccess: () => (toast('Deleted'), onClose()), onError: toastError });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`${info.emoji} ${editing ? editing.title : info.label}`}
      footer={
        <>
          {editing && (
            <Button variant="ghost" className="veh-danger" onClick={() => void del()}>
              Delete
            </Button>
          )}
          <span className="veh-spacer" />
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <PlusButton feature="vehicles.manage" variant="primary" type="submit" form="veh-date" loading={add.isPending || update.isPending}>
            Save
          </PlusButton>
        </>
      }
    >
      <form id="veh-date" className="veh-form" onSubmit={submit} noValidate>
        {d.kind === 'custom' && (
          <Field label="What is it?" error={err('title')}>
            <TextInput value={d.title} onChange={(e) => set({ title: e.target.value })} placeholder="Tyres checked, air-con regas…" maxLength={80} />
          </Field>
        )}
        <Field label={info.dateLabel} error={err('dueDate')} hint={d.kind === 'service' ? 'Leave empty to go by mileage alone' : undefined}>
          <TextInput type="date" value={d.dueDate} onChange={(e) => set({ dueDate: e.target.value })} />
        </Field>

        {d.kind === 'service' && (
          <div className="veh-form__row">
            <NumField label="Or every" value={d.intervalMiles} onChange={(intervalMiles) => set({ intervalMiles })} after="miles" decimal={false} placeholder="18000" hint="Whichever comes first" error={err('intervalMiles')} />
            <NumField label="Odometer at the last service" value={d.lastDoneMiles} onChange={(lastDoneMiles) => set({ lastDoneMiles })} after="miles" decimal={false} placeholder="0" error={err('lastDoneMiles')} />
          </div>
        )}

        {(info.repeatMonths !== null || d.kind === 'custom') && (
          <Field label="Comes round">
            <Select value={d.repeat} onChange={(e) => set({ repeat: e.target.value as Repeat })}>
              <option value="yearly">Every year</option>
              <option value="two-yearly">Every two years</option>
              <option value="once">Just this once</option>
            </Select>
          </Field>
        )}

        {info.provider && (
          <div className="veh-form__row">
            <Field label={info.provider}>
              <TextInput value={d.provider} onChange={(e) => set({ provider: e.target.value })} maxLength={80} />
            </Field>
            {info.policy && (
              <Field label="Policy number">
                <TextInput value={d.policyNumber} onChange={(e) => set({ policyNumber: e.target.value })} maxLength={60} />
              </Field>
            )}
          </div>
        )}

        {info.cost && (
          <div className="veh-form__row veh-form__row--cost">
            <NumField label={info.cost} value={d.cost} onChange={(c) => set({ cost: c })} before="£" error={err('cost')} hint="Optional. Counts in the budget." />
            {(d.kind === 'insurance' || d.kind === 'breakdown' || d.kind === 'tax') && (
              <div className="veh-fieldset veh-fieldset--inline">
                <SegmentedControl
                  size="sm"
                  options={[
                    // Saved as 'year', but it is the price each time it comes round.
                    { value: 'year', label: d.repeat === 'two-yearly' ? 'Each time' : 'A year' },
                    { value: 'month', label: 'A month' },
                  ]}
                  value={d.costPeriod}
                  onChange={(costPeriod) => set({ costPeriod })}
                />
              </div>
            )}
          </div>
        )}

        <Field label="Notes">
          <TextArea value={d.notes} onChange={(e) => set({ notes: e.target.value })} maxLength={2000} placeholder={d.kind === 'insurance' ? 'Excess, named drivers, where the certificate is…' : ''} />
        </Field>
      </form>
    </Modal>
  );
}

/** "Done": what it cost this time, and on to the next date. */
export function DoneSheet({ v, date, onClose }: { v: VehicleDetail; date: VehicleKeyDate | null; onClose: () => void }) {
  const done = useAct(calls.dateDone);
  const [doneOn, setDoneOn] = useState(todayIso());
  const [cost, setCost] = useState('');
  const [milesText, setMilesText] = useState('');
  const [garage, setGarage] = useState('');
  const [work, setWork] = useState('');
  const [nextDate, setNextDate] = useState('');
  const [showErrors, setShowErrors] = useState(false);

  useEffect(() => {
    if (!date) return;
    setDoneOn(todayIso());
    setCost(str(date.cost));
    setMilesText('');
    setGarage(date.provider);
    setWork('');
    setNextDate('');
    setShowErrors(false);
  }, [date]);

  if (!date) return null;
  const info = kindInfo(date.kind);
  const logged = date.kind === 'service' || date.kind === 'mot';
  // A service that also falls due by miles is counted on from the odometer.
  const byMiles = date.kind === 'service' && date.intervalMiles !== null;
  // Insurance and breakdown cover can move to someone new at renewal, as in Renewals' "Who it's with now".
  const withProvider = date.kind === 'insurance' || date.kind === 'breakdown';
  const costN = parseNum(cost);
  const milesN = parseNum(milesText);
  const errors = {
    doneOn: !isDate(doneOn) || doneOn > todayIso() ? 'A date up to today' : null,
    cost: Number.isNaN(costN) || (costN !== null && costN < 0) ? 'An amount in pounds' : null,
    miles: Number.isNaN(milesN) || (milesN !== null && (milesN < 0 || !Number.isInteger(milesN))) ? 'The odometer reading, in whole miles' : null,
    nextDate: nextDate && (!isDate(nextDate) || nextDate <= doneOn) ? 'A date after the day it was done' : date.repeatMonths === null && !nextDate ? 'When is it next due?' : null,
  };
  const invalid = Object.values(errors).some(Boolean);
  const err = (key: keyof typeof errors) => (showErrors ? errors[key] : null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (invalid) return;
    const send = (confirmed: boolean) =>
      done.mutate(
        // The due date on screen goes too: if someone else has marked it done meanwhile, the server says so (409) rather than rolling it on twice.
        {
          id: v.id,
          dateId: date.id,
          input: {
            dueDate: date.dueDate,
            doneOn,
            cost: costN,
            miles: logged ? milesN : undefined,
            garage: logged ? garage : undefined,
            work: logged ? work : undefined,
            provider: withProvider ? garage : undefined,
            nextDate: nextDate || undefined,
            ...(confirmed ? { confirmed } : {}),
          },
        },
        {
          onSuccess: (next) => {
            const saved = next.dueDate ? `Saved. Next due ${dateLabel(next.dueDate)}.` : 'Saved.';
            toast(next.readingNotLogged ? `${saved} ${NOT_LOGGED}` : saved, next.readingNotLogged ? 'info' : 'success');
            onClose();
          },
          onError: async (e) => {
            if (e instanceof ApiRequestError && e.code === 'check_reading') {
              if (await confirmDialog({ title: 'Is this right?', body: e.message, confirmLabel: 'The number is right', cancelLabel: 'Check it' })) send(true);
              return;
            }
            if (e instanceof ApiRequestError && e.status === 409) {
              // The list is fetched again (useAct does that whatever happens); close so the fresh date shows.
              toast('Someone already marked this as done.', 'info');
              onClose();
              return;
            }
            toastError(e);
          },
        },
      );
    send(false);
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`${date.title}: ${info.doneLabel?.toLowerCase() ?? 'done'}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <PlusButton feature="vehicles.manage" variant="primary" type="submit" form="veh-done" loading={done.isPending} icon={<Check size={18} />}>
            Save
          </PlusButton>
        </>
      }
    >
      <form id="veh-done" className="veh-form" onSubmit={submit} noValidate>
        <div className="veh-form__row">
          <Field label="When?" error={err('doneOn')}>
            <TextInput type="date" value={doneOn} max={todayIso()} onChange={(e) => setDoneOn(e.target.value)} />
          </Field>
          {info.cost && <NumField label="What did it cost?" value={cost} onChange={setCost} before="£" error={err('cost')} hint="Optional" />}
        </div>
        {withProvider && (
          <Field label="Who it's with now">
            <TextInput value={garage} onChange={(e) => setGarage(e.target.value)} maxLength={80} autoComplete="off" />
          </Field>
        )}
        {logged && (
          <>
            <div className="veh-form__row">
              <NumField label="Odometer" value={milesText} onChange={setMilesText} after="miles" decimal={false} error={err('miles')} hint={byMiles ? 'Optional. Left blank, Homewick estimates it from the mileage log.' : 'Optional. Goes into the mileage log too.'} />
              <Field label="Garage">
                <TextInput value={garage} onChange={(e) => setGarage(e.target.value)} maxLength={80} />
              </Field>
            </div>
            <Field label="What was done?">
              <TextArea value={work} onChange={(e) => setWork(e.target.value)} maxLength={2000} placeholder={date.kind === 'mot' ? 'Passed, advisory on rear tyres…' : 'Annual service, brake fluid, cabin filter…'} />
            </Field>
          </>
        )}
        <Field
          label="Next due"
          error={err('nextDate')}
          hint={date.repeatMonths !== null ? `Leave empty for ${date.kind === 'service' ? `${date.repeatMonths} months from the day it was done` : `the same date ${date.repeatMonths === 12 ? 'next year' : `in ${date.repeatMonths} months`}`}` : undefined}
        >
          <TextInput type="date" value={nextDate} onChange={(e) => setNextDate(e.target.value)} />
        </Field>
      </form>
    </Modal>
  );
}

/** The MOT rule for this vehicle, where its date came from, and the official guidance. */
function MotRule({ v }: { v: VehicleDetail }) {
  const mot = v.mot;
  if (!mot) return null;
  const tone = mot.historic || mot.checkGuidance ? 'veh-note veh-note--warning' : 'veh-note';
  return (
    <div className={tone}>
      <p className="veh-motrule__head">
        <strong>MOT rules</strong>
        {mot.basisLabel ? <Basis>Date: {mot.basisLabel.charAt(0).toLowerCase() + mot.basisLabel.slice(1)}</Basis> : null}
      </p>
      <p>{mot.rule}</p>
      <p className="veh-links">
        {mot.guidance.map((g) => (
          <a key={g.url} href={safeHref(g.url)} target="_blank" rel="noopener noreferrer">
            {g.label}
          </a>
        ))}
      </p>
    </div>
  );
}

/** The key dates of one vehicle, soonest first. */
export function KeyDates({ v }: { v: VehicleDetail }) {
  const locked = usePlusLocked('vehicles.manage');
  const dvlaReady = useDvlaStatus().data?.configured ?? false;
  const { isAdmin } = useAuth();
  const refresh = useAct(calls.dvlaRefresh);
  const check$ = v.dvlaCheck;
  // An adult may ask DVLA by hand once a day per car; an admin whenever they like.
  const waitUntil = !isAdmin && check$.nextManualCheckAt && Date.parse(check$.nextManualCheckAt) > Date.now() ? check$.nextManualCheckAt : null;
  const [target, setTarget] = useState<DateTarget | null>(null);
  const [doing, setDoing] = useState<VehicleKeyDate | null>(null);
  const have = new Set(v.keyDates.map((d) => d.kind));
  const starters = KINDS.filter((k) => ['mot', 'tax', 'insurance', 'service', 'breakdown'].includes(k.kind) && !have.has(k.kind));

  const check = () => refresh.mutate(v.id, { onSuccess: (checked) => toast(checked.dvlaCleared ?? 'Checked with DVLA', checked.dvlaCleared ? 'info' : 'success'), onError: toastError });

  return (
    <section className="veh-section" aria-label="Key dates">
      <SectionTitle
        action={
          <PlusButton feature="vehicles.manage" size="sm" icon={<Plus size={16} />} onClick={() => setTarget({ kind: null })}>
            Add a date
          </PlusButton>
        }
      >
        Key dates
      </SectionTitle>

      {v.keyDates.length === 0 ? (
        <p className="veh-quiet">Nothing yet.</p>
      ) : (
        <Card padded={false}>
          <ul className="veh-rows">
            {v.keyDates.map((d) => {
              const info = kindInfo(d.kind);
              const sub = [d.provider, d.cost !== null ? `${money(d.cost)}${d.costPeriod === 'month' ? ' a month' : ''}` : '', d.milesLeft !== null ? (d.milesLeft > 0 ? `about ${num(d.milesLeft)} miles to go` : 'mileage reached') : '']
                .filter(Boolean)
                .join(' · ');
              return (
                <li key={d.id} className="veh-row veh-row--date">
                  <button type="button" className="veh-row__main" onClick={() => setTarget({ date: d })}>
                    <span className="veh-row__icon" aria-hidden>
                      {info.emoji}
                    </span>
                    <span className="veh-row__text">
                      <strong>{d.title}</strong>
                      <span>{whenLine(d)}</span>
                      {sub && <span>{sub}</span>}
                      {(d.kind === 'mot' || d.kind === 'tax') && d.dueDate && (
                        <span>
                          <Basis>{SOURCE_LABEL[d.source]}</Basis>
                        </span>
                      )}
                    </span>
                    <DuePill date={d} />
                  </button>
                  {info.doneLabel && (d.status === 'overdue' || d.status === 'due-soon') && (
                    // Marked once, on “Add a date” in the heading: a mark in here would squeeze the date beside it.
                    <Button size="sm" icon={<Check size={16} />} disabled={locked} onClick={() => setDoing(d)}>
                      {info.doneLabel}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      {starters.length > 0 && (
        <div className="veh-chips">
          {starters.map((k) => (
            <button key={k.kind} type="button" className="h-chip h-chip--clickable" disabled={locked} onClick={() => setTarget({ kind: k.kind })}>
              <Plus size={14} aria-hidden /> {k.label}
            </button>
          ))}
        </div>
      )}

      <MotRule v={v} />

      {(v.dvla || (dvlaReady && v.registration)) && (
        <div className="veh-dvlaline">
          <p>
            {v.dvla ? (
              <>
                <strong>DVLA says:</strong> {v.dvla.taxStatus ?? 'tax not known'}
                {v.dvla.taxDueDate ? ` until ${dateLabel(v.dvla.taxDueDate)}` : ''} · MOT {v.dvla.motStatus?.toLowerCase() ?? 'not known'}
                {v.dvla.motExpiryDate ? ` until ${dateLabel(v.dvla.motExpiryDate)}` : ''}
                <span className="muted"> · last checked {ago(check$.lastSuccessAt ?? v.dvla.checkedAt)}</span>
                {check$.stale && !check$.problem && <span className="muted"> · this may be out of date</span>}
              </>
            ) : (
              'Not checked with DVLA yet.'
            )}
            {check$.problem && (
              <span className="veh-dvlaline__problem">
                {' '}
                The last check {check$.lastFailureAt ? ago(check$.lastFailureAt) : ''} did not work: {check$.problem}
                {v.dvla ? ' Showing the last result.' : ''}
              </span>
            )}
            {waitUntil && (
              <span className="muted"> · can check again from {new Date(waitUntil).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' })} (or ask an admin)</span>
            )}
          </p>
          {dvlaReady && v.registration && (
            <Button size="sm" variant="ghost" icon={<RefreshCw size={16} />} loading={refresh.isPending} onClick={check} disabled={Boolean(waitUntil)}>
              Check now
            </Button>
          )}
        </div>
      )}

      <KeyDateEditor v={v} target={target} onClose={() => setTarget(null)} />
      <DoneSheet v={v} date={doing} onClose={() => setDoing(null)} />
    </section>
  );
}
