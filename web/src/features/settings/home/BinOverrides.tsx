import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CalendarClock, Undo2 } from 'lucide-react';
import type { Bin, BinCollection, BinOverride, Holiday, ID, IsoDate } from '@hearth/shared';
import { api } from '../../../lib/api';
import { Button, Field, IconButton, Modal, SegmentedControl, Select, TextInput, toast, toastError } from '../../../ui';
import { collectionDates } from './binSchedule';
import { OVERRIDES_KEY } from './data';
import { BinSwatch, Callout, Panel } from './parts';
import { addDaysIso, fmtDay, fmtLongDay, isIsoDate, todayIso } from './util';

const listNames = (names: string[]): string => (names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** Heads-up about bank holidays in the coming weeks, noting any collection that lands on one. */
export function BankHolidayNotice({ holidays, upcoming, canEdit }: { holidays: Holiday[]; upcoming: BinCollection[]; canEdit: boolean }) {
  if (!holidays.length) return null;
  const byDate = new Map(upcoming.map((c) => [c.date, c]));
  return (
    <Callout tone="info" icon={<CalendarClock size={18} />} title={holidays.length === 1 ? 'A bank holiday is coming up' : 'Bank holidays are coming up'}>
      <ul className="hs-holidaynotes">
        {holidays.map((h) => {
          const clash = byDate.get(h.date);
          return (
            <li key={`${h.date}-${h.name}`}>
              <strong>{h.name}</strong>, {fmtDay(h.date)}
              {clash && !clash.moved && clash.bins.length > 0 && <> — {listNames(clash.bins.map((b) => b.name))} would normally go out that day</>}
            </li>
          );
        })}
      </ul>
      Councils often move collections around bank holidays.{canEdit ? ' Record any changes here.' : ''}
    </Callout>
  );
}

/** The list of one-off changes, each removable to put the collection back on its usual day. */
export function OverrideList({ overrides, bins, holidays, canEdit }: { overrides: BinOverride[]; bins: Bin[]; holidays: Holiday[]; canEdit: boolean }) {
  const qc = useQueryClient();
  const binMap = useMemo(() => new Map(bins.map((b) => [b.id, b])), [bins]);
  const holidayNames = useMemo(() => new Map(holidays.map((h) => [h.date, h.name])), [holidays]);

  const remove = useMutation({
    mutationFn: (id: ID) => api.delete(`/api/bins/overrides/${id}`),
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: OVERRIDES_KEY });
      const previous = qc.getQueryData<BinOverride[]>(OVERRIDES_KEY);
      qc.setQueryData<BinOverride[]>(OVERRIDES_KEY, (old) => old?.filter((o) => o.id !== id));
      return { previous };
    },
    onError: (err, _id, ctx) => {
      if (ctx?.previous) qc.setQueryData(OVERRIDES_KEY, ctx.previous);
      toastError(err);
    },
    onSuccess: () => toast('Back to the usual day', 'success'),
    onSettled: () => qc.invalidateQueries({ queryKey: ['bins'] }),
  });

  if (!overrides.length) return null;
  return (
    <Panel flush>
      <ul className="hs-rows">
        {overrides.map((o) => {
          const bin = binMap.get(o.binId);
          if (!bin) return null;
          const holiday = holidayNames.get(o.originalDate);
          return (
            <li key={o.id} className="hs-row">
              <BinSwatch color={bin.color} icon={bin.icon} size={40} />
              <div className="hs-row__main">
                <div className="hs-row__title">
                  <span className="hs-row__name">{bin.name}</span>
                  {holiday && <span className="hs-badge">{holiday}</span>}
                </div>
                <div className="hs-change">
                  <span className="hs-change__from">{fmtDay(o.originalDate)}</span>
                  <ArrowRight size={15} aria-hidden="true" />
                  {o.newDate ? <span className="hs-change__to">{fmtDay(o.newDate)}</span> : <span className="hs-change__to hs-change__to--none">Not collected</span>}
                  <span className="sr-only">{o.newDate ? `moved from ${fmtLongDay(o.originalDate)} to ${fmtLongDay(o.newDate)}` : `${fmtLongDay(o.originalDate)} is cancelled`}</span>
                </div>
              </div>
              {canEdit && (
                <div className="hs-row__actions">
                  <IconButton label={`Put ${bin.name} on ${fmtDay(o.originalDate)} back to normal`} onClick={() => remove.mutate(o.id)}>
                    <Undo2 size={18} />
                  </IconButton>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

type Mode = 'moved' | 'cancelled';

/** Record that one collection is on a different day, or isn't happening. */
export function OverrideModal({ bins, overrides, holidays, onClose }: { bins: Bin[]; overrides: BinOverride[]; holidays: Holiday[]; onClose: () => void }) {
  const qc = useQueryClient();
  const today = useMemo(todayIso, []);
  const activeBins = useMemo(() => bins.filter((b) => b.active), [bins]);
  const holidayNames = useMemo(() => new Map(holidays.map((h) => [h.date, h.name])), [holidays]);

  // "All bins that day" covers a whole bank-holiday week in one go instead of one form per bin.
  const ALL = '*';
  const [binId, setBinId] = useState<ID>(activeBins.length > 1 ? ALL : (activeBins[0]?.id ?? ''));
  const all = binId === ALL;
  const bin = all ? activeBins[0] : activeBins.find((b) => b.id === binId);
  const chosen = useMemo(() => (all ? activeBins : bin ? [bin] : []), [all, activeBins, bin]);

  /** Each chosen bin's usual dates that have no change recorded yet: bin id → dates. */
  const open = useMemo(() => {
    const out = new Map<ID, Set<IsoDate>>();
    for (const b of chosen) {
      const taken = new Set(overrides.filter((o) => o.binId === b.id).map((o) => o.originalDate));
      out.set(b.id, new Set(collectionDates(b, today, 12).filter((d) => !taken.has(d))));
    }
    return out;
  }, [chosen, overrides, today]);
  const dates = useMemo<IsoDate[]>(() => [...new Set([...open.values()].flatMap((s) => [...s]))].sort().slice(0, 8), [open]);
  /** The bins out on the chosen day. */
  const binsThatDay = (date: IsoDate) => chosen.filter((b) => open.get(b.id)?.has(date));

  const [originalDate, setOriginalDate] = useState<IsoDate>('');
  const [mode, setMode] = useState<Mode>('moved');
  const [newDate, setNewDate] = useState('');
  const [touchedNew, setTouchedNew] = useState(false);
  const [showErrors, setShowErrors] = useState(false);

  // Default to the collection that lands on a bank holiday if there is one, else the next one.
  useEffect(() => {
    if (dates.includes(originalDate)) return;
    setOriginalDate(dates.find((d) => holidayNames.has(d)) ?? dates[0] ?? '');
  }, [dates, originalDate, holidayNames]);

  // Suggest the day after until the person picks their own date.
  useEffect(() => {
    if (!touchedNew && originalDate) setNewDate(addDaysIso(originalDate, 1));
  }, [originalDate, touchedNew]);

  const dateError = !originalDate ? 'Choose which collection is changing' : null;
  const newDateError = mode !== 'moved' ? null : !isIsoDate(newDate) ? 'Choose the new collection day' : newDate === originalDate ? "That's the usual day — pick a different one" : newDate < today ? 'Choose today or a later date' : null;

  const save = useMutation({
    mutationFn: async (body: { binIds: ID[]; originalDate: IsoDate; newDate: IsoDate | null }) => {
      for (const id of body.binIds) await api.post<BinOverride>('/api/bins/overrides', { binId: id, originalDate: body.originalDate, newDate: body.newDate });
    },
    onSuccess: (_d, body) => {
      const names = listNames(activeBins.filter((b) => body.binIds.includes(b.id)).map((b) => b.name)) || 'Collection';
      toast(body.newDate ? `${names} moved to ${fmtDay(body.newDate)}` : `${names} on ${fmtDay(body.originalDate)} cancelled`, 'success');
      onClose();
    },
    onError: toastError,
    onSettled: () => qc.invalidateQueries({ queryKey: ['bins'] }),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const binIds = binsThatDay(originalDate).map((b) => b.id);
    if (!binIds.length || dateError || newDateError) {
      setShowErrors(true);
      return;
    }
    save.mutate({ binIds, originalDate, newDate: mode === 'moved' ? newDate : null });
  };

  const formId = 'hs-override-form';
  return (
    <Modal
      open
      onClose={onClose}
      title="Change a collection"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form={formId} loading={save.isPending} disabled={!bin || !dates.length}>
            Save change
          </Button>
        </>
      }
    >
      <form id={formId} className="hs-form" onSubmit={submit} noValidate>
        <p className="muted">For a one-off change, like a bank holiday week. The usual schedule carries on afterwards.</p>
        <Field label="Which bin?">
          <Select value={binId} onChange={(e) => setBinId(e.target.value)}>
            {activeBins.length > 1 && <option value={ALL}>All bins out that day</option>}
            {activeBins.map((b) => (
              <option key={b.id} value={b.id}>
                {b.icon} {b.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Which collection?"
          error={showErrors && dateError}
          hint={!dates.length ? 'Every coming collection already has a change recorded.' : all && originalDate ? `Changes ${listNames(binsThatDay(originalDate).map((b) => b.name))}.` : undefined}
        >
          <Select value={originalDate} onChange={(e) => setOriginalDate(e.target.value)} disabled={!dates.length}>
            {dates.map((d) => (
              <option key={d} value={d}>
                {fmtLongDay(d)}
                {all ? ` — ${listNames(binsThatDay(d).map((b) => b.name))}` : ''}
                {holidayNames.has(d) ? ` — ${holidayNames.get(d)}` : ''}
              </option>
            ))}
          </Select>
        </Field>
        <div className="hs-group">
          <span className="hs-group__label">What's happening instead?</span>
          <SegmentedControl<Mode>
            value={mode}
            onChange={setMode}
            options={[
              { value: 'moved', label: 'Moved to another day' },
              { value: 'cancelled', label: 'Not collected' },
            ]}
          />
        </div>
        {mode === 'moved' ? (
          <Field label="New collection day" error={showErrors && newDateError} hint={isIsoDate(newDate) ? fmtLongDay(newDate) : undefined}>
            <TextInput
              type="date"
              value={newDate}
              min={today}
              onChange={(e) => {
                setTouchedNew(true);
                setNewDate(e.target.value);
              }}
            />
          </Field>
        ) : (
          <p className="muted">Homewick will skip this collection: no reminder goes out and it drops off the list of upcoming bin days.</p>
        )}
      </form>
    </Modal>
  );
}
