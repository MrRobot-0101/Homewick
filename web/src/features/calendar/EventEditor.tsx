import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import clsx from 'clsx';
import { format } from 'date-fns';
import { MapPin, Repeat, Sparkles } from 'lucide-react';
import type { EventPlace, ID } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { useCategories, useMembers, useSettings } from '../../lib/hooks';
import { Button, Field, MemberPicker, Modal, Select, Switch, TextArea, TextInput } from '../../ui';
import type { Scope } from './data';
import { atTime, isDayString, isTimeString, parseDay, type TimeFormatter, type WeekStart } from './dates';
import { CostSplitEditor } from '../costs/CostSplitEditor';
import { guestRef, memberRef, type CostDraft, type PersonRef } from '../costs/costModel';
import { GuestPicker } from '../guests/GuestPicker';
import { useGuestMap } from '../guests/data';
import { locationFor } from '../places/links';
import { PlaceCard } from '../places/PlaceCard';
import { PlacePicker } from '../places/PlacePicker';
import { reminderChoices, reminderLabel, validateDraft, withAllDay, withQuickAdd, withStart, withZoneChange, type Draft, type DraftErrors } from './editorModel';
import { homeNow, homeToDevice } from './homeTime';
import { useModalFocus } from './hooks';
import { parseQuickAdd, QUICK_ADD_MAX, type QuickAddResult, type QuickUnrecognised } from './quickAdd';
import { FIX_LABELS, readQuickAdd } from './quickAddSummary';
import { buildRRule, describeRRule, rruleWeekday, WEEKDAY_NAMES, WEEKDAY_SHORT, type RepeatEnds, type RepeatFreq, type RepeatState } from './recurrence';

interface EventEditorProps {
  open: boolean;
  mode: 'new' | 'edit';
  /** Which part of a repeating series is being edited (ignored for one-off events). */
  scope: Scope;
  /** True when the event being edited belongs to a repeating series. */
  recurring: boolean;
  initial: Draft;
  weekStartsOn: WeekStart;
  fmt: TimeFormatter;
  onClose: () => void;
  onSubmit: (draft: Draft) => void;
}

/** The typed line with the phrases that were not understood picked out. */
function markPhrases(text: string, phrases: string[]): ReactNode {
  const lower = text.toLowerCase();
  const spans = phrases
    .map((p) => ({ at: lower.indexOf(p.toLowerCase()), len: p.length }))
    .filter((s) => s.at >= 0)
    .sort((a, b) => a.at - b.at);
  const out: ReactNode[] = [];
  let pos = 0;
  for (const s of spans) {
    if (s.at < pos) continue;
    out.push(text.slice(pos, s.at), <mark key={s.at}>{text.slice(s.at, s.at + s.len)}</mark>);
    pos = s.at + s.len;
  }
  out.push(text.slice(pos));
  return out;
}

/** A labelled group of controls (chips, pickers) — like Field, but without wrapping several buttons in one <label>. */
function Group({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <div className="h-field" role="group" aria-labelledby={id}>
      <span className="h-field__label" id={id}>
        {label}
      </span>
      {children}
      {error ? (
        <span className="h-field__error" role="alert">
          {error}
        </span>
      ) : hint ? (
        <span className="h-field__hint">{hint}</span>
      ) : null}
    </div>
  );
}

const REPEAT_OPTIONS: { value: RepeatFreq; label: string }[] = [
  { value: 'none', label: 'Does not repeat' },
  { value: 'daily', label: 'Every day' },
  { value: 'weekdays', label: 'Every weekday (Mon–Fri)' },
  { value: 'weekly', label: 'Every week' },
  { value: 'fortnightly', label: 'Every 2 weeks' },
  { value: 'monthly', label: 'Every month' },
  { value: 'yearly', label: 'Every year' },
];

