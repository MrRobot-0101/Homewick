import { useCallback, useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { format, parseISO } from 'date-fns';
import { Minus, Plus } from 'lucide-react';
import clsx from 'clsx';
import type { Chore, ChoreInput, ID, IsoDate } from '@hearth/shared';
import { useMemberMap, useMembers, useSettings } from '../../lib/hooks';
import { AvatarStack, Button, EmojiPicker, IconButton, MemberPicker, Modal, SegmentedControl, Select, TextInput, toast, toastError } from '../../ui';
import { useCreateChore, useUpdateChore } from './api';
import { CHORE_EMOJIS } from './presets';
import { DAY_NAMES, DAY_SHORT, buildRRule, defaultRepeat, describeRepeat, joinWords, monthDayOf, ordinal, parseRepeat, upcomingDates, weekdayOf, type RepeatKind, type RepeatState } from './recurrence';

type Rotation = Chore['rotation'];

interface Draft {
  title: string;
  icon: string;
  points: number;
  assigneeIds: ID[];
  rotation: Rotation;
  repeat: RepeatState;
  startDate: IsoDate;
}

const MAX_POINTS = 50;
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(parseISO(s).getTime());

const ROTATIONS: { value: Rotation; label: string }[] = [
  { value: 'fixed', label: 'Fixed' },
  { value: 'rotate', label: 'Take turns' },
  { value: 'anyone', label: 'Anyone' },
];
const ROTATION_HELP: Record<Rotation, string> = {
  fixed: 'The same person does it every time. Pick more than one and each of them gets their own tick.',
  rotate: 'It passes to the next person each time it comes round, in the order you pick them.',
  anyone: 'Up for grabs — whoever does it gets the points.',
};

const REPEATS: { value: RepeatKind; label: string }[] = [
  { value: 'once', label: 'Once' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekdays', label: 'Weekdays' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'fortnightly', label: 'Fortnightly' },
  { value: 'monthly', label: 'Monthly' },
];

function draftFrom(chore: Chore | null, today: IsoDate): Draft {
  if (!chore) return { title: '', icon: '🧹', points: 2, assigneeIds: [], rotation: 'anyone', repeat: defaultRepeat('weekly', today), startDate: today };
  return {
    title: chore.title,
    icon: chore.icon,
    points: chore.points,
    assigneeIds: chore.assigneeIds,
    rotation: chore.rotation,
    repeat: parseRepeat(chore.rrule, chore.startDate),
    startDate: chore.startDate,
  };
}

/** A labelled group of controls. (The kit's Field is a <label>, which misbehaves around groups of buttons.) */
function Group({ label, hint, error, children }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <div className="chore-form__group" role="group" aria-labelledby={id}>
      <span className="chore-form__label" id={id}>
        {label}
      </span>
      {children}
      {error ? <span className="chore-form__error">{error}</span> : hint ? <span className="chore-form__hint">{hint}</span> : null}
    </div>
  );
}

interface Props {
  /** The chore being edited, or null to add a new one. */
  chore: Chore | null;
  today: IsoDate;
  onClose: () => void;
}

/** Add / edit a chore. Mount it only while open so each opening starts from a fresh draft. */
export function ChoreEditor({ chore, today, onClose }: Props) {
  const members = useMembers();
  const memberMap = useMemberMap();
  const weekStartsOn = useSettings()?.weekStartsOn ?? 1;
  const create = useCreateChore();
  const update = useUpdateChore();
  const [draft, setDraft] = useState<Draft>(() => draftFrom(chore, today));
  const [showErrors, setShowErrors] = useState(false);
  const titleId = useId();
  const dateId = useId();
  const monthDayId = useId();
  const formId = useId();

  // Start typing straight away when adding with a keyboard; on touch, leave the on-screen keyboard down.
  // (Runs after the Modal has taken focus for itself.)
  useEffect(() => {
    if (!chore && window.matchMedia('(pointer: fine)').matches) document.getElementById(titleId)?.focus();
  }, [chore, titleId]);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const setRepeat = (patch: Partial<RepeatState>) => setDraft((d) => ({ ...d, repeat: { ...d.repeat, ...patch } }));

  const setKind = (kind: RepeatKind) =>
    setDraft((d) => {
      const fallback = isDate(d.startDate) ? weekdayOf(d.startDate) : 0;
      const days = d.repeat.days.length ? d.repeat.days : [fallback];
      return { ...d, repeat: { ...d.repeat, kind, days: kind === 'fortnightly' ? [days[0]] : days } };
    });

  /** Moving the start date drags along a weekday / month day that was simply following it. */
  const setStartDate = (date: string) =>
    setDraft((d) => {
      if (!isDate(date) || !isDate(d.startDate)) return { ...d, startDate: date };
      const repeat = { ...d.repeat };
      if (repeat.days.length === 1 && repeat.days[0] === weekdayOf(d.startDate)) repeat.days = [weekdayOf(date)];
      if (repeat.monthDay === monthDayOf(d.startDate)) repeat.monthDay = monthDayOf(date);
      return { ...d, startDate: date, repeat };
    });

  const toggleDay = (day: number) => {
    if (draft.repeat.kind === 'fortnightly') return setRepeat({ days: [day] });
    const has = draft.repeat.days.includes(day);
    setRepeat({ days: has ? draft.repeat.days.filter((x) => x !== day) : [...draft.repeat.days, day].sort((a, b) => a - b) });
  };

  const { kind } = draft.repeat;
  const needsPeople = draft.rotation !== 'anyone';
  const people = draft.assigneeIds.filter((id) => memberMap.has(id));
  const errors = {
    title: draft.title.trim() ? null : 'Give the chore a name',
    people: needsPeople && people.length === 0 ? 'Pick at least one person' : null,
    days: kind === 'weekly' && draft.repeat.days.length === 0 ? 'Pick at least one day' : null,
    startDate: isDate(draft.startDate) ? null : 'Pick a date',
  };
  const valid = !errors.title && !errors.people && !errors.days && !errors.startDate;

  const rrule = useMemo(() => (errors.days ? null : buildRRule(draft.repeat)), [draft.repeat, errors.days]);

  const preview = useMemo(() => {
    if (errors.startDate || errors.days) return [];
    const from = draft.startDate > today ? draft.startDate : today;
    return upcomingDates(rrule, draft.startDate, from, 5);
  }, [rrule, draft.startDate, today, errors.startDate, errors.days]);

  const whoOn = (index: number): { ids: ID[]; text: string } => {
    if (draft.rotation === 'anyone') return { ids: [], text: 'Anyone' };
    if (!people.length) return { ids: [], text: 'Nobody picked yet' };
    if (draft.rotation === 'rotate') {
      const id = people[index % people.length];
      return { ids: [id], text: memberMap.get(id)?.name ?? '' };
    }
    return { ids: people, text: joinWords(people.map((id) => memberMap.get(id)?.name ?? '')) };
  };

  const saving = create.isPending || update.isPending;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (!valid) {
      // Take them to the first thing that needs fixing.
      const first = errors.title ? titleId : errors.startDate ? dateId : null;
      if (first) document.getElementById(first)?.focus();
      else document.getElementById(formId)?.querySelector('.chore-form__error')?.scrollIntoView({ block: 'center' });
      return;
    }
    if (saving) return;
    const input: ChoreInput = {
      title: draft.title.trim(),
      icon: draft.icon,
      points: draft.points,
      rotation: draft.rotation,
      assigneeIds: needsPeople ? people : [],
      rrule,
      startDate: draft.startDate,
    };
    if (chore) {
      update.mutate(
        { id: chore.id, patch: input },
        {
          onSuccess: () => {
            toast('Chore saved', 'success');
            onClose();
          },
          onError: toastError,
        },
      );
    } else {
      create.mutate(
        { ...input, active: true },
        {
          onSuccess: () => {
            toast(`${input.title} added to the rota`, 'success');
            onClose();
          },
          onError: toastError,
        },
      );
    }
  };

  // The kit's Modal re-focuses itself whenever onClose changes identity, so keep it stable.
  const close = useCallback(() => onClose(), [onClose]);
  const dayOrder = Array.from({ length: 7 }, (_, i) => (i + (weekStartsOn === 0 ? 6 : 0)) % 7);
  const repeatOptions = kind === 'custom' ? [...REPEATS, { value: 'custom' as RepeatKind, label: 'Custom' }] : REPEATS;

  return (
    <Modal
      open
      onClose={close}
      title={chore ? 'Edit chore' : 'New chore'}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form={formId} loading={saving}>
            {chore ? 'Save' : 'Add chore'}
          </Button>
        </>
      }
    >
      <form id={formId} className="chore-form" onSubmit={submit} noValidate>
        <div className="chore-form__titlerow">
          <span className="chore-card__icon chore-form__bigicon" aria-hidden="true">
            {draft.icon}
          </span>
          <div className="chore-form__group">
            <label className="chore-form__label" htmlFor={titleId}>
              What needs doing?
            </label>
            <TextInput
              id={titleId}
              value={draft.title}
              onChange={(e) => set('title', e.target.value)}
              placeholder="Empty the dishwasher"
              maxLength={80}
              autoComplete="off"
              aria-invalid={showErrors && Boolean(errors.title)}
            />
            {showErrors && errors.title && <span className="chore-form__error">{errors.title}</span>}
          </div>
        </div>

        <Group label="Icon">
          <EmojiPicker value={draft.icon} onChange={(icon) => set('icon', icon)} options={CHORE_EMOJIS.includes(draft.icon) ? CHORE_EMOJIS : [draft.icon, ...CHORE_EMOJIS]} />
        </Group>

        <Group label="Points" hint="Bigger or grottier jobs deserve more.">
          <div className="chore-stepper">
            <IconButton label="Fewer points" variant="solid" disabled={draft.points <= 0} onClick={() => set('points', Math.max(0, draft.points - 1))}>
              <Minus size={20} />
            </IconButton>
            <output className="chore-stepper__value tabular" aria-live="polite">
              {draft.points}
              <small>{draft.points === 1 ? 'point' : 'points'}</small>
            </output>
            <IconButton label="More points" variant="solid" disabled={draft.points >= MAX_POINTS} onClick={() => set('points', Math.min(MAX_POINTS, draft.points + 1))}>
              <Plus size={20} />
            </IconButton>
          </div>
        </Group>

        <Group label="Who does it?" hint={ROTATION_HELP[draft.rotation]} error={showErrors ? errors.people : null}>
          <div className="chore-form__segmented">
            <SegmentedControl options={ROTATIONS} value={draft.rotation} onChange={(rotation) => set('rotation', rotation)} />
          </div>
          {needsPeople && (members.length ? <MemberPicker multiple value={draft.assigneeIds} onChange={(ids) => set('assigneeIds', ids)} /> : <span className="chore-form__hint">No family members yet.</span>)}
        </Group>

        <Group label="How often?" error={showErrors ? errors.days : null}>
          <div className="chore-form__options" role="radiogroup" aria-label="Repeat">
            {repeatOptions.map((o) => (
              <button key={o.value} type="button" role="radio" aria-checked={kind === o.value} className={clsx('chore-form__option', kind === o.value && 'is-selected')} onClick={() => setKind(o.value)}>
                {o.label}
              </button>
            ))}
          </div>
          {(kind === 'weekly' || kind === 'fortnightly') && (
            <div className="chore-form__days" role="group" aria-label={kind === 'weekly' ? 'On these days' : 'On this day'}>
              {dayOrder.map((d) => (
                <button key={d} type="button" aria-pressed={draft.repeat.days.includes(d)} aria-label={DAY_NAMES[d]} title={DAY_NAMES[d]} className={clsx('chore-form__day', draft.repeat.days.includes(d) && 'is-selected')} onClick={() => toggleDay(d)}>
                  {DAY_SHORT[d]}
                </button>
              ))}
            </div>
          )}
          {kind === 'monthly' && (
            <div className="chore-form__inline">
              <label htmlFor={monthDayId}>On the</label>
              <Select id={monthDayId} value={draft.repeat.monthDay} onChange={(e) => setRepeat({ monthDay: Number(e.target.value) })}>
                {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                  <option key={d} value={d}>
                    {ordinal(d)}
                  </option>
                ))}
                <option value={-1}>last day</option>
              </Select>
              <span>of each month</span>
            </div>
          )}
          {kind === 'custom' && <span className="chore-form__hint">{describeRepeat(draft.repeat.custom, draft.startDate)}. This repeat was set up elsewhere — pick another option to replace it.</span>}
        </Group>

        <div className="chore-form__group">
          <label className="chore-form__label" htmlFor={dateId}>
            {kind === 'once' ? 'When?' : 'Starting from'}
          </label>
          <TextInput id={dateId} type="date" value={draft.startDate} onChange={(e) => setStartDate(e.target.value)} required aria-invalid={showErrors && Boolean(errors.startDate)} />
          {showErrors && errors.startDate && <span className="chore-form__error">{errors.startDate}</span>}
        </div>

        <Group label="Coming up">
          {preview.length ? (
            <ol className="chore-preview">
              {preview.map((p) => {
                const who = whoOn(p.index);
                return (
                  <li key={p.date}>
                    <span className="chore-preview__date tabular">{p.date === today ? 'Today' : format(parseISO(p.date), 'EEE d MMM')}</span>
                    <span className="chore-preview__who">
                      <AvatarStack memberIds={who.ids} size={22} />
                      {who.text}
                    </span>
                  </li>
                );
              })}
            </ol>
          ) : (
            <span className="chore-form__hint">{errors.days ? 'Pick a day to see the dates.' : kind === 'once' && !errors.startDate ? 'That date has already passed.' : 'No dates coming up.'}</span>
          )}
        </Group>
      </form>
    </Modal>
  );
}
