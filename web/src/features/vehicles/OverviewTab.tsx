import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Archive, ArchiveRestore, Pencil, Plus, Trash2 } from 'lucide-react';
import type { VehicleDetail, VehicleServiceEntry } from '@hearth/shared';
import { AttachmentCount, Attachments } from '../attachments/Attachments';
import { Button, Card, Field, IconButton, Modal, SectionTitle, TextArea, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { calls, useAct, useRemoveVehicle } from './api';
import { BatteryCard } from './BatteryCard';
import { isDate, longDate, money, num, parseNum, str, todayIso } from './format';
import { KeyDates } from './KeyDates';
import { NumField } from './parts';

type ServiceTarget = { entry?: VehicleServiceEntry };

function ServiceEditor({ v, target, onClose }: { v: VehicleDetail; target: ServiceTarget | null; onClose: () => void }) {
  const add = useAct(calls.addService);
  const update = useAct(calls.updateService);
  const remove = useAct(calls.removeService);
  const entry = target?.entry;
  const [date, setDate] = useState(todayIso());
  const [milesText, setMilesText] = useState('');
  const [garage, setGarage] = useState('');
  const [work, setWork] = useState('');
  const [cost, setCost] = useState('');
  const [showErrors, setShowErrors] = useState(false);

  useEffect(() => {
    if (!target) return;
    setDate(entry?.date ?? todayIso());
    setMilesText(str(entry?.miles));
    setGarage(entry?.garage ?? '');
    setWork(entry?.work ?? '');
    setCost(str(entry?.cost));
    setShowErrors(false);
  }, [target, entry]);

  if (!target) return null;
  const milesN = parseNum(milesText);
  const costN = parseNum(cost);
  const errors = {
    date: !isDate(date) || date > todayIso() ? 'A date up to today' : null,
    miles: Number.isNaN(milesN) || (milesN !== null && (milesN < 0 || !Number.isInteger(milesN))) ? 'Whole miles' : null,
    cost: Number.isNaN(costN) || (costN !== null && costN < 0) ? 'An amount in pounds' : null,
  };
  const err = (key: keyof typeof errors) => (showErrors ? errors[key] : null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (Object.values(errors).some(Boolean)) return;
    const input = { date, miles: milesN, garage, work, cost: costN };
    const done = { onSuccess: () => (toast('Saved', 'success'), onClose()), onError: toastError };
    if (entry) update.mutate({ id: v.id, serviceId: entry.id, patch: input }, done);
    else add.mutate({ id: v.id, input }, done);
  };
  const del = async () => {
    if (!entry) return;
    if (!(await confirmDialog({ title: 'Delete this entry?', body: 'Any invoice attached to it goes too.', confirmLabel: 'Delete', danger: true }))) return;
    remove.mutate({ id: v.id, serviceId: entry.id }, { onSuccess: () => (toast('Deleted'), onClose()), onError: toastError });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={entry ? 'Service history entry' : 'Add to the service history'}
      footer={
        <>
          {entry && (
            <Button variant="ghost" className="veh-danger" onClick={() => void del()}>
              Delete
            </Button>
          )}
          <span className="veh-spacer" />
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="veh-service" loading={add.isPending || update.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="veh-service" className="veh-form" onSubmit={submit} noValidate>
        <div className="veh-form__row">
          <Field label="Date" error={err('date')}>
            <TextInput type="date" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <NumField label="Odometer" value={milesText} onChange={setMilesText} after="miles" decimal={false} error={err('miles')} hint="Optional" />
        </div>
        <div className="veh-form__row">
          <Field label="Garage">
            <TextInput value={garage} onChange={(e) => setGarage(e.target.value)} maxLength={80} />
          </Field>
          <NumField label="Cost" value={cost} onChange={setCost} before="£" error={err('cost')} hint="Optional" />
        </div>
        <Field label="What was done?">
          <TextArea value={work} onChange={(e) => setWork(e.target.value)} maxLength={2000} placeholder="Annual service, two front tyres, brake pads…" />
        </Field>
        {entry ? <Attachments ownerType="vehicles.service" ownerId={entry.id} title="Invoice" labels={['Invoice', 'Receipt', 'MOT certificate']} compact /> : <p className="veh-footnote">Save it first, then open it again to attach the invoice.</p>}
      </form>
    </Modal>
  );
}

function ServiceHistory({ v }: { v: VehicleDetail }) {
  const [target, setTarget] = useState<ServiceTarget | null>(null);
  return (
    <section className="veh-section" aria-label="Service history">
      <SectionTitle
        action={
          <Button size="sm" icon={<Plus size={16} />} onClick={() => setTarget({})}>
            Add
          </Button>
        }
      >
        Service history
      </SectionTitle>
      {v.services.length === 0 ? (
        <p className="veh-quiet">Nothing yet. Services, MOTs, tyres and repairs go here — with the invoice, if you like — so the history is ready when you sell the car.</p>
      ) : (
        <Card padded={false}>
          <ul className="veh-rows">
            {v.services.map((s) => (
              <li key={s.id} className="veh-row">
                <button type="button" className="veh-row__main" onClick={() => setTarget({ entry: s })}>
                  <span className="veh-row__text">
                    <strong>{longDate(s.date)}</strong>
                    <span>{[s.work || 'No details', s.garage].filter(Boolean).join(' · ')}</span>
                    <span>{[s.miles !== null ? `${num(s.miles)} miles` : '', s.cost !== null ? money(s.cost) : ''].filter(Boolean).join(' · ')}</span>
                  </span>
                  <AttachmentCount ownerType="vehicles.service" ownerId={s.id} />
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <ServiceEditor v={v} target={target} onClose={() => setTarget(null)} />
    </section>
  );
}

function Notes({ v }: { v: VehicleDetail }) {
  const save = useAct(calls.update);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(v.notes);
  useEffect(() => setText(v.notes), [v.notes, editing]);
  if (!v.notes && !editing) return null;
  return (
    <section className="veh-section" aria-label="Notes">
      <SectionTitle
        action={
          !editing && (
            <IconButton label="Edit notes" onClick={() => setEditing(true)}>
              <Pencil size={16} />
            </IconButton>
          )
        }
      >
        Notes
      </SectionTitle>
      {editing ? (
        <div className="veh-form">
          <TextArea value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} />
          <div className="veh-row-actions">
            <Button variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={save.isPending} onClick={() => save.mutate({ id: v.id, patch: { notes: text } }, { onSuccess: () => setEditing(false), onError: toastError })}>
              Save
            </Button>
          </div>
        </div>
      ) : (
        <p className="veh-notes">{v.notes}</p>
      )}
    </section>
  );
}

export function OverviewTab({ v, goTo }: { v: VehicleDetail; goTo: (tab: 'charging' | 'mileage' | 'finance' | 'next') => void }) {
  const navigate = useNavigate();
  const update = useAct(calls.update);
  const remove = useRemoveVehicle({ onSuccess: () => toast('Deleted'), onError: toastError });

  const setArchived = (archived: boolean) =>
    update.mutate({ id: v.id, patch: { archived } }, { onSuccess: () => toast(archived ? 'Moved to cars you no longer have — no more reminders' : 'Back with your current cars', 'success'), onError: toastError });

  const del = async () => {
    const ok = await confirmDialog({
      title: `Delete ${v.nickname}?`,
      body: 'Its dates, service history, mileage, finance details and files all go for good. If you have sold it and just want it out of the way, choose “We no longer have it” instead.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    navigate('/vehicles', { replace: true });
    remove.mutate(v.id);
  };

  return (
    <div className="veh-grid">
      <div className="veh-col">
        <BatteryCard v={v} onOpenCharging={() => goTo('charging')} />
        <KeyDates v={v} />
        <ServiceHistory v={v} />
      </div>
      <div className="veh-col">
        <Card>
          <Attachments
            ownerType="vehicles.vehicle"
            ownerId={v.id}
            title="Documents"
            labels={['V5C log book', 'Insurance certificate', 'Finance agreement', 'MOT certificate', 'Warranty']}
            emptyHint="Keep the V5C, insurance certificate and finance agreement here so they are to hand when you need them."
          />
        </Card>
        <Notes v={v} />
        <div className="veh-dangerzone">
          {v.archived ? (
            <Button icon={<ArchiveRestore size={18} />} onClick={() => setArchived(false)}>
              We still have it
            </Button>
          ) : (
            <Button icon={<Archive size={18} />} onClick={() => setArchived(true)}>
              We no longer have it
            </Button>
          )}
          <Button variant="ghost" icon={<Trash2 size={18} />} className="veh-danger" onClick={() => void del()}>
            Delete
          </Button>
        </div>
      </div>
    </div>
  );
}
