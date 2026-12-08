import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Check, ChevronLeft } from 'lucide-react';
import type { ID, RenewalInput, RenewalKind, RenewalView } from '@hearth/shared';
import { Button, Chip, Field, Modal, SegmentedControl, Select, Switch, TextArea, TextInput, toast, toastError } from '../../ui';
import { useCreateRenewal, useUpdateRenewal } from './api';
import { isDate, leadLabel, parseAmount } from './format';
import { KINDS, kindMeta, REMINDER_CHOICES } from './kinds';
import { AdultPicker, revealFirstError } from './parts';

type RepeatChoice = 'yearly' | 'monthly' | 'custom' | 'once';

interface Draft {
  kind: RenewalKind;
  title: string;
  provider: string;
  renewalDate: string;
  repeat: RepeatChoice;
  /** Months, as typed, for "Every N months". */
  everyMonths: string;
  price: string;
  pricePeriod: 'year' | 'month';
  autoRenews: boolean;
  memberIds: ID[];
  reminders: number[];
  notes: string;
}

const repeatChoice = (months: number | null): RepeatChoice => (months === null ? 'once' : months === 12 ? 'yearly' : months === 1 ? 'monthly' : 'custom');

function draftForKind(kind: RenewalKind, renewalDate = ''): Draft {
  const meta = kindMeta(kind);
  return {
    kind,
    title: meta.title,
    provider: '',
    renewalDate,
    repeat: repeatChoice(meta.repeatMonths),
    everyMonths: meta.repeatMonths && meta.repeatMonths !== 12 && meta.repeatMonths !== 1 ? String(meta.repeatMonths) : '24',
    price: '',
    pricePeriod: meta.pricePeriod,
    autoRenews: meta.autoRenews,
    memberIds: [],
    reminders: [...meta.reminders],
    notes: '',
  };
}

function draftFromRenewal(r: RenewalView): Draft {
  return {
    kind: r.kind,
    title: r.title,
    provider: r.provider,
    renewalDate: r.renewalDate,
    repeat: repeatChoice(r.repeatMonths),
    everyMonths: r.repeatMonths && r.repeatMonths !== 12 && r.repeatMonths !== 1 ? String(r.repeatMonths) : '24',
    price: r.price === null ? '' : String(r.price),
    pricePeriod: r.pricePeriod,
    autoRenews: r.autoRenews,
    memberIds: r.memberIds,
    reminders: [...r.remindDaysBefore],
    notes: r.notes,
  };
}

export interface EditorTarget {
  /** Edit this renewal… */
  renewal?: RenewalView;
  /** …or start a new one, optionally straight on a kind (skipping the picker) and date. */
  kind?: RenewalKind;
  renewalDate?: string;
  provider?: string;
}