export function EventEditor({ open, mode, scope, recurring, initial, weekStartsOn, fmt, onClose, onSubmit }: EventEditorProps) {
  useModalFocus(open);
  const formId = useId();
  const categories = useCategories();
  const members = useMembers();
  const guestMap = useGuestMap();
  const { isAdult, me } = useAuth();
  const zone = useSettings()?.timezone || undefined;
  const [findingPlace, setFindingPlace] = useState(false);
  const [draft, setDraft] = useState<Draft>(initial);
  const [quick, setQuick] = useState('');
  /** What the quick add line was understood as when it was last put into the form. */
  const [quickParsed, setQuickParsed] = useState<QuickAddResult | null>(null);
  /** The time zone at home when the line was last put into the form. */
  const quickZone = useRef(zone);
  const [submitted, setSubmitted] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const readingRef = useRef<HTMLDivElement>(null);
  // Errors appear once Save has been tried, then update as the form is corrected.
  const errors: DraftErrors = useMemo(() => (submitted ? validateDraft(draft) : {}), [submitted, draft]);

  // A fresh form every time the sheet opens.
  useEffect(() => {
    if (!open) return;
    setDraft(initial);
    setQuick('');
    setQuickParsed(null);
    setSubmitted(false);
    setFindingPlace(false);
    // The Modal focuses itself when it opens; move on to the title once it has.
    const id = window.setTimeout(() => formRef.current?.querySelector<HTMLElement>('[data-field="title"]')?.focus(), 60);
    return () => window.clearTimeout(id);
  }, [open, initial]);

  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const update = (fn: (d: Draft) => Draft) => setDraft(fn);
  const setRepeat = (patch: Partial<RepeatState>) => update((d) => ({ ...d, repeat: { ...d.repeat, ...patch } }));

  const singleOccurrence = mode === 'edit' && recurring && scope === 'one';
  const weekdayOrder = useMemo(() => (weekStartsOn === 0 ? [6, 0, 1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5, 6]), [weekStartsOn]);
  const repeating = draft.repeat.freq !== 'none';
  const weekly = draft.repeat.freq === 'weekly' || draft.repeat.freq === 'fortnightly';
  const startValid = isDayString(draft.startDate) && (draft.allDay || isTimeString(draft.startTime));
  const summary = repeating && startValid ? describeRRule(buildRRule(draft.repeat, draft.startDate), draft.allDay ? parseDay(draft.startDate) : atTime(draft.startDate, draft.startTime)) : '';

  const quickPeople = useMemo(() => members.map((m) => ({ id: m.id, name: m.name, child: m.role === 'child' })), [members]);
  // Worked out here on the device, against the clock at home. Nothing is sent, and nothing is saved until "Add event".
  const parseLine = (text: string) => (text.trim() ? parseQuickAdd(text, homeNow(Date.now(), zone), weekStartsOn, { people: quickPeople, me: me?.id }) : null);
  const applyLine = (text: string) => {
    const next = parseLine(text);
    const before = quickZone.current;
    quickZone.current = zone;
    const inZone = (z: string | undefined) => (wall: Parameters<typeof homeToDevice>[0]) => homeToDevice(wall, z);
    // A change that means nothing new leaves the form, and anything corrected in it by hand, alone.
    if (JSON.stringify(next) === JSON.stringify(quickParsed)) {
      // The same words are another time on this device when the zone at home is another one.
      if (next && before !== zone) update((d) => withZoneChange(d, next, initial, inZone(before), inZone(zone)));
      return;
    }
    update((d) => withQuickAdd(d, next ?? parseQuickAdd(''), initial, { previous: quickParsed, toDevice: inZone(zone) }));
    setQuickParsed(next);
  };
  const onQuick = (text: string) => {
    setQuick(text);
    applyLine(text);
  };
  // On a slow connection the family's names, or the time at home, can arrive after the line was typed: read it again.
  useEffect(() => {
    if (quick.trim()) applyLine(quick);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quickPeople, zone]);
  const reading = quickParsed ? readQuickAdd(quickParsed, draft, fmt, { people: quickPeople, zone, settled: /\S\s+\S/.test(quick) }) : null;
  const showReading = reading !== null && (reading.rows.length > 0 || reading.problems.length > 0 || reading.notes.length > 0);
  const focusField = (selector: string) => window.setTimeout(() => formRef.current?.querySelector<HTMLElement>(selector)?.focus(), 30);
  // Enter shows what was understood instead of saving it: the line has to be checked first.
  const reviewQuick = () => (showReading ? readingRef.current?.focus() : focusField('[data-field="title"]'));
  // Open the field a problem is about, so the next step is obvious: the end date, or the notes with the phrase added.
  const fixProblem = (item: QuickUnrecognised) => {
    if (item.field === 'end') {
      if (draft.repeat.freq !== 'none' && draft.repeat.ends !== 'until') changeEnds('until');
      focusField(draft.repeat.freq !== 'none' ? '[data-field="until"]' : '[data-field="repeat"]');
    } else if (item.field === 'notes') {
      update((d) => (d.description.includes(item.text) ? d : { ...d, description: d.description ? `${d.description}\n${item.text}` : item.text }));
      focusField('[data-field="notes"]');
    } else if (item.field === 'time') {
      if (draft.allDay) update((d) => withAllDay(d, false, new Date()));
      focusField(item.reason === 'duration' ? '[data-field="end-time"]' : '[data-field="start-time"]');
    } else {
      focusField({ repeat: '[data-field="repeat"]', start: '[data-field="start"]', 'last-day': '[data-field="end"]', people: '[data-field="people"] button' }[item.field]);
    }
  };
  // A new event that has already happened is almost always a slip ("Saturday" typed on Saturday evening).
  const inPast = mode === 'new' && startValid && (draft.allDay ? draft.startDate < format(new Date(), 'yyyy-MM-dd') : atTime(draft.startDate, draft.startTime).getTime() < Date.now() - 60_000);

  const changeFreq = (freq: RepeatFreq) => {
    update((d) => {
      const r: RepeatState = { ...d.repeat, freq };
      if ((freq === 'weekly' || freq === 'fortnightly') && !r.weekdays.length && isDayString(d.startDate)) r.weekdays = [rruleWeekday(parseDay(d.startDate))];
      return { ...d, repeat: r };
    });
  };
  const toggleWeekday = (n: number) => {
    update((d) => {
      const has = d.repeat.weekdays.includes(n);
      if (has && d.repeat.weekdays.length === 1) return d; // always at least one day
      const weekdays = has ? d.repeat.weekdays.filter((x) => x !== n) : [...d.repeat.weekdays, n].sort((a, b) => a - b);
      return { ...d, repeat: { ...d.repeat, weekdays } };
    });
  };
  const changeEnds = (ends: RepeatEnds) => {
    update((d) => {
      const r: RepeatState = { ...d.repeat, ends };
      if (ends === 'until' && !isDayString(r.until) && isDayString(d.startDate)) {
        // A term's worth by default.
        const start = parseDay(d.startDate);
        r.until = format(new Date(start.getFullYear(), start.getMonth() + 3, start.getDate()), 'yyyy-MM-dd');
      }
      if (ends === 'count' && !r.count) r.count = '10';
      return { ...d, repeat: r };
    });
  };
  const toggleReminder = (value: number) => set({ reminders: draft.reminders.includes(value) ? draft.reminders.filter((r) => r !== value) : [...draft.reminders, value] });
  const toggleMembers = (ids: ID[]) => set({ memberIds: ids });
  const setCost = (cost: CostDraft) => set({ cost });
  const choosePlace = (place: EventPlace) => {
    set({ place, location: locationFor(place) });
    setFindingPlace(false);
  };
  // Everyone going gets a share by default: the people picked (or the whole family when none are) plus guests.
  const going: PersonRef[] = useMemo(() => {
    const people = draft.memberIds.length ? members.filter((m) => draft.memberIds.includes(m.id)) : members;
    const guests = draft.guestIds.flatMap((id) => (guestMap.get(id) ? [guestRef(guestMap.get(id)!)] : []));
    return [...people.map(memberRef), ...guests];
  }, [draft.memberIds, draft.guestIds, members, guestMap]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const found = validateDraft(draft);
    setSubmitted(true);
    const firstError = (Object.keys(found) as (keyof DraftErrors)[])[0];
    if (firstError) {
      formRef.current?.querySelector<HTMLElement>(`[data-field="${firstError}"]`)?.focus();
      return;
    }
    onSubmit(draft);
  };

  if (!open) return null;

  const title = mode === 'new' ? 'New event' : singleOccurrence ? 'Edit this event' : recurring && scope === 'following' ? 'Edit this and following' : recurring ? 'Edit all events' : 'Edit event';

  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form={formId}>
            {mode === 'new' ? 'Add event' : 'Save'}
          </Button>
        </>
      }
    >
      <form id={formId} ref={formRef} className="cal-form" onSubmit={submit} noValidate>
        {mode === 'new' && (
          <div className="cal-quick">
            <label className="cal-quick__box">
              <Sparkles size={18} aria-hidden="true" />
              <span className="sr-only">Quick add: type the event in one line</span>
              <input type="text" value={quick} maxLength={QUICK_ADD_MAX} onChange={(e) => onQuick(e.target.value)} onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                e.preventDefault();
                reviewQuick();
              }} placeholder="Quick add — “Dentist Tue 3pm”" autoComplete="off" enterKeyHint="done" />
            </label>
            {reading && showReading && (
              <div className="cal-quick__read" ref={readingRef} tabIndex={-1} role="group" aria-label="What was understood" aria-live="polite">
                {reading.rows.length > 0 && (
                  <dl>
                    {reading.rows.map((row) => (
                      <div key={row.label}>
                        <dt>{row.label}</dt>
                        <dd>{row.value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                {reading.notes.length > 0 && (
                  <ul className="cal-quick__notes">
                    {reading.notes.map((note) => (
                      <li key={note}>{note}</li>
                    ))}
                  </ul>
                )}
                {reading.problems.length > 0 && (
                  <div className="cal-quick__problems" role="alert">
                    <p className="cal-quick__echo">
                      <span className="sr-only">Not understood: </span>
                      {markPhrases(quick, reading.problems.map((p) => p.item.text))}
                    </p>
                    <ul>
                      {reading.problems.map(({ item, message }) => (
                        <li key={item.text}>
                          <span>
                            <strong>“{item.text}”</strong> was not understood. {message}
                          </span>
                          <Button variant="ghost" type="button" onClick={() => fixProblem(item)}>
                            {FIX_LABELS[item.field]}
                          </Button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
            {inPast && <p className="cal-quick__hint cal-quick__hint--warn">This is in the past.</p>}
          </div>
        )}

        <Field label="Title" error={errors.title}>
          <TextInput data-field="title" value={draft.title} onChange={(e) => set({ title: e.target.value })} placeholder="What's happening?" maxLength={200} autoComplete="off" aria-invalid={Boolean(errors.title)} />
        </Field>

        <Switch checked={draft.allDay} onChange={(v) => update((d) => withAllDay(d, v, new Date()))} label="All day" />

        <div className={clsx('cal-form__when', draft.allDay && 'is-allday')}>
          <Group label="Starts" error={errors.start}>
            <div className={clsx('cal-form__datetime', draft.allDay && 'is-allday')}>
              <TextInput type="date" data-field="start" aria-label="Start date" value={draft.startDate} onChange={(e) => update((d) => withStart(d, e.target.value, d.startTime))} required />
              {!draft.allDay && <TextInput type="time" data-field="start-time" aria-label="Start time" value={draft.startTime} onChange={(e) => update((d) => withStart(d, d.startDate, e.target.value))} required />}
            </div>
          </Group>
          <Group label="Ends" error={errors.end}>
            <div className={clsx('cal-form__datetime', draft.allDay && 'is-allday')}>
              <TextInput type="date" data-field="end" aria-label="End date" value={draft.endDate} min={isDayString(draft.startDate) ? draft.startDate : undefined} onChange={(e) => set({ endDate: e.target.value })} aria-invalid={Boolean(errors.end)} required />
              {!draft.allDay && <TextInput type="time" data-field="end-time" aria-label="End time" value={draft.endTime} onChange={(e) => set({ endTime: e.target.value })} aria-invalid={Boolean(errors.end)} required />}
            </div>
          </Group>
        </div>

        {singleOccurrence ? (
          <p className="cal-form__note">
            <Repeat size={16} aria-hidden="true" />
            <span>Just this one.</span>
          </p>
        ) : (
          <div className="cal-form__repeat">
            <Field label="Repeat">
              <Select data-field="repeat" value={draft.repeat.freq} onChange={(e) => changeFreq(e.target.value as RepeatFreq)}>
                {REPEAT_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
                {draft.repeat.custom && <option value="custom">Custom (keep as it is)</option>}
              </Select>
            </Field>

            {weekly && (
              <Group label="On">
                <div className="cal-weekdays">
                  {weekdayOrder.map((n) => {
                    const on = draft.repeat.weekdays.includes(n);
                    return (
                      <button key={n} type="button" className={clsx('cal-weekdays__day', on && 'is-on')} aria-pressed={on} title={WEEKDAY_NAMES[n]} onClick={() => toggleWeekday(n)}>
                        {WEEKDAY_SHORT[n]}
                      </button>
                    );
                  })}
                </div>
              </Group>
            )}

            {repeating && draft.repeat.freq !== 'custom' && (
              <div className="cal-form__ends">
                <Field label="Stops">
                  <Select value={draft.repeat.ends} onChange={(e) => changeEnds(e.target.value as RepeatEnds)}>
                    <option value="never">Never</option>
                    <option value="until">On a date</option>
                    <option value="count">After a number of times</option>
                  </Select>
                </Field>
                {draft.repeat.ends === 'until' && (
                  <Field label="Last date" error={errors.until}>
                    <TextInput type="date" data-field="until" value={draft.repeat.until} min={isDayString(draft.startDate) ? draft.startDate : undefined} onChange={(e) => setRepeat({ until: e.target.value })} aria-invalid={Boolean(errors.until)} />
                  </Field>
                )}
                {draft.repeat.ends === 'count' && (
                  <Field label="How many times" error={errors.count}>
                    <TextInput type="number" data-field="count" inputMode="numeric" min={1} max={730} value={draft.repeat.count} onChange={(e) => setRepeat({ count: e.target.value })} aria-invalid={Boolean(errors.count)} />
                  </Field>
                )}
              </div>
            )}

            {summary && (
              <p className="cal-form__note" aria-live="polite">
                <Repeat size={16} aria-hidden="true" />
                <span>{summary}</span>
              </p>
            )}
          </div>
        )}

        {categories.length > 0 && (
          <Group label="Category">
            <div className="cal-chips">
              {categories.map((c) => {
                const on = draft.categoryId === c.id;
                return (
                  <button key={c.id} type="button" className={clsx('cal-pick', on && 'is-on')} style={{ '--chip-color': c.color } as CSSProperties} aria-pressed={on} onClick={() => set({ categoryId: on ? null : c.id })}>
                    <span aria-hidden="true">{c.icon}</span>
                    {c.name}
                  </button>
                );
              })}
            </div>
          </Group>
        )}

        {members.length > 0 && (
          <Group label="Who’s going" hint={draft.memberIds.length ? undefined : 'None picked = everyone.'}>
            <div data-field="people">
              <MemberPicker multiple value={draft.memberIds} onChange={toggleMembers} />
            </div>
          </Group>
        )}

        <Group label="Guests" hint="People coming who aren’t in the household.">
          <GuestPicker value={draft.guestIds} onChange={(guestIds) => set({ guestIds })} />
        </Group>

        <Group label="Where">
          <div className="cal-where">
            <TextInput aria-label="Where" value={draft.location} onChange={(e) => set({ location: e.target.value })} placeholder="Add a place or address" maxLength={300} autoComplete="off" />
            <Button icon={<MapPin size={18} />} onClick={() => setFindingPlace(true)}>
              Find on map
            </Button>
          </div>
          {draft.place && <PlaceCard place={draft.place} onChange={() => setFindingPlace(true)} onRemove={() => set({ place: null })} />}
        </Group>

        {isAdult && <CostSplitEditor kind="event" value={draft.cost} onChange={setCost} going={going} showErrors={submitted && Boolean(errors.cost)} />}

        <Group label="Remind us" hint={draft.reminders.length ? undefined : 'No reminder.'}>
          <div className="cal-chips">
            {reminderChoices(draft.allDay, draft.reminders).map((value) => {
              const on = draft.reminders.includes(value);
              return (
                <button key={value} type="button" className={clsx('cal-pick', on && 'is-on')} aria-pressed={on} onClick={() => toggleReminder(value)}>
                  {reminderLabel(value, draft.allDay, fmt)}
                </button>
              );
            })}
          </div>
        </Group>

        <Field label="Notes">
          <TextArea data-field="notes" value={draft.description} onChange={(e) => set({ description: e.target.value })} placeholder="Anything worth remembering — what to bring, who is driving…" maxLength={4000} />
        </Field>
        <p className="cal-form__note">Visible to everyone at home and on the wall display.</p>
      </form>
      {findingPlace && <PlacePicker initial={draft.place} onClose={() => setFindingPlace(false)} onPick={choosePlace} />}
    </Modal>
  );
}
