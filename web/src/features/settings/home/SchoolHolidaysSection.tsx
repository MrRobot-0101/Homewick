import { useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { addMonths } from 'date-fns';
import clsx from 'clsx';
import { ChevronRight, GraduationCap, Landmark, Plus, Trash2 } from 'lucide-react';
import type { Holiday, SchoolHoliday } from '@hearth/shared';
import { useAuth } from '../../../lib/auth';
import { Button, EmptyState, Field, LoadingBlock, Modal, TextInput, confirmDialog, toast } from '../../../ui';
import { SettingsSection } from '../SettingsSection';
import { REGION_LABELS, useHolidays, useOptimisticSettings, useSettingsQuery } from './data';
import { DateBadge, Meta, Panel, QueryError, ReadOnlyNote, SectionStack } from './parts';
import { daysInRange, fmtLongDay, fmtRange, isIsoDate, plural, relativeDay, toIso, todayIso } from './util';

const NAME_PRESETS = ['October half term', 'Christmas holidays', 'February half term', 'Easter holidays', 'May half term', 'Summer holidays'];

const byStart = (a: SchoolHoliday, b: SchoolHoliday) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end) || a.name.localeCompare(b.name);
const overlaps = (a: SchoolHoliday, b: SchoolHoliday) => a.start <= b.end && b.start <= a.end;

interface Editing {
  /** Position in the sorted list; null when adding. */
  index: number | null;
}

/** Settings → School holidays: the household's term breaks, plus bank holidays for context. */
export function SchoolHolidaysSection() {
  const { isAdmin } = useAuth();
  const settingsQ = useSettingsQuery();
  const { patch } = useOptimisticSettings();
  const today = useMemo(todayIso, []);
  const [editing, setEditing] = useState<Editing | null>(null);

  const settings = settingsQ.data;
  const holidays = useMemo(() => [...(settings?.schoolHolidays ?? [])].sort(byStart), [settings?.schoolHolidays]);
  const current = holidays.map((h, index) => ({ h, index })).filter(({ h }) => h.end >= today);
  const finished = holidays.map((h, index) => ({ h, index })).filter(({ h }) => h.end < today);

  const save = (next: SchoolHoliday[], message: string) => patch({ schoolHolidays: [...next].sort(byStart) }, { onSuccess: () => toast(message, 'success') });

  const upsert = (value: SchoolHoliday, index: number | null) => {
    const next = index === null ? [...holidays, value] : holidays.map((h, i) => (i === index ? value : h));
    save(next, index === null ? `${value.name} added` : `${value.name} updated`);
    setEditing(null);
  };

  const removeAt = async (index: number) => {
    const target = holidays[index];
    if (!target) return;
    const ok = await confirmDialog({ title: `Delete ${target.name}?`, body: `${fmtRange(target.start, target.end)} will no longer count as a school holiday.`, confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    setEditing(null);
    save(
      holidays.filter((_, i) => i !== index),
      `${target.name} deleted`,
    );
  };

  const clearFinished = async () => {
    const ok = await confirmDialog({ title: 'Clear finished holidays?', body: `${plural(finished.length, 'holiday')} that ${finished.length === 1 ? 'has' : 'have'} already ended will be removed.`, confirmLabel: 'Clear', danger: true });
    if (ok)
      save(
        holidays.filter((h) => h.end >= today),
        'Finished holidays cleared',
      );
  };

  const row = ({ h, index }: { h: SchoolHoliday; index: number }) => <HolidayRow key={`${h.start}-${h.end}-${h.name}-${index}`} holiday={h} today={today} onEdit={isAdmin ? () => setEditing({ index }) : undefined} />;

  return (
    <SectionStack>
      <SettingsSection
        title="School holidays"
        description="Homewick uses these to spot free days, suggest days out and plan around term time."
        actions={
          isAdmin &&
          holidays.length > 0 && (
            <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditing({ index: null })}>
              Add holiday
            </Button>
          )
        }
      >
        {!isAdmin && settings && <ReadOnlyNote>Only the person who looks after Homewick (an admin) can change school holidays.</ReadOnlyNote>}

        {settingsQ.isPending ? (
          <Panel>
            <LoadingBlock label="Loading school holidays…" />
          </Panel>
        ) : settingsQ.isError || !settings ? (
          <QueryError error={settingsQ.error} onRetry={() => settingsQ.refetch()} what="school holidays" />
        ) : holidays.length === 0 ? (
          <Panel>
            <EmptyState
              icon={<GraduationCap size={40} strokeWidth={1.5} />}
              title="No school holidays yet"
              body={isAdmin ? "Add the term breaks from your school's website. First and last days off are both included." : 'When an admin adds the term breaks, they will show here.'}
              action={
                isAdmin && (
                  <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditing({ index: null })}>
                    Add a holiday
                  </Button>
                )
              }
            />
          </Panel>
        ) : (
          <>
            {current.length > 0 ? (
              <Panel flush>
                <ul className="hs-rows">{current.map(row)}</ul>
              </Panel>
            ) : (
              <Panel>
                <p className="muted hs-quiet">Nothing coming up — every holiday on the list has finished.</p>
              </Panel>
            )}
            {finished.length > 0 && (
              <>
                <div className="hs-subhead">
                  <h3>Finished</h3>
                  {isAdmin && (
                    <Button variant="ghost" size="sm" className="hs-tap" onClick={clearFinished}>
                      Clear finished
                    </Button>
                  )}
                </div>
                <Panel flush className="hs-finished">
                  <ul className="hs-rows">{finished.map(row)}</ul>
                </Panel>
              </>
            )}
          </>
        )}
      </SettingsSection>

      <BankHolidays region={settings?.bankHolidayRegion} today={today} />

      {editing && settings && <HolidayModal key={editing.index ?? 'new'} initial={editing.index === null ? null : (holidays[editing.index] ?? null)} others={holidays.filter((_, i) => i !== editing.index)} onClose={() => setEditing(null)} onSave={(v) => upsert(v, editing.index)} onDelete={editing.index === null ? undefined : () => removeAt(editing.index as number)} />}
    </SectionStack>
  );
}