/** Add or edit a renewal. Adding starts with a grid of common kinds, each of which fills in sensible defaults. */
export function RenewalEditor({ target, onClose, onSaved }: { target: EditorTarget | null; onClose: () => void; onSaved?: (r: RenewalView) => void }) {
  const editing = target?.renewal;
  const create = useCreateRenewal();
  const update = useUpdateRenewal();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [showErrors, setShowErrors] = useState(false);

  useEffect(() => {
    if (!target) return;
    setShowErrors(false);
    if (target.renewal) setDraft(draftFromRenewal(target.renewal));
    else if (target.kind) setDraft({ ...draftForKind(target.kind, target.renewalDate ?? ''), provider: target.provider ?? '' });
    else setDraft(null);
  }, [target]);

  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));

  /** Switching kind refreshes the defaults the person has not touched. */
  const changeKind = (kind: RenewalKind) =>
    setDraft((d) => {
      if (!d) return draftForKind(kind, target?.renewalDate ?? '');
      const before = kindMeta(d.kind);
      const after = kindMeta(kind);
      const sameList = (a: number[], b: number[]) => a.length === b.length && a.every((x) => b.includes(x));
      return {
        ...d,
        kind,
        title: d.title.trim() === '' || d.title === before.title ? after.title : d.title,
        reminders: sameList(d.reminders, before.reminders) ? [...after.reminders] : d.reminders,
        ...(editing ? {} : { repeat: repeatChoice(after.repeatMonths), pricePeriod: after.pricePeriod, autoRenews: after.autoRenews }),
      };
    });

  const reminderChoices = useMemo(() => [...new Set([...REMINDER_CHOICES, ...(draft?.reminders ?? [])])].sort((a, b) => b - a), [draft?.reminders]);

  if (!target) return null;

  /* ───────── Step 1: what is it? ───────── */
  if (!draft) {
    return (
      <Modal open onClose={onClose} title="What needs renewing?" size="lg">
        <div className="rnw-kinds" role="list">
          {KINDS.map((k) => (
            <button key={k.kind} type="button" role="listitem" className="rnw-kind" onClick={() => setDraft(draftForKind(k.kind, target.renewalDate ?? ''))}>
              <span className="rnw-kind__emoji" aria-hidden>
                {k.emoji}
              </span>
              <span className="rnw-kind__label">{k.label}</span>
            </button>
          ))}
        </div>
      </Modal>
    );
  }

  /* ───────── Step 2: the details ───────── */
  const meta = kindMeta(draft.kind);
  const amount = parseAmount(draft.price);
  const months = Number(draft.everyMonths);
  const errors = {
    title: draft.title.trim() ? null : 'Give it a name',
    renewalDate: isDate(draft.renewalDate) ? null : 'Pick the date it renews or runs out',
    price: Number.isNaN(amount) ? 'Enter an amount, like 412.50' : null,
    everyMonths: draft.repeat === 'custom' && !(Number.isInteger(months) && months >= 1 && months <= 120) ? 'Between 1 and 120 months' : null,
  };
  const valid = !errors.title && !errors.renewalDate && !errors.price && !errors.everyMonths;
  const saving = create.isPending || update.isPending;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (!valid) return revealFirstError('rnw-editor-form');
    const input: RenewalInput = {
      kind: draft.kind,
      title: draft.title.trim(),
      provider: draft.provider.trim(),
      renewalDate: draft.renewalDate,
      repeatMonths: draft.repeat === 'once' ? null : draft.repeat === 'yearly' ? 12 : draft.repeat === 'monthly' ? 1 : months,
      price: amount,
      pricePeriod: draft.pricePeriod,
      autoRenews: draft.autoRenews,
      memberIds: draft.memberIds,
      remindDaysBefore: [...draft.reminders].sort((a, b) => b - a),
      notes: draft.notes.trim(),
    };
    const done = (saved: RenewalView) => {
      toast(editing ? 'Saved' : `Added — Homewick will remind you ${saved.remindDaysBefore.length ? 'in good time' : 'on the day'}`, 'success');
      onSaved?.(saved);
      onClose();
    };
    if (editing) update.mutate({ id: editing.id, patch: input }, { onSuccess: done, onError: toastError });
    else create.mutate(input, { onSuccess: done, onError: toastError });
  };

  const toggleReminder = (days: number) => set({ reminders: draft.reminders.includes(days) ? draft.reminders.filter((d) => d !== days) : [...draft.reminders, days] });
  const err = (key: keyof typeof errors) => (showErrors ? errors[key] : null);

  return (
    <Modal
      open
      onClose={onClose}
      title={editing ? 'Edit renewal' : `Add ${meta.kind === 'other' ? 'a renewal' : meta.label.toLowerCase()}`}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="rnw-editor-form" loading={saving}>
            {editing ? 'Save' : 'Add'}
          </Button>
        </>
      }
    >
      <form id="rnw-editor-form" className="rnw-form" onSubmit={submit} noValidate>
        {editing ? (
          <Field label="Type">
            <Select value={draft.kind} onChange={(e) => changeKind(e.target.value as RenewalKind)}>
              {KINDS.map((k) => (
                <option key={k.kind} value={k.kind}>
                  {k.emoji} {k.label}
                </option>
              ))}
            </Select>
          </Field>
        ) : (
          !target.kind && (
            <button type="button" className="rnw-kindback" onClick={() => setDraft(null)}>
              <ChevronLeft size={18} aria-hidden />
              <span aria-hidden>{meta.emoji}</span>
              <span>
                {meta.label} <span className="muted">· change</span>
              </span>
            </button>
          )
        )}

        <Field label="Name" error={err('title')}>
          <TextInput value={draft.title} onChange={(e) => set({ title: e.target.value })} placeholder={draft.kind === 'subscription' ? 'e.g. Netflix' : draft.kind === 'other' ? 'e.g. Gym membership' : `e.g. ${meta.label} — Ford Focus`} maxLength={120} autoComplete="off" />
        </Field>

        <div className="rnw-form__row">
          <Field label="Who it's with">
            <TextInput value={draft.provider} onChange={(e) => set({ provider: e.target.value })} placeholder={meta.providerHint} maxLength={80} autoComplete="off" />
          </Field>
          <Field label={draft.kind === 'energy' ? 'Date the deal ends' : 'Renewal date'} error={err('renewalDate')}>
            <TextInput type="date" value={draft.renewalDate} onChange={(e) => set({ renewalDate: e.target.value })} />
          </Field>
        </div>

        <div className="rnw-form__row">
          <Field label="Repeats">
            <Select value={draft.repeat} onChange={(e) => set({ repeat: e.target.value as RepeatChoice })}>
              <option value="yearly">Every year</option>
              <option value="monthly">Every month</option>
              <option value="custom">Every few months…</option>
              <option value="once">One-off</option>
            </Select>
          </Field>
          {draft.repeat === 'custom' && (
            <Field label="How many months" error={err('everyMonths')}>
              <TextInput value={draft.everyMonths} onChange={(e) => set({ everyMonths: e.target.value })} inputMode="numeric" maxLength={3} aria-label="Months between renewals" />
            </Field>
          )}
        </div>

        <div className="rnw-form__row rnw-form__row--price">
          <Field label="What it costs now" error={err('price')} hint="Optional — it lets Homewick show the change when you renew.">
            <span className="rnw-money">
              <span aria-hidden>£</span>
              <TextInput value={draft.price} onChange={(e) => set({ price: e.target.value })} inputMode="decimal" placeholder="0.00" autoComplete="off" aria-label="Price in pounds" />
            </span>
          </Field>
          <div className="rnw-form__period">
            <SegmentedControl
              options={[
                { value: 'year', label: 'A year' },
                { value: 'month', label: 'A month' },
              ]}
              value={draft.pricePeriod}
              onChange={(pricePeriod) => set({ pricePeriod })}
            />
          </div>
        </div>

        <Switch checked={draft.autoRenews} onChange={(autoRenews) => set({ autoRenews })} label="Renews by itself" description="It rolls over automatically unless you cancel or switch." />

        <div className="rnw-fieldset">
          <span className="h-field__label">Remind us</span>
          <div className="rnw-chips">
            {reminderChoices.map((days) => (
              <Chip key={days} selected={draft.reminders.includes(days)} icon={draft.reminders.includes(days) ? <Check size={14} strokeWidth={3} aria-hidden /> : undefined} onClick={() => toggleReminder(days)}>
                {leadLabel(days)} before
              </Chip>
            ))}
          </div>
          <span className="h-field__hint">Homewick also reminds you on the day itself.</span>
        </div>

        <div className="rnw-fieldset">
          <span className="h-field__label">Who looks after it</span>
          <AdultPicker value={draft.memberIds} onChange={(memberIds) => set({ memberIds })} />
          <span className="h-field__hint">{draft.memberIds.length ? 'Only the people picked get the reminders.' : 'Nobody picked — every grown-up gets the reminders.'}</span>
        </div>

        <Field label="Notes">
          <TextArea value={draft.notes} onChange={(e) => set({ notes: e.target.value })} placeholder="Policy number, excess, what's covered…" maxLength={2000} rows={3} />
        </Field>
      </form>
    </Modal>
  );
}
