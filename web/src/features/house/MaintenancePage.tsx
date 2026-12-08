import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import clsx from 'clsx';
import { CalendarPlus, Check, ChevronRight, Plus, RotateCcw, Trash2 } from 'lucide-react';
import type { HouseContact, HouseJob, HouseJobDoneBy, HouseJobDone, HouseJobInput, HouseJobTemplate } from '@hearth/shared';
import { Button, Chip, EmojiPicker, EmptyState, Field, IconButton, LoadingBlock, Modal, SectionTitle, SegmentedControl, Switch, confirmDialog, toast } from '../../ui';
import { houseApi, useAct, useContacts, useJobTemplates, useJobs } from './api';
import { fromNumber, inDays, intervalText, longDate, money, orNull, pounds, shortDate, toNumber, useToday } from './format';
import { DateField, FieldRow, HousePage, IconTile, LoadError, MoneyField, NotesField, Pill, SelectField, SheetFooter, TextField, useFields, type Tone } from './parts';

const ICONS = ['🔧', '🔥', '🚨', '🧹', '🍂', '🌱', '🚿', '⚡', '🏠', '🪟', '🧺', '🪜', '🚪', '🧯', '🌡️', '🪴'];
const INTERVALS = [
  { value: '', label: 'One-off job' },
  { value: '1', label: 'Every month' },
  { value: '3', label: 'Every 3 months' },
  { value: '6', label: 'Every 6 months' },
  { value: '12', label: 'Every year' },
  { value: '24', label: 'Every 2 years' },
  { value: '60', label: 'Every 5 years' },
  { value: '120', label: 'Every 10 years' },
];
const REMINDERS = [
  { days: 30, label: 'A month before' },
  { days: 14, label: '2 weeks before' },
  { days: 7, label: 'A week before' },
  { days: 1, label: 'The day before' },
  { days: 0, label: 'On the day' },
];

const STATUS_TONE: Record<HouseJob['status'], Tone> = { overdue: 'danger', soon: 'warning', ok: 'quiet', unscheduled: 'quiet', done: 'good' };

function dueText(job: HouseJob): string {
  if (job.status === 'done') return job.lastDone ? `Done ${shortDate(job.lastDone)}` : 'Done';
  if (job.nextDue === null || job.daysLeft === null) return 'No date yet';
  if (job.daysLeft < 0) return `Was due ${inDays(job.daysLeft)}`;
  return `Due ${inDays(job.daysLeft)}`;
}

/* ───────── Add / edit a job ───────── */

type SheetTarget = { job?: HouseJob; template?: HouseJobTemplate };