function HolidayRow({ holiday, today, onEdit }: { holiday: SchoolHoliday; today: string; onEdit?: () => void }) {
  const onNow = holiday.start <= today && holiday.end >= today;
  const over = holiday.end < today;
  const body = (
    <>
      <span className={clsx('hs-tile', onNow && 'hs-tile--accent')} aria-hidden="true">
        🎒
      </span>
      <div className="hs-row__main">
        <div className="hs-row__title">
          <span className="hs-row__name">{holiday.name}</span>
          {onNow && <span className="hs-badge hs-badge--accent">On now</span>}
        </div>
        <Meta>
          <span>{fmtRange(holiday.start, holiday.end)}</span>
          <span>{plural(daysInRange(holiday.start, holiday.end), 'day')}</span>
          {!over && <span>{onNow ? `Ends ${relativeDay(holiday.end, today)}` : `Starts ${relativeDay(holiday.start, today)}`}</span>}
        </Meta>
      </div>
      {onEdit && <ChevronRight className="hs-row__chevron" size={20} aria-hidden="true" />}
    </>
  );
  return (
    <li>
      {onEdit ? (
        <button type="button" className="hs-row hs-row--button" onClick={onEdit} aria-label={`Edit ${holiday.name}`}>
          {body}
        </button>
      ) : (
        <div className="hs-row">{body}</div>
      )}
    </li>
  );
}

