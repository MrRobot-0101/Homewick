import { useMemo, useState, type CSSProperties, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Trash2 } from 'lucide-react';
import type { Bin, BinInput } from '@hearth/shared';
import { api } from '../../../lib/api';
import { Button, ColorPicker, EmojiPicker, Field, Modal, Switch, TextArea, TextInput, toast, toastError } from '../../../ui';
import { BIN_COLORS, BIN_ICONS, BIN_PRESETS, INTERVALS, WEEKDAYS, buildRrule, describeSchedule, describeSimple, nextWeekdayOnOrAfter, parseSimple, scheduledDates, weekdayOf, type BinPreset, type WeekInterval, type WeekdayCode } from './binSchedule';
import { BinSwatch, Callout, ChoiceGroup, Group } from './parts';
import { fmtDay, fmtLongDay, isIsoDate, todayIso } from './util';

const withCurrent = (options: string[], current: string): string[] => (options.some((o) => o.toLowerCase() === current.toLowerCase()) ? options : [current, ...options]);

/** Add or edit a bin: name, lid colour, and a plain-words schedule builder that produces the RRULE. */
export function BinModal({ bin, councilName, onClose, onDelete }: { bin: Bin | null; councilName?: string | null; onClose: () => void; onDelete: (bin: Bin) => void }) {
  const qc = useQueryClient();
  const today = useMemo(todayIso, []);

  const initialSimple = useMemo(() => (bin ? parseSimple(bin.rrule, bin.startDate) : null), [bin]);
  /** The next collection of the saved schedule: what the date field shows when editing. */
  const initialNext = useMemo(() => (bin ? (scheduledDates(bin, today, 1)[0] ?? bin.startDate) : ''), [bin, today]);

  const [name, setName] = useState(bin?.name ?? '');
  const [color, setColor] = useState(bin?.color ?? BIN_PRESETS[0].color);
  const [icon, setIcon] = useState(bin?.icon ?? BIN_PRESETS[0].icon);
  const [notes, setNotes] = useState(bin?.notes ?? '');
  const [active, setActive] = useState(bin?.active ?? true);
  /** A bin whose dates come from the council (or were kept from it) does not need a repeat of its own. */
  const repeatOptional = Boolean(bin && (bin.fromCouncil || bin.rrule === ''));
  const [useRepeat, setUseRepeat] = useState(!repeatOptional || bin?.rrule !== '');
  /** True while an existing rule the builder can't express is being kept as it is. */
  const [custom, setCustom] = useState(Boolean(bin && bin.rrule !== '' && !initialSimple));
  const [interval, setEvery] = useState<WeekInterval>(initialSimple?.interval ?? 1);
  const [weekday, setWeekday] = useState<WeekdayCode | null>(initialSimple?.weekday ?? null);
  const [nextDate, setNextDate] = useState(initialSimple ? initialNext : '');
  const [showErrors, setShowErrors] = useState(false);

  const applyPreset = (p: BinPreset) => {
    setName(p.name);
    setColor(p.color);
    setIcon(p.icon);
  };

  const pickWeekday = (code: WeekdayCode) => {
    setWeekday(code);
    // Keep the date in step with the day: jump to the next such day unless the date already is one.
    if (!isIsoDate(nextDate) || weekdayOf(nextDate) !== code) setNextDate(nextWeekdayOnOrAfter(today, code));
  };

  const pickDate = (value: string) => {
    setNextDate(value);
    if (isIsoDate(value)) setWeekday(weekdayOf(value));
  };

  const scheduleChanged = useRepeat && !custom && (!bin || !initialSimple || interval !== initialSimple.interval || weekday !== initialSimple.weekday || nextDate !== initialNext);
  /** The repeat was switched off for a bin that had one. */
  const repeatRemoved = !useRepeat && Boolean(bin && bin.rrule !== '');

  const nameError = !name.trim() ? 'Give the bin a name' : null;
  const weekdayError = useRepeat && !custom && !weekday ? 'Choose the day it is collected' : null;
  const dateError = !useRepeat || custom || !weekday ? null : !isIsoDate(nextDate) ? 'Choose the date of the next collection' : scheduleChanged && nextDate < today ? 'Choose today or a later date' : null;

  const preview = useMemo(() => {
    if (!useRepeat || custom || !weekday || !isIsoDate(nextDate)) return null;
    const rrule = buildRrule({ interval, weekday });
    const [, second, third] = scheduledDates({ rrule, startDate: nextDate }, nextDate, 3);
    return { words: describeSimple({ interval, weekday }), after: [second, third].filter(Boolean) as string[] };
  }, [useRepeat, custom, interval, weekday, nextDate]);

  const save = useMutation({
    mutationFn: (input: Partial<BinInput>) => (bin ? api.patch<Bin>(`/api/bins/${bin.id}`, input) : api.post<Bin>('/api/bins', input)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['bins'] });
      toast(bin ? 'Bin updated' : `${name.trim()} added`, 'success');
      onClose();
    },
    onError: toastError,
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (nameError || weekdayError || dateError) {
      setShowErrors(true);
      return;
    }
    const input: Partial<BinInput> = { name: name.trim(), color, icon, notes: notes.trim(), active };
    if (scheduleChanged && weekday) {
      input.rrule = buildRrule({ interval, weekday });
      input.startDate = nextDate;
    } else if (repeatRemoved) {
      input.rrule = '';
    }
    save.mutate(input);
  };

  const formId = 'hs-bin-form';
  return (
    <Modal
      open
      onClose={onClose}
      title={bin ? 'Edit bin' : 'Add a bin'}
      footer={
        <>
          {bin && (
            <Button variant="ghost" className="hs-footer-start hs-danger-text" icon={<Trash2 size={18} />} onClick={() => onDelete(bin)}>
              Delete
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form={formId} loading={save.isPending}>
            {bin ? 'Save' : 'Add bin'}
          </Button>
        </>
      }
    >
      <form id={formId} className="hs-form" onSubmit={submit} noValidate>
        {!bin && (
          <Group label="Quick start">
            <div className="hs-presets">
              {BIN_PRESETS.map((p) => (
                <button key={p.name} type="button" className={clsx('hs-preset', name === p.name && 'is-selected')} aria-pressed={name === p.name} style={{ '--bin-color': p.color } as CSSProperties} onClick={() => applyPreset(p)}>
                  <span className="hs-preset__lid" aria-hidden="true" />
                  <span aria-hidden="true">{p.icon}</span>
                  {p.name}
                </button>
              ))}
            </div>
          </Group>
        )}

        <div className="hs-namerow">
          <BinSwatch color={color} icon={icon} size={44} />
          <Field label="Name" error={showErrors && nameError}>
            <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Recycling" maxLength={60} />
          </Field>
        </div>

        {bin?.fromCouncil && (
          <Callout tone="info" title={`Dates come from ${councilName ?? 'your council'}`}>
            Homewick fetches this bin’s collection days{bin.datesUntil ? ` — it has them up to ${fmtDay(bin.datesUntil)}` : ''}. You don’t need to set a schedule. A repeat is only a back-up, used if the council’s dates ever run out.
          </Callout>
        )}
        {bin && !bin.fromCouncil && bin.rrule === '' && (
          <Callout tone="warning" title="This bin has no repeat">
            {bin.datesUntil ? `Its dates came from the council and stop after ${fmtDay(bin.datesUntil)}.` : 'It has no collection dates left.'} Switch on a repeat to keep it going.
          </Callout>
        )}
        {repeatOptional && <Switch checked={useRepeat} onChange={setUseRepeat} label={bin?.fromCouncil ? 'Back-up repeat' : 'Repeat'} description={bin?.fromCouncil ? 'Carry on with a regular pattern if the council’s dates run out. Those dates are marked as estimated.' : 'Collect on a regular pattern once the known dates run out.'} />}

        {!useRepeat ? null : custom && bin ? (
          <Callout
            tone="info"
            title="Custom schedule"
            action={
              <Button
                onClick={() => {
                  setCustom(false);
                  setWeekday(null);
                  setNextDate('');
                }}
              >
                Change
              </Button>
            }
          >
            {describeSchedule(bin)}. Keep it as it is, or change it to a simple weekly pattern.
          </Callout>
        ) : (
          <fieldset className="hs-schedule">
            <legend>{bin?.fromCouncil ? 'If the council’s dates run out' : 'When is it collected?'}</legend>
            <Group label="How often">
              <ChoiceGroup<WeekInterval> label="How often" columns={2} value={interval} onChange={setEvery} options={INTERVALS} />
            </Group>
            <Group label="On which day" error={showErrors && weekdayError}>
              <ChoiceGroup<WeekdayCode> label="Collection day" columns={7} value={weekday} onChange={pickWeekday} options={WEEKDAYS.map((w) => ({ value: w.code, label: w.short, title: w.label }))} />
            </Group>
            <Field label="Next collection is on" error={showErrors && dateError} hint={interval > 1 ? `Pick the ${weekday ? WEEKDAYS.find((w) => w.code === weekday)?.label : 'day'} this bin next goes out — that keeps the every-${interval}-weeks pattern in step.` : undefined}>
              <TextInput type="date" value={nextDate} min={today} onChange={(e) => pickDate(e.target.value)} />
            </Field>
            {preview && (
              <p className="hs-schedule__preview" aria-live="polite">
                <strong>{preview.words}</strong>, starting {fmtLongDay(nextDate)}
                {preview.after.length > 0 && <> — then {preview.after.map(fmtDay).join(' and ')}</>}.
              </p>
            )}
          </fieldset>
        )}

        <Group label="Lid colour">
          <ColorPicker value={color} onChange={setColor} colors={withCurrent(BIN_COLORS, color)} />
        </Group>
        <Group label="Icon">
          <EmojiPicker value={icon} onChange={setIcon} options={withCurrent(BIN_ICONS, icon)} />
        </Group>
        <Field label="Notes" hint="What goes in and what doesn't — handy when someone else puts the bins out">
          <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Lid closed, no glass" maxLength={300} rows={2} />
        </Field>
        <Switch checked={active} onChange={setActive} label="Collections are running" description="Switch off to pause this bin and its reminders, for example garden waste over winter." />
      </form>
    </Modal>
  );
}