export function JobSheet({ target, contacts, onClose }: { target: SheetTarget | null; contacts: HouseContact[]; onClose: () => void }) {
  const job = target?.job;
  const template = target?.template;
  const { run, busy } = useAct();
  const [f, set, setAll] = useFields({ title: '', icon: '🔧', interval: '12', lastDone: '', nextDue: '', doneBy: 'us' as string, contactId: '', typicalCost: '', notes: '', inBudget: true as boolean });
  const [reminders, setReminders] = useState<number[]>([14, 1]);
  const [costError, setCostError] = useState('');

  useEffect(() => {
    if (!target) return;
    setCostError('');
    const src = job ?? template;
    setAll({
      title: src?.title ?? '',
      icon: src?.icon ?? '🔧',
      interval: src ? (src.intervalMonths === null ? '' : String(src.intervalMonths)) : '12',
      lastDone: job?.lastDone ?? '',
      nextDue: job?.nextDue ?? '',
      doneBy: src?.doneBy ?? 'us',
      contactId: job?.contactId ?? '',
      typicalCost: fromNumber(src?.typicalCost),
      notes: job?.notes ?? '',
      inBudget: job?.inBudget ?? true,
    });
    setReminders(src?.remindDaysBefore ?? [14, 1]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(target), job?.id, template?.key]);

  const intervals = INTERVALS.some((i) => i.value === f.interval) ? INTERVALS : [...INTERVALS, { value: f.interval, label: intervalText(Number(f.interval)) }];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const typicalCost = toNumber(f.typicalCost);
    if (typicalCost === undefined) return setCostError('Enter an amount like 90');
    const input: Partial<HouseJobInput> = {
      title: f.title.trim(),
      icon: f.icon,
      intervalMonths: f.interval === '' ? null : Number(f.interval),
      lastDone: orNull(f.lastDone),
      doneBy: f.doneBy as HouseJobDoneBy,
      contactId: f.doneBy === 'tradesperson' ? orNull(f.contactId) : null,
      typicalCost,
      notes: f.notes.trim(),
      remindDaysBefore: reminders,
      inBudget: f.inBudget,
    };
    // A blank "next due" on a new job lets Hearth work it out (from when it was last done, or pencil it in).
    if (job || f.nextDue) input.nextDue = orNull(f.nextDue);
    if (template) input.templateKey = template.key;
    const saved = await run(() => (job ? houseApi.updateJob(job.id, input) : houseApi.createJob(input)), job ? 'Saved' : `${input.title} added`);
    if (saved) onClose();
  };

  const remove = async () => {
    if (!job) return;
    if (!(await confirmDialog({ title: `Delete ${job.title}?`, body: job.history.length ? 'Its history goes too.' : undefined, confirmLabel: 'Delete', danger: true }))) return;
    if (await run(() => houseApi.deleteJob(job.id), `${job.title} deleted`)) onClose();
  };

  /**
   * Take a "done" line off. When it was the last time the job was done (and nobody has moved the
   * date since), the server also puts the job back as it was: the old next date, and a finished
   * one-off comes back to the list.
   */
  const removeLine = async (h: HouseJobDone) => {
    if (!job) return;
    const ok = await confirmDialog({
      title: `Remove ${shortDate(h.date)} from the history?`,
      body: job.intervalMonths === null ? 'If this is what finished the job, it comes back to the list.' : 'If this was the last time it was done, the next date goes back to what it was before.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    const after = await run(() => houseApi.deleteJobHistory(job.id, h.id));
    if (!after) return;
    // Keep the open form in step, so pressing Save does not put the old dates back.
    setAll((v) => ({ ...v, lastDone: after.lastDone ?? '', nextDue: after.nextDue ?? '' }));
    if (after.nextDue !== job.nextDue || after.archived !== job.archived) {
      toast(after.archived ? 'Removed' : after.nextDue ? `Removed. Next due ${shortDate(after.nextDue)} again` : 'Removed — back on the list', 'success');
    }
  };

  const reopen = async () => {
    if (!job) return;
    if (await run(() => houseApi.updateJob(job.id, { archived: false }), `${job.title} is back on the list`)) onClose();
  };

  const addToCalendar = async () => {
    if (!job?.nextDue) return;
    await run(() => houseApi.addEvent({ title: job.title, allDay: true, start: job.nextDue!, end: job.nextDue!, description: job.contactName ? `With ${job.contactName}` : '' }), 'Added to the calendar');
  };

  return (
    <Modal
      open={Boolean(target)}
      onClose={onClose}
      title={job ? job.title : template ? `Switch on: ${template.title}` : 'Add a job'}
      size="lg"
      footer={<SheetFooter formId="house-job-form" saving={busy} saveLabel={job ? 'Save' : template ? 'Switch on' : 'Add'} onCancel={onClose} onDelete={job ? () => void remove() : undefined} />}
    >
      <form id="house-job-form" className="house-form" onSubmit={(e) => void submit(e)}>
        {template && <p className="house-tip">{template.why}</p>}
        <TextField label="What needs doing?" value={f.title} onChange={set('title')} placeholder="Service the boiler" required maxLength={120} autoFocus={!job && !template} />
        <FieldRow>
          <SelectField label="How often?" value={f.interval} onChange={set('interval')} options={intervals} />
          <MoneyField label="Usual cost" value={f.typicalCost} onChange={(v) => (setCostError(''), set('typicalCost')(v))} error={costError} hint="Each time. Goes into the household budget as an estimate." placeholder="90" />
        </FieldRow>
        <FieldRow>
          <DateField label="Last done" value={f.lastDone} onChange={set('lastDone')} hint={job ? undefined : 'Not sure? Leave it blank.'} />
          <DateField
            label="Next due"
            value={f.nextDue}
            onChange={set('nextDue')}
            hint={job ? undefined : f.lastDone ? 'Leave blank to work it out from when it was last done.' : template ? 'Leave blank and Homewick pencils it in.' : 'Leave blank if there is no date yet.'}
          />
        </FieldRow>
        <Field label="Who does it?">
          <SegmentedControl
            value={f.doneBy as HouseJobDoneBy}
            onChange={set('doneBy')}
            options={[
              { value: 'us', label: 'We do' },
              { value: 'tradesperson', label: 'A tradesperson' },
            ]}
          />
        </Field>
        {f.doneBy === 'tradesperson' && (
          <SelectField
            label="Who usually?"
            value={f.contactId}
            onChange={set('contactId')}
            hint={contacts.length ? undefined : 'Add your trusted tradespeople under Contacts and pick one here.'}
            options={[{ value: '', label: 'Nobody in particular' }, ...contacts.map((c) => ({ value: c.id, label: c.trade ? `${c.name} (${c.trade})` : c.name }))]}
          />
        )}
        <Field label="Remind us">
          <div className="house-chips">
            {REMINDERS.map((r) => (
              <Chip key={r.days} selected={reminders.includes(r.days)} onClick={() => setReminders((cur) => (cur.includes(r.days) ? cur.filter((d) => d !== r.days) : [...cur, r.days]))}>
                {r.label}
              </Chip>
            ))}
          </div>
        </Field>
        <Field label="Icon">
          <EmojiPicker value={f.icon} onChange={set('icon')} options={ICONS.includes(f.icon) ? ICONS : [f.icon, ...ICONS]} />
        </Field>
        <Switch
          checked={f.inBudget}
          onChange={set('inBudget')}
          label="Count the cost in the household budget"
          description="Its usual cost goes to Money as an estimate. Turn this off if it is already paid for elsewhere — a boiler cover plan in Renewals, say."
        />
        <NotesField value={f.notes} onChange={set('notes')} placeholder="Where the filter is, what to ask for, the make and model…" />
      </form>

      {job?.archived && (
        <div className="house-reopen">
          <p className="house-help">This one-off is finished and put away.</p>
          <Button icon={<RotateCcw size={18} />} onClick={() => void reopen()} disabled={busy}>
            Reopen it
          </Button>
        </div>
      )}

      {job && job.nextDue && (
        <Button icon={<CalendarPlus size={18} />} onClick={() => void addToCalendar()} disabled={busy}>
          Add {shortDate(job.nextDue)} to the calendar
        </Button>
      )}

      {job && job.history.length > 0 && (
        <section className="house-section" aria-label="History">
          <SectionTitle>History</SectionTitle>
          <ul className="house-log">
            {job.history.map((h) => (
              <li key={h.id}>
                <span className="house-log__main">
                  <strong>{shortDate(h.date)}</strong>
                  <span className="muted">{[h.contactName ?? h.who, h.notes].filter(Boolean).join(' · ') || 'Done'}</span>
                </span>
                {h.cost !== null && <span className="tabular">{money(h.cost)}</span>}
                <IconButton label={`Remove the entry for ${shortDate(h.date)}`} size="sm" onClick={() => void removeLine(h)} disabled={busy}>
                  <Trash2 size={16} />
                </IconButton>
              </li>
            ))}
          </ul>
        </section>
      )}
    </Modal>
  );
}

/* ───────── "Done" ───────── */

function DoneSheet({ job, contacts, onClose }: { job: HouseJob | null; contacts: HouseContact[]; onClose: () => void }) {
  const today = useToday();
  const { run, busy } = useAct();
  const [f, set, setAll] = useFields({ date: today, cost: '', who: '', contactId: '', notes: '' });
  const [costError, setCostError] = useState('');

  useEffect(() => {
    if (!job) return;
    setCostError('');
    setAll({ date: today, cost: fromNumber(job.typicalCost), who: '', contactId: job.contactId ?? '', notes: '' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.id]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!job) return;
    const cost = toNumber(f.cost);
    if (cost === undefined) return setCostError('Enter an amount like 95');
    const saved = await run(() => houseApi.jobDone(job.id, { date: f.date || today, cost, who: f.who.trim(), contactId: orNull(f.contactId), notes: f.notes.trim() }));
    if (!saved) return;
    onClose();
    // Say what happens next, so the roll-forward is not a surprise.
    toast(saved.nextDue ? `Done. Next due ${shortDate(saved.nextDue)}` : 'Done — ticked off', 'success');
  };

  return (
    <Modal
      open={Boolean(job)}
      onClose={onClose}
      title={job ? `${job.title} — done` : ''}
      footer={<SheetFooter formId="house-done-form" saving={busy} saveLabel="Mark as done" onCancel={onClose} />}
    >
      <form id="house-done-form" className="house-form" onSubmit={(e) => void submit(e)}>
        <FieldRow>
          <DateField label="When?" value={f.date} onChange={set('date')} max={today} required />
          <MoneyField label="What did it cost?" value={f.cost} onChange={(v) => (setCostError(''), set('cost')(v))} error={costError} placeholder="Nothing" />
        </FieldRow>
        {job?.doneBy === 'tradesperson' || contacts.length > 0 ? (
          <SelectField
            label="Who did it?"
            value={f.contactId}
            onChange={set('contactId')}
            options={[{ value: '', label: job?.doneBy === 'tradesperson' ? 'Someone else' : 'We did it ourselves' }, ...contacts.map((c) => ({ value: c.id, label: c.trade ? `${c.name} (${c.trade})` : c.name }))]}
          />
        ) : null}
        {!f.contactId && <TextField label={job?.doneBy === 'tradesperson' ? 'Their name' : 'Who? (if you like)'} value={f.who} onChange={set('who')} maxLength={80} placeholder={job?.doneBy === 'tradesperson' ? 'British Gas engineer' : 'Sam'} />}
        <NotesField value={f.notes} onChange={set('notes')} placeholder="Anything worth remembering next time" rows={2} />
        {job && (
          <p className="house-help">
            {job.intervalMonths === null ? 'This is a one-off, so it will be put away once done.' : `${intervalText(job.intervalMonths)}, so Homewick will set the next date for you.`}
          </p>
        )}
      </form>
    </Modal>
  );
}

/* ───────── The page ───────── */

function JobCard({ job, onOpen, onDone }: { job: HouseJob; onOpen: () => void; onDone: () => void }) {
  const who = job.doneBy === 'tradesperson' ? (job.contactName ?? 'A tradesperson') : null;
  return (
    <li className={clsx('house-job', `house-job--${job.status}`)}>
      <button type="button" className="house-job__main" onClick={onOpen}>
        <IconTile tone={job.status === 'overdue' ? 'danger' : job.status === 'soon' ? 'warning' : undefined}>{job.icon}</IconTile>
        <span className="house-row__text">
          <span className="house-row__title">{job.title}</span>
          <span className="house-row__meta">
            <Pill tone={STATUS_TONE[job.status]}>{dueText(job)}</Pill>
            {job.nextDue && job.status !== 'done' && <span className="muted">{longDate(job.nextDue)}</span>}
          </span>
          <span className="house-row__sub">{[intervalText(job.intervalMonths), who, job.typicalCost ? `about ${money(job.typicalCost)}` : null].filter(Boolean).join(' · ')}</span>
        </span>
      </button>
      {job.status !== 'done' && (
        <Button size="sm" icon={<Check size={16} />} onClick={onDone} aria-label={`Mark ${job.title} as done`}>
          Done
        </Button>
      )}
    </li>
  );
}

function Starters({ templates, onPick }: { templates: HouseJobTemplate[]; onPick: (t: HouseJobTemplate) => void }) {
  return (
    <ul className="house-starters">
      {templates.map((t) => (
        <li key={t.key} className={clsx('house-starter', t.active && 'is-on')}>
          <IconTile size="sm">{t.icon}</IconTile>
          <span className="house-row__text">
            <span className="house-row__title">{t.title}</span>
            <span className="house-row__sub">
              {intervalText(t.intervalMonths)}
              {t.typicalCost ? ` · about ${money(t.typicalCost)}` : ''}
            </span>
            <span className="house-starter__why">{t.why}</span>
          </span>
          {t.active ? (
            <Pill tone="good">On</Pill>
          ) : (
            <Button size="sm" onClick={() => onPick(t)} aria-label={`Switch on ${t.title}`}>
              Switch on
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** /house/maintenance — the jobs that keep the house in good order. */
export function MaintenancePage() {
  const [params, setParams] = useSearchParams();
  const query = useJobs();
  const templates = useJobTemplates();
  const contacts = useContacts().data ?? [];
  const [sheet, setSheet] = useState<SheetTarget | null>(null);
  const [doing, setDoing] = useState<HouseJob | null>(null);
  const [showFinished, setShowFinished] = useState(false);
  const [showStarters, setShowStarters] = useState(false);

  const jobs = query.data;
  const wanted = params.get('job');
  useEffect(() => {
    if (!wanted || !jobs) return;
    const found = jobs.find((j) => j.id === wanted);
    if (found) setSheet({ job: found });
    setParams({}, { replace: true });
  }, [wanted, jobs, setParams]);

  const openJob = sheet?.job ? (jobs?.find((j) => j.id === sheet.job!.id) ?? sheet.job) : undefined;

  const groups = useMemo(() => {
    const list = jobs ?? [];
    return [
      { key: 'overdue', title: 'Overdue', items: list.filter((j) => j.status === 'overdue') },
      { key: 'soon', title: 'Coming up this month', items: list.filter((j) => j.status === 'soon') },
      { key: 'ok', title: 'Later', items: list.filter((j) => j.status === 'ok') },
      { key: 'unscheduled', title: 'No date yet', items: list.filter((j) => j.status === 'unscheduled') },
    ].filter((g) => g.items.length);
  }, [jobs]);
  const finished = useMemo(() => (jobs ?? []).filter((j) => j.status === 'done'), [jobs]);
  const active = (jobs ?? []).filter((j) => !j.archived);
  const yearly = active.reduce((sum, j) => sum + (j.typicalCost && j.intervalMonths ? (j.typicalCost * 12) / j.intervalMonths : 0), 0);
  const offStarters = (templates.data ?? []).filter((t) => !t.active);

  return (
    <HousePage
      title="Maintenance"
      subtitle="The boiler service, the gutters and everything else that comes round"
      actions={
        <Button variant="primary" icon={<Plus size={18} />} onClick={() => setSheet({})}>
          Add a job
        </Button>
      }
    >
      {query.isPending ? (
        <LoadingBlock label="Loading the jobs…" />
      ) : query.isError || !jobs ? (
        <LoadError what="the maintenance jobs" error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <>
          {active.length === 0 && (
            <EmptyState
              icon="🧰"
              title="No jobs set up yet"
              body="Switch on the usual ones below — the yearly boiler service is the one most worth a reminder — or add your own."
            />
          )}

          {yearly > 0 && (
            <p className="house-summaryline">
              <strong>About {pounds(yearly)} a year</strong> in typical maintenance, across {active.length} {active.length === 1 ? 'job' : 'jobs'}
            </p>
          )}

          {groups.map((g) => (
            <section key={g.key} className={clsx('house-section', `house-group--${g.key}`)} aria-label={g.title}>
              <SectionTitle>{g.title}</SectionTitle>
              <ul className="house-jobs">
                {g.items.map((j) => (
                  <JobCard key={j.id} job={j} onOpen={() => setSheet({ job: j })} onDone={() => setDoing(j)} />
                ))}
              </ul>
            </section>
          ))}

          {finished.length > 0 && (
            <section className="house-section" aria-label="Finished one-offs">
              <button type="button" className="house-toggle" aria-expanded={showFinished} onClick={() => setShowFinished((v) => !v)}>
                <ChevronRight size={18} aria-hidden className={clsx(showFinished && 'is-open')} />
                {showFinished ? 'Hide finished one-offs' : `Show finished one-offs (${finished.length})`}
              </button>
              {showFinished && (
                <ul className="house-jobs">
                  {finished.map((j) => (
                    <JobCard key={j.id} job={j} onOpen={() => setSheet({ job: j })} onDone={() => setDoing(j)} />
                  ))}
                </ul>
              )}
            </section>
          )}

          {templates.data && (
            <section className="house-section" aria-label="Starter jobs">
              <SectionTitle>Starter jobs</SectionTitle>
              {active.length > 0 && !showStarters ? (
                <button type="button" className="house-toggle" aria-expanded={false} onClick={() => setShowStarters(true)}>
                  <ChevronRight size={18} aria-hidden />
                  {offStarters.length ? `${offStarters.length} more ready-made jobs you can switch on` : 'Show the ready-made jobs'}
                </button>
              ) : (
                <>
                  <p className="house-help">Ready-made reminders for a UK home. Switch on the ones that apply to your house; you can change anything afterwards.</p>
                  <Starters templates={templates.data} onPick={(t) => setSheet({ template: t })} />
                </>
              )}
            </section>
          )}
        </>
      )}

      <JobSheet target={sheet ? { ...sheet, job: openJob } : null} contacts={contacts} onClose={() => setSheet(null)} />
      <DoneSheet job={doing} contacts={contacts} onClose={() => setDoing(null)} />
    </HousePage>
  );
}