function HolidayModal({ initial, others, onClose, onSave, onDelete }: { initial: SchoolHoliday | null; others: SchoolHoliday[]; onClose: () => void; onSave: (h: SchoolHoliday) => void; onDelete?: () => void }) {
  const [name, setName] = useState(initial?.name ?? '');
  const [start, setStart] = useState(initial?.start ?? '');
  const [end, setEnd] = useState(initial?.end ?? '');
  const [showErrors, setShowErrors] = useState(false);

  const pickStart = (value: string) => {
    setStart(value);
    // Keep the range valid as the first day moves.
    if (isIsoDate(value) && (!isIsoDate(end) || end < value)) setEnd(value);
  };

  const nameError = !name.trim() ? 'Give the holiday a name' : null;
  const startError = !isIsoDate(start) ? 'Choose the first day off' : null;
  const endError = !isIsoDate(end) ? 'Choose the last day off' : isIsoDate(start) && end < start ? "The last day can't be before the first day" : null;
  const valid = !nameError && !startError && !endError;
  const clash = valid ? others.find((o) => overlaps(o, { name, start, end })) : undefined;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) {
      setShowErrors(true);
      return;
    }
    onSave({ name: name.trim(), start, end });
  };

  const formId = 'hs-holiday-form';
  return (
    <Modal
      open
      onClose={onClose}
      title={initial ? 'Edit school holiday' : 'Add a school holiday'}
      footer={
        <>
          {onDelete && (
            <Button variant="ghost" className="hs-footer-start hs-danger-text" icon={<Trash2 size={18} />} onClick={onDelete}>
              Delete
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form={formId}>
            {initial ? 'Save' : 'Add holiday'}
          </Button>
        </>
      }
    >
      <form id={formId} className="hs-form" onSubmit={submit} noValidate>
        <Field label="Name" error={showErrors && nameError}>
          <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Easter holidays" maxLength={60} />
        </Field>
        <div className="hs-presets" role="group" aria-label="Common names">
          {NAME_PRESETS.map((p) => (
            <button key={p} type="button" className={clsx('hs-preset', name === p && 'is-selected')} aria-pressed={name === p} onClick={() => setName(p)}>
              {p}
            </button>
          ))}
        </div>
        <div className="hs-daterow">
          <Field label="First day off" error={showErrors && startError}>
            <TextInput type="date" value={start} onChange={(e) => pickStart(e.target.value)} />
          </Field>
          <Field label="Last day off" error={showErrors && endError}>
            <TextInput type="date" value={end} min={start || undefined} onChange={(e) => setEnd(e.target.value)} />
          </Field>
        </div>
        {valid && (
          <p className="hs-schedule__preview" aria-live="polite">
            <strong>{plural(daysInRange(start, end), 'day')}</strong> off, {fmtRange(start, end)}, weekends included.
            {clash && (
              <>
                {' '}
                This overlaps with {clash.name} ({fmtRange(clash.start, clash.end)}).
              </>
            )}
          </p>
        )}
      </form>
    </Modal>
  );
}

function BankHolidays({ region, today }: { region: keyof typeof REGION_LABELS | undefined; today: string }) {
  const to = useMemo(() => toIso(addMonths(new Date(), 12)), []);
  const q = useHolidays(today, to);
  const bank = useMemo<Holiday[]>(() => (q.data ?? []).filter((h) => h.type === 'bank').sort((a, b) => a.date.localeCompare(b.date)), [q.data]);

  return (
    <SettingsSection title="Bank holidays" description="Kept up to date from gov.uk — nothing to set up. Here are the ones in the next twelve months.">
      {region && (
        <p className="hs-footnote">
          <Landmark size={16} aria-hidden="true" />
          <span>
            Showing bank holidays for <strong>{REGION_LABELS[region] ?? region}</strong>. Live somewhere else? Change the region in <Link to="/settings/household">Household</Link>.
          </span>
        </p>
      )}
      {q.isPending ? (
        <Panel>
          <LoadingBlock label="Loading bank holidays…" />
        </Panel>
      ) : q.isError ? (
        <QueryError error={q.error} onRetry={() => q.refetch()} what="bank holidays" />
      ) : bank.length === 0 ? (
        <Panel>
          <p className="muted hs-quiet">No bank holidays to show yet. Homewick fetches them from gov.uk and will try again shortly.</p>
        </Panel>
      ) : (
        <Panel flush>
          <ul className="hs-rows">
            {bank.map((h) => (
              <li key={`${h.date}-${h.name}`} className="hs-row">
                <DateBadge date={h.date} today={today} />
                <div className="hs-row__main">
                  <span className="hs-row__name">{h.name}</span>
                  <Meta>
                    <span>{fmtLongDay(h.date)}</span>
                    <span>{relativeDay(h.date, today)}</span>
                  </Meta>
                </div>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </SettingsSection>
  );
}
