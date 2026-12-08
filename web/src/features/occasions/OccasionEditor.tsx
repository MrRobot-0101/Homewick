import { useEffect, useState, type FormEvent } from 'react';
import clsx from 'clsx';
import { Trash2 } from 'lucide-react';
import type { ID, OccasionDateRule, OccasionInput, OccasionPatch, OccasionView } from '@hearth/shared';
import { Button, EmojiPicker, Field, MemberPicker, Modal, Switch, TextArea, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { useDeleteOccasion, usePeople, useSaveOccasion } from './api';
import { REMINDER_CHOICES, isDate, reminderLabel } from './format';
import { FormError, Group } from './parts';

interface Preset {
  key: string;
  label: string;
  icon: string;
  kind: 'anniversary' | 'custom';
  title: string;
  dateRule: OccasionDateRule;
  /** Month and day for fixed presets ("02-14"). */
  monthDay?: string;
  repeat: 'yearly' | 'once';
}

const PRESETS: Preset[] = [
  { key: 'anniversary', label: 'Anniversary', icon: '💍', kind: 'anniversary', title: 'Wedding anniversary', dateRule: 'fixed', repeat: 'yearly' },
  { key: 'mothers', label: 'Mother’s Day', icon: '💐', kind: 'custom', title: 'Mother’s Day', dateRule: 'mothers-day-uk', repeat: 'yearly' },
  { key: 'fathers', label: 'Father’s Day', icon: '👔', kind: 'custom', title: 'Father’s Day', dateRule: 'fathers-day', repeat: 'yearly' },
  { key: 'easter', label: 'Easter', icon: '🐣', kind: 'custom', title: 'Easter', dateRule: 'easter', repeat: 'yearly' },
  { key: 'valentines', label: 'Valentine’s Day', icon: '💘', kind: 'custom', title: 'Valentine’s Day', dateRule: 'fixed', monthDay: '02-14', repeat: 'yearly' },
  { key: 'one-off', label: 'A one-off', icon: '🥂', kind: 'custom', title: '', dateRule: 'fixed', repeat: 'once' },
  { key: 'other', label: 'Something else', icon: '🎉', kind: 'custom', title: '', dateRule: 'fixed', repeat: 'yearly' },
];

const ICONS = ['🎉', '💍', '🥂', '💐', '👔', '🐣', '💘', '🎓', '👶', '🏡', '🎃', '🎆', '⛪', '🕎', '🌙', '⭐'];
const MOVING: Record<Exclude<OccasionDateRule, 'fixed'>, string> = {
  'mothers-day-uk': 'Mothering Sunday moves each year — Homewick works out the date.',
  'fathers-day': 'The third Sunday in June — Homewick works out the date each year.',
  easter: 'Easter Sunday moves each year — Homewick works out the date.',
};

export type OccasionEditorTarget = { occasion?: OccasionView } | null;

/**
 * Add an occasion, or change one. Birthdays and Christmas only have their reminders to change here.
 * Notes live on the occasion's own page, each with who may read it; a new occasion can start with one
 * (for the grown-ups only).
 */
export function OccasionEditor({ target, onClose, onDeleted }: { target: OccasionEditorTarget; onClose: () => void; onDeleted?: () => void }) {
  const editing = target?.occasion;
  const builtIn = Boolean(editing?.builtIn);
  const save = useSaveOccasion();
  const remove = useDeleteOccasion();
  const people = usePeople().data ?? [];

  const [preset, setPreset] = useState<Preset | null>(null);
  const [title, setTitle] = useState('');
  const [icon, setIcon] = useState('🎉');
  const [date, setDate] = useState('');
  const [dateRule, setDateRule] = useState<OccasionDateRule>('fixed');
  const [repeat, setRepeat] = useState<'yearly' | 'once'>('yearly');
  const [countYears, setCountYears] = useState(false);
  const [memberIds, setMemberIds] = useState<ID[]>([]);
  const [personIds, setPersonIds] = useState<ID[]>([]);
  const [reminders, setReminders] = useState<number[]>([7, 1, 0]);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);

  const open = target !== null;
  useEffect(() => {
    if (!open) return;
    setError(null);
    if (editing) {
      setPreset(null);
      setTitle(editing.title);
      setIcon(editing.icon);
      setDate(editing.dateRule === 'fixed' ? editing.date : '');
      setDateRule(editing.dateRule);
      setRepeat(editing.repeat);
      setCountYears(editing.yearKnown);
      setMemberIds(editing.memberIds);
      setPersonIds(editing.personIds);
      setReminders(editing.remindDaysBefore);
      setNotes('');
    } else {
      setPreset(null);
      setTitle('');
      setIcon('🎉');
      setDate('');
      setDateRule('fixed');
      setRepeat('yearly');
      setCountYears(false);
      setMemberIds([]);
      setPersonIds([]);
      setReminders([7, 1, 0]);
      setNotes('');
    }
  }, [open, editing]);

  const choose = (p: Preset) => {
    setPreset(p);
    setTitle(p.title);
    setIcon(p.icon);
    setDateRule(p.dateRule);
    setRepeat(p.repeat);
    setCountYears(p.kind === 'anniversary');
    setReminders(p.kind === 'anniversary' ? [21, 7, 1, 0] : [7, 1, 0]);
    setDate(p.monthDay ? `${new Date().getFullYear()}-${p.monthDay}` : '');
  };

  const kind = editing ? editing.kind : (preset?.kind ?? 'custom');
  const showForm = Boolean(editing) || preset !== null;
  const toggleReminder = (d: number) => setReminders((r) => (r.includes(d) ? r.filter((x) => x !== d) : [...r, d].sort((a, b) => b - a)));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    let input: OccasionInput | OccasionPatch;
    if (builtIn) {
      input = { remindDaysBefore: reminders };
    } else {
      if (!title.trim()) return setError('Give it a name.');
      if (dateRule === 'fixed' && !isDate(date)) return setError('Pick the date.');
      const shared = {
        title: title.trim(),
        icon,
        dateRule,
        repeat,
        ...(dateRule === 'fixed' ? { date } : {}),
        yearKnown: repeat === 'once' ? true : kind === 'anniversary' ? true : countYears,
        memberIds,
        personIds,
        remindDaysBefore: reminders,
        ...(editing || !notes.trim() ? {} : { notes: notes.trim() }),
      };
      input = editing ? shared : { kind: kind === 'anniversary' ? 'anniversary' : 'custom', ...shared };
    }
    save.mutate(
      { id: editing?.id, input },
      {
        onSuccess: () => {
          toast(editing ? 'Saved' : `${title.trim()} added`, 'success');
          onClose();
        },
        onError: toastError,
      },
    );
  };

  const hideChristmas = async () => {
    if (!editing) return;
    const ok = await confirmDialog({ title: 'Hide Christmas?', body: 'It will disappear from Occasions and its reminders will stop. Your gift ideas are kept, and you can bring it back from “Add”.', confirmLabel: 'Hide it' });
    if (!ok) return;
    // Awaited here rather than through mutate's callbacks: those are dropped if this sheet goes away while the page behind it refreshes.
    try {
      await save.mutateAsync({ id: editing.id, input: { hidden: true } });
    } catch (err) {
      return toastError(err);
    }
    toast('Christmas hidden');
    onClose();
    onDeleted?.();
  };

  const del = async () => {
    if (!editing) return;
    const ok = await confirmDialog({ title: `Delete ${editing.title}?`, body: 'Any gift ideas for it are kept as “any time” ideas.', confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    try {
      await remove.mutateAsync(editing.id);
    } catch (err) {
      return toastError(err);
    }
    toast(`${editing.title} deleted`);
    onClose();
    onDeleted?.();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? `Edit ${editing.title}` : 'Add an occasion'}
      footer={
        showForm ? (
          <>
            {editing && !builtIn && (
              <Button variant="ghost" icon={<Trash2 size={18} />} onClick={del} className="occ-footer-left">
                Delete
              </Button>
            )}
            {editing?.kind === 'christmas' && (
              <Button variant="ghost" onClick={hideChristmas} className="occ-footer-left">
                Hide Christmas
              </Button>
            )}
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" form="occ-occasion-form" loading={save.isPending}>
              {editing ? 'Save' : 'Add'}
            </Button>
          </>
        ) : undefined
      }
    >
      {!editing && (
        <Group label="What kind of occasion?">
          <div className="occ-presets">
            {PRESETS.map((p) => (
              <button key={p.key} type="button" aria-pressed={preset?.key === p.key} className={clsx('occ-preset', preset?.key === p.key && 'is-selected')} onClick={() => choose(p)}>
                <span aria-hidden>{p.icon}</span>
                {p.label}
              </button>
            ))}
          </div>
        </Group>
      )}
      {!editing && !preset && <p className="muted occ-hint">Birthdays appear by themselves for everyone with a date of birth — add grandparents and friends under Gifts.</p>}

      {showForm && (
        <form id="occ-occasion-form" className="occ-form" onSubmit={submit}>
          {builtIn ? (
            <p className="muted occ-hint">
              {editing?.kind === 'birthday'
                ? 'The date comes from the person’s date of birth. Here you can choose when Homewick reminds everyone.'
                : 'Christmas is always 25 December. Here you can choose when Homewick reminds everyone.'}
            </p>
          ) : (
            <>
              <Field label="What is it called?">
                <TextInput value={title} onChange={(e) => setTitle(e.target.value)} placeholder={repeat === 'once' ? 'Mia’s wedding' : 'Wedding anniversary'} maxLength={80} autoFocus={!editing && !title} />
              </Field>
              {dateRule === 'fixed' ? (
                <Field label={kind === 'anniversary' ? 'The day it happened' : repeat === 'once' ? 'When is it?' : 'Date'} hint={kind === 'anniversary' ? 'With the year, so Homewick can say “12 years”.' : undefined}>
                  <TextInput type="date" value={date} onChange={(e) => setDate(e.target.value)} />
                </Field>
              ) : (
                <p className="muted occ-hint">{MOVING[dateRule]}</p>
              )}
              {kind === 'custom' && dateRule === 'fixed' && (
                <>
                  <Switch checked={repeat === 'yearly'} onChange={(v) => setRepeat(v ? 'yearly' : 'once')} label="Every year" description="Turn off for a one-off, like a wedding or a leaving do." />
                  {repeat === 'yearly' && <Switch checked={countYears} onChange={setCountYears} label="Count the years" description="Shows “7 years” — use the date it first happened." />}
                </>
              )}
              <Group label="Who is it about?" hint="Leave everyone unticked if it is for the whole family.">
                <MemberPicker multiple value={memberIds} onChange={setMemberIds} />
                {people.length > 0 && (
                  <div className="occ-chips">
                    {people.map((p) => {
                      const on = personIds.includes(p.id);
                      return (
                        <button key={p.id} type="button" aria-pressed={on} className={clsx('occ-person', on && 'is-selected')} onClick={() => setPersonIds(on ? personIds.filter((x) => x !== p.id) : [...personIds, p.id])}>
                          <span className="occ-person__initial" aria-hidden>
                            {p.name.slice(0, 1).toUpperCase()}
                          </span>
                          {p.name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </Group>
              <Group label="Icon">
                <EmojiPicker value={icon} onChange={setIcon} options={ICONS.includes(icon) ? ICONS : [icon, ...ICONS]} />
              </Group>
            </>
          )}

          <Group label="Remind everyone" hint={reminders.length ? undefined : 'No reminders.'}>
            <div className="occ-chips">
              {REMINDER_CHOICES.map((d) => (
                <button key={d} type="button" aria-pressed={reminders.includes(d)} className={clsx('occ-choice', reminders.includes(d) && 'is-selected')} onClick={() => toggleReminder(d)}>
                  {reminderLabel(d)}
                </button>
              ))}
            </div>
          </Group>
          {!editing && (
            <Field label="Note" hint="Only the grown-ups can see this. You can add more notes, and choose who sees each one, on the occasion’s page.">
              <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Favourite cake, what they are into at the moment…" maxLength={1000} />
            </Field>
          )}
          <FormError message={error} />
        </form>
      )}
    </Modal>
  );
}
