import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { ChevronRight, Pencil, Plus, Power, Scale, Trash2, X } from 'lucide-react';
import type { HouseQuoteJob, Move, MoveAddressLine, MoveJob, MoveKind, MoveStage, MoveStep, MoveView, MovingState } from '@hearth/shared';
import { Attachments } from '../attachments/Attachments';
import { useAuth } from '../../lib/auth';
import { Button, Card, Checkbox, EmptyState, Field, IconButton, LoadingBlock, Modal, SectionTitle, SegmentedControl, Switch, TextInput, confirmDialog, toast } from '../../ui';
import { houseApi, useAct, useMoving, useMovingFamily } from './api';
import { QUOTE_JOBS, inDays, longDate, money, orNull, quoteJobMeta, shortDate, stageTitle, timeLeft } from './format';
import { DateField, FieldRow, HousePage, IconTile, LoadError, NotesField, Pill, Progress, SelectField, SheetFooter, Stat, TextField, useFields, type Tone } from './parts';

const STAGES: MoveStage[] = ['legal', 'ready', 'day', 'after'];

/** "Due 12 Mar 2027 · in 3 weeks", with a tone for how close it is. */
function dueText(step: Pick<MoveStep, 'dueDate' | 'daysLeft' | 'done'>): { text: string; tone: Tone } {
  if (!step.dueDate || step.daysLeft === null) return { text: 'No date yet', tone: 'quiet' };
  if (step.done) return { text: shortDate(step.dueDate), tone: 'quiet' };
  if (step.daysLeft < 0) return { text: `Was due ${inDays(step.daysLeft)}`, tone: 'danger' };
  if (step.daysLeft === 0) return { text: 'Today', tone: 'warning' };
  if (step.daysLeft <= 7) return { text: `${shortDate(step.dueDate)} · ${inDays(step.daysLeft)}`, tone: 'warning' };
  return { text: shortDate(step.dueDate), tone: 'quiet' };
}

/** "£31 a month on average" or "£1,240". */
function priceText(p: { termTotal: number; averageMonthly: number | null }, basis: MoveJob['basis']): string {
  return basis === 'monthly' && p.averageMonthly !== null ? `${money(p.averageMonthly)} a month on average` : money(p.termTotal);
}

const kindLabel = (kind: MoveKind) => (kind === 'renting' ? 'Renting' : 'Buying');

/* ───────── Start or edit the move ───────── */

function MoveSheet({ open, move, onClose }: { open: boolean; move?: MoveView; onClose: () => void }) {
  const { run, busy } = useAct();
  const [f, set, setAll] = useFields({ kind: 'buying' as string, offerDate: '', exchangeDate: '', movingDay: '', newAddress: '', shareWithFamily: false as boolean, notes: '' });
  useEffect(() => {
    if (!open) return;
    setAll({
      kind: move?.kind ?? 'buying',
      offerDate: move?.offerDate ?? '',
      exchangeDate: move?.exchangeDate ?? '',
      movingDay: move?.movingDay ?? '',
      newAddress: move?.newAddress ?? '',
      shareWithFamily: move?.shareWithFamily ?? false,
      notes: move?.notes ?? '',
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, move?.id]);
  const buying = f.kind === 'buying';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const dates = { offerDate: orNull(f.offerDate), exchangeDate: buying ? orNull(f.exchangeDate) : null, movingDay: orNull(f.movingDay) };
    const rest = { newAddress: f.newAddress.trim(), shareWithFamily: f.shareWithFamily, notes: f.notes.trim() };
    const saved = await run(() => (move ? houseApi.updateMove(move.id, { ...dates, ...rest }) : houseApi.startMove({ kind: f.kind as MoveKind, ...dates, ...rest })), move ? 'Saved' : 'Moving house mode is on');
    if (saved) onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={move ? 'The move' : 'Start moving house mode'}
      size="lg"
      footer={<SheetFooter formId="house-move-form" saving={busy} saveLabel={move ? 'Save' : 'Start the plan'} onCancel={onClose} />}
    >
      <form id="house-move-form" className="house-form" onSubmit={(e) => void submit(e)}>
        {!move && (
          <Field label="Are you buying or renting?">
            <SegmentedControl
              value={f.kind}
              onChange={set('kind')}
              options={[
                { value: 'buying', label: 'Buying' },
                { value: 'renting', label: 'Renting' },
              ]}
            />
          </Field>
        )}
        <FieldRow>
          <DateField label={buying ? 'Offer accepted' : 'Tenancy agreed'} value={f.offerDate} onChange={set('offerDate')} hint="The early steps are dated from this. Leave it blank if it has not happened yet." />
          <DateField label={buying ? 'Completion and moving day' : 'Moving day'} value={f.movingDay} onChange={set('movingDay')} min={f.offerDate || undefined} hint="A best guess is fine. You can change it whenever it moves." />
        </FieldRow>
        {buying && (
          <DateField
            label="Exchange of contracts"
            value={f.exchangeDate}
            onChange={set('exchangeDate')}
            min={f.offerDate || undefined}
            max={f.movingDay || undefined}
            hint="Leave it blank until your solicitor gives you a date. Until then Homewick plans for two weeks before moving day."
          />
        )}
        <NotesField label="The new address" value={f.newAddress} onChange={set('newAddress')} rows={2} hint="Only the grown-ups see this." />
        <Switch
          checked={f.shareWithFamily}
          onChange={set('shareWithFamily')}
          label="Share moving day with the family"
          description="The children and the wall display see the countdown and the jobs everyone can help with. Never the address, prices or who you are using."
        />
        <NotesField value={f.notes} onChange={set('notes')} rows={2} placeholder="Estate agent, chain, anything worth remembering…" />
      </form>
    </Modal>
  );
}

/* ───────── One step ───────── */

function StepSheet({ move, target, onClose }: { move: MoveView; target: { step?: MoveStep } | null; onClose: () => void }) {
  const step = target?.step;
  const { run, busy } = useAct();
  const [f, set, setAll] = useFields({ title: '', dueDate: '', family: false as boolean, notes: '' });
  useEffect(() => {
    if (!target) return;
    setAll({ title: step?.title ?? '', dueDate: step?.dueDate ?? '', family: step?.family ?? false, notes: step?.notes ?? '' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(target), step?.id]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const title = f.title.trim();
    if (!title) return;
    if (!step) {
      if (await run(() => houseApi.addStep(move.id, { title, dueDate: orNull(f.dueDate), family: f.family, notes: f.notes.trim() }), 'Added to the plan')) onClose();
      return;
    }
    const dateChanged = (step.dueDate ?? '') !== f.dueDate;
    const patch = { title, family: f.family, notes: f.notes.trim(), ...(dateChanged ? { dueDate: orNull(f.dueDate) } : {}) };
    if (await run(() => houseApi.updateStep(move.id, step.id, patch), 'Saved')) onClose();
  };
  const remove = async () => {
    if (!step) return;
    const ok = await confirmDialog({ title: `Take “${step.title}” off the plan?`, body: step.custom ? undefined : 'It is one of the usual steps. Leave it out if it does not apply to your move.', confirmLabel: 'Take it off', danger: true });
    if (ok && (await run(() => houseApi.deleteStep(move.id, step.id), 'Taken off the plan'))) onClose();
  };
  const dateHint =
    step?.key === 'moving-day'
      ? 'Changing this moves moving day, and every step worked out from it.'
      : step?.key === 'exchange'
        ? 'Changing this sets the exchange date, and the steps worked out from it move too.'
        : step && !step.custom
          ? step.dateFixed
            ? 'Set by hand. Clear it to go back to the date worked out from the move.'
            : 'Worked out from the move’s dates. Set your own if it needs to be different.'
          : undefined;

  return (
    <Modal open={Boolean(target)} onClose={onClose} title={step ? step.title : 'Add a step'} footer={<SheetFooter formId="house-step-form" saving={busy} saveLabel={step ? 'Save' : 'Add'} onCancel={onClose} onDelete={step ? () => void remove() : undefined} />}>
      <form id="house-step-form" className="house-form" onSubmit={(e) => void submit(e)}>
        {step?.hint && <p className="house-tip">{step.hint}</p>}
        <TextField label="What needs doing?" value={f.title} onChange={set('title')} required maxLength={160} autoFocus={!step} placeholder="Book the van for the piano" />
        <DateField label="When?" value={f.dueDate} onChange={set('dueDate')} hint={dateHint} />
        <Switch checked={f.family} onChange={set('family')} label="One for the whole family" description={move.shareWithFamily ? 'Shown to the children and on the wall display.' : 'Shown to the children and on the wall display once you share the move.'} />
        <NotesField value={f.notes} onChange={set('notes')} rows={2} placeholder="Reference numbers, who you spoke to…" />
      </form>
    </Modal>
  );
}

/* ───────── Quotes for the move ───────── */

function JobSheet({ move, open, preset, onClose }: { move: MoveView; open: boolean; preset: HouseQuoteJob | null; onClose: () => void }) {
  const navigate = useNavigate();
  const { run, busy } = useAct();
  const [f, set, setAll] = useFields({ job: 'removals' as string, name: '' });
  useEffect(() => {
    if (!open) return;
    const job = preset ?? QUOTE_JOBS.find((j) => j.value !== 'custom' && !move.jobs.some((x) => x.jobKind === j.value))?.value ?? 'custom';
    setAll({ job, name: quoteJobMeta(job).name });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, preset]);
  const pick = (job: string) => setAll((v) => ({ job, name: v.name && v.name !== quoteJobMeta(v.job as HouseQuoteJob).name ? v.name : quoteJobMeta(job as HouseQuoteJob).name }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const name = f.name.trim();
    if (!name) return;
    const created = await run(() => houseApi.createProject({ name, jobKind: f.job as HouseQuoteJob, moveId: move.id, status: 'planning', targetDate: move.movingDay }));
    if (!created) return;
    onClose();
    navigate(`/house/projects/${created.id}`);
  };
  return (
    <Modal open={open} onClose={onClose} title="Compare quotes" footer={<SheetFooter formId="house-job-form" saving={busy} saveLabel="Start comparing" onCancel={onClose} />}>
      <form id="house-job-form" className="house-form" onSubmit={(e) => void submit(e)}>
        <SelectField label="What for?" value={f.job} onChange={pick} options={QUOTE_JOBS.map((j) => ({ value: j.value, label: j.label }))} />
        <TextField label="Call it" value={f.name} onChange={set('name')} required maxLength={120} placeholder="Storage for a fortnight" />
        <p className="house-help">Type in each quote as it arrives. Homewick lines them up side by side and adds up the whole contract, so a cheap first month does not hide a dear second year.</p>
      </form>
    </Modal>
  );
}

function Jobs({ move, onCompare }: { move: MoveView; onCompare: (job: HouseQuoteJob | null) => void }) {
  return (
    <section className="house-section" aria-label="Quotes">
      <SectionTitle
        action={
          <Button icon={<Plus size={16} />} onClick={() => onCompare(null)}>
            Compare quotes
          </Button>
        }
      >
        Quotes
      </SectionTitle>
      {move.jobs.length === 0 ? (
        <p className="house-help">Removals, the solicitor, broadband for the new place: add the quotes you are given and compare them side by side, with the total over each contract.</p>
      ) : (
        <ul className="house-rows">
          {move.jobs.map((j) => {
            const meta = quoteJobMeta(j.jobKind);
            const line = j.chosen
              ? `Going with ${j.chosen.from || 'the chosen quote'} · ${priceText(j.chosen, j.basis)}`
              : j.cheapest
                ? `Cheapest so far: ${j.cheapest.from || 'one quote'} · ${priceText(j.cheapest, j.basis)}`
                : 'No quotes yet';
            return (
              <li key={j.projectId}>
                <Link to={`/house/projects/${j.projectId}`} className="house-row">
                  <IconTile size="sm">{meta.icon}</IconTile>
                  <span className="house-row__text">
                    <span className="house-row__title">{j.name}</span>
                    <span className="house-row__sub">{line}</span>
                  </span>
                  <span className="house-row__end">
                    {j.chosen ? <Pill tone="good">Chosen</Pill> : <Pill>{j.quotes === 1 ? '1 quote' : `${j.quotes} quotes`}</Pill>}
                  </span>
                  <ChevronRight size={18} aria-hidden className="house-chevron" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/* ───────── The plan ───────── */

function Steps({ move, onEdit, onCompare }: { move: MoveView; onEdit: (step?: MoveStep) => void; onCompare: (job: HouseQuoteJob) => void }) {
  const qc = useQueryClient();
  const { run } = useAct();
  const [showDone, setShowDone] = useState(false);
  const tick = (step: MoveStep, done: boolean) => {
    // Tick straight away; the server catches up.
    qc.setQueryData<MovingState>(['house', 'moving'], (old) => (old?.move ? { ...old, move: { ...old.move, steps: old.move.steps.map((s) => (s.id === step.id ? { ...s, done } : s)) } } : old));
    void run(() => houseApi.updateStep(move.id, step.id, { done }));
  };
  const done = move.steps.filter((s) => s.done);

  const row = (s: MoveStep) => {
    const due = dueText(s);
    const job = s.quoteJob ? move.jobs.find((j) => j.jobKind === s.quoteJob) : undefined;
    return (
      <li key={s.id} className={clsx('house-check', 'house-step', s.done && 'is-done')}>
        <Checkbox checked={s.done} onChange={(v) => tick(s, v)} label={<span className="sr-only">{s.title}</span>} />
        <div className="house-check__text">
          <span className="house-check__title">{s.title}</span>
          {/* The how-to shows for what is close; the rest is a tap away in the step's sheet. */}
          {!s.done && s.hint && (s.daysLeft === null || s.daysLeft <= 21) && <span className="house-check__hint">{s.hint}</span>}
          <span className="house-step__meta">
            <Pill tone={due.tone}>{due.text}</Pill>
            {s.family && <Pill tone="info">Whole family</Pill>}
            {!s.done && s.quoteJob && job && (
              <Link to={`/house/projects/${job.projectId}`} className="house-step__link">
                {job.chosen ? `Going with ${job.chosen.from || 'the chosen quote'}` : job.quotes ? `Compare ${job.quotes} ${job.quotes === 1 ? 'quote' : 'quotes'}` : 'Add quotes'}
              </Link>
            )}
            {!s.done && s.quoteJob && !job && (
              <button type="button" className="house-step__link" onClick={() => onCompare(s.quoteJob!)}>
                Compare quotes
              </button>
            )}
            {s.notes && <span className="muted">{s.notes}</span>}
          </span>
        </div>
        {!s.done && s.url && (
          <Link to={s.url} className="house-check__go" aria-label={`Go to: ${s.title}`}>
            <ChevronRight size={20} aria-hidden />
          </Link>
        )}
        <IconButton label={`Change “${s.title}”`} onClick={() => onEdit(s)}>
          <Pencil size={16} />
        </IconButton>
      </li>
    );
  };

  return (
    <section className="house-section" aria-label="The plan">
      <SectionTitle
        action={
          <Button icon={<Plus size={16} />} onClick={() => onEdit()}>
            Add a step
          </Button>
        }
      >
        The plan
      </SectionTitle>
      {STAGES.map((stage) => {
        const steps = move.steps.filter((s) => s.stage === stage && !s.done);
        if (!steps.length) return null;
        return (
          <Card key={stage} className="house-stage">
            <h3 className="house-stage__title">{stageTitle(stage, move.kind)}</h3>
            <ul className="house-checks">{steps.map(row)}</ul>
          </Card>
        );
      })}
      {done.length === move.steps.length && move.steps.length > 0 && <p className="house-settled__alldone">Every step is ticked off. When the keys are in your hand, tap “We have moved in”.</p>}
      {done.length > 0 && (
        <>
          <button type="button" className="house-toggle" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
            <ChevronRight size={18} aria-hidden className={clsx(showDone && 'is-open')} />
            {showDone ? 'Hide what is done' : `Show what is done (${done.length})`}
          </button>
          {showDone && (
            <Card>
              <ul className="house-checks">{done.map(row)}</ul>
            </Card>
          )}
        </>
      )}
    </section>
  );
}

/* ───────── Change of address ───────── */

function Addresses({ move }: { move: MoveView }) {
  const qc = useQueryClient();
  const { run } = useAct();
  const [adding, setAdding] = useState('');
  const [showDone, setShowDone] = useState(false);
  const patchLine = (line: MoveAddressLine, patch: { done?: boolean; skipped?: boolean }) => {
    qc.setQueryData<MovingState>(['house', 'moving'], (old) => (old?.move ? { ...old, move: { ...old.move, addresses: old.move.addresses.map((a) => (a.key === line.key ? { ...a, ...patch } : a)) } } : old));
    void run(() => houseApi.updateAddress(move.id, line.key, patch));
  };
  const add = (e: FormEvent) => {
    e.preventDefault();
    const name = adding.trim();
    if (!name) return;
    setAdding('');
    void run(() => houseApi.addAddress(move.id, name));
  };
  const todo = move.addresses.filter((a) => !a.done && !a.skipped);
  const handled = move.addresses.filter((a) => a.done || a.skipped);

  const row = (a: MoveAddressLine) => (
    <li key={a.key} className={clsx('house-check', (a.done || a.skipped) && 'is-done')}>
      <Checkbox checked={a.done} onChange={(v) => patchLine(a, { done: v, ...(v ? { skipped: false } : {}) })} label={<span className="sr-only">Told {a.name}</span>} />
      <div className="house-check__text">
        <span className="house-check__title">{a.name}</span>
        <span className="house-check__hint">
          {a.skipped ? 'Not needed' : a.sources.map((src) => src.label).join(' · ')}
        </span>
      </div>
      {!a.done && (
        <Button variant="ghost" onClick={() => patchLine(a, { skipped: !a.skipped })}>
          {a.skipped ? 'Needed after all' : 'Not needed'}
        </Button>
      )}
      {a.custom && (
        <IconButton label={`Remove ${a.name}`} onClick={() => void run(() => houseApi.deleteAddress(move.id, a.key))}>
          <X size={16} />
        </IconButton>
      )}
    </li>
  );

  return (
    <section className="house-section" id="addresses" aria-label="Who to tell about the new address">
      <SectionTitle action={move.addresses.length > 0 && <span className="muted tabular">{handled.length} of {move.addresses.length} sorted</span>}>Who to tell about the new address</SectionTitle>
      <Card className="house-settled">
        <p className="house-help">Built from the providers already in Renewals, Money and Our home, plus the people most families forget. Tick each one off as you tell them.</p>
        {todo.length > 0 ? <ul className="house-checks">{todo.map(row)}</ul> : <p className="house-settled__alldone">Everyone on the list knows about the move.</p>}
        <form className="house-inline-add" onSubmit={add}>
          <TextInput value={adding} onChange={(e) => setAdding(e.target.value)} placeholder="Add someone else: the vet, the gym…" aria-label="Add someone to tell" maxLength={120} />
          <Button type="submit" icon={<Plus size={18} />} disabled={!adding.trim()}>
            Add
          </Button>
        </form>
        {handled.length > 0 && (
          <>
            <button type="button" className="house-toggle" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
              <ChevronRight size={18} aria-hidden className={clsx(showDone && 'is-open')} />
              {showDone ? 'Hide the ones sorted' : `Show the ones sorted (${handled.length})`}
            </button>
            {showDone && <ul className="house-checks">{handled.map(row)}</ul>}
          </>
        )}
      </Card>
    </section>
  );
}

/* ───────── Past moves ───────── */

function PastMoves({ moves }: { moves: Move[] }) {
  if (!moves.length) return null;
  return (
    <section className="house-section" aria-label="Past moves">
      <SectionTitle>Past moves</SectionTitle>
      <ul className="house-log">
        {moves.map((m) => (
          <li key={m.id}>
            <span className="house-log__main">
              <strong>{m.movedInOn ? `Moved in ${shortDate(m.movedInOn)}` : 'Finished'}</strong>
              <span className="muted">{[kindLabel(m.kind), m.newAddress.split('\n')[0]].filter(Boolean).join(' · ')}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ───────── The page ───────── */

function Countdown({ move }: { move: MoveView }) {
  const { done, total } = move.progress;
  const days = move.daysLeft;
  return (
    <Card className="house-move">
      <div className="house-stats house-stats--inner">
        <Stat
          label={move.kind === 'buying' ? 'Completion' : 'Moving day'}
          value={move.movingDay ? shortDate(move.movingDay) : 'Not set yet'}
          note={move.movingDay && days !== null ? (days > 0 ? `${timeLeft(days)} to go` : days === 0 ? 'Today' : `${inDays(days).replace(' ago', '')} ago`) : 'Add it when you have a date'}
          tone={days !== null && days >= 0 && days <= 7 ? 'warning' : undefined}
        />
        {move.kind === 'buying' && <Stat label="Exchange" value={move.exchangeDate ? shortDate(move.exchangeDate) : 'Not set yet'} note={move.exchangeDate ? undefined : 'Planned for two weeks before'} />}
        <Stat label="Done" value={`${done} of ${total}`} note={move.next ? `Next: ${move.next.title}` : 'Nothing left on the plan'} />
      </div>
      <Progress value={done} max={total} label="Moving plan progress" />
    </Card>
  );
}

/** /house/moving — moving house mode: the dated plan, quotes, who to tell, and the paperwork. */
export function MovingPage() {
  const navigate = useNavigate();
  const query = useMoving();
  const { run } = useAct();
  const [editing, setEditing] = useState(false);
  const [stepSheet, setStepSheet] = useState<{ step?: MoveStep } | null>(null);
  const [jobSheet, setJobSheet] = useState<{ preset: HouseQuoteJob | null } | null>(null);
  const state = query.data;
  const move = state?.move ?? null;
  const paused = move?.status === 'paused';

  const switchMode = (active: boolean) => move && void run(() => houseApi.updateMove(move.id, { active }), active ? 'Moving house mode is back on' : 'Moving house mode is off. The plan is kept.');
  const finish = async () => {
    if (!move) return;
    const left = move.steps.filter((s) => !s.done).length;
    const ok = await confirmDialog({
      title: 'Have you moved in?',
      body: `${left ? `${left === 1 ? 'One step is' : `${left} steps are`} not ticked yet. ` : ''}The plan is put away and the “Getting settled” checklist on Our home takes over for the first few weeks.`,
      confirmLabel: 'We have moved in',
    });
    if (!ok) return;
    if (await run(() => houseApi.finishMove(move.id))) {
      toast('Welcome home. “Getting settled” is waiting on Our home.', 'success');
      navigate('/house');
    }
  };
  const remove = async () => {
    if (!move) return;
    const ok = await confirmDialog({ title: 'Delete the moving plan?', body: 'Every step, tick and paperwork file goes. Quote comparisons stay in Projects. Recently deleted can bring it back for a while.', confirmLabel: 'Delete', danger: true });
    if (ok) await run(() => houseApi.deleteMove(move.id), 'Moving plan deleted');
  };
  const openStep = stepSheet?.step ? (move?.steps.find((s) => s.id === stepSheet.step!.id) ?? stepSheet.step) : undefined;

  return (
    <HousePage
      title="Moving house"
      subtitle={move ? `${kindLabel(move.kind)}${move.movingDay ? ` · moving ${longDate(move.movingDay)}` : ''}` : 'From the offer to the first week in the new place'}
      actions={
        move && (
          <Button icon={<Pencil size={16} />} onClick={() => setEditing(true)}>
            Dates and details
          </Button>
        )
      }
    >
      {query.isPending ? (
        <LoadingBlock label="Loading the move…" />
      ) : query.isError || !state ? (
        <LoadError what="the move" error={query.error} onRetry={() => void query.refetch()} />
      ) : !move ? (
        <>
          <EmptyState
            icon="📦"
            title="Moving house?"
            body="Switch on moving house mode for a dated plan from the offer to the first week: the solicitor, survey, mortgage offer, exchange, removals, meter readings on the day and council tax. Every step goes on the calendar with a reminder, and Homewick builds the list of who to tell about the new address from what you have already recorded."
            action={
              <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditing(true)}>
                Start the plan
              </Button>
            }
          />
          <PastMoves moves={state.finished} />
        </>
      ) : (
        <>
          {paused && (
            <div className="house-reopen" role="status">
              <span>
                <strong>Moving house mode is off.</strong> The plan is kept, but nothing goes on the calendar and there are no reminders.
              </span>
              <Button variant="primary" icon={<Power size={16} />} onClick={() => switchMode(true)}>
                Switch it back on
              </Button>
            </div>
          )}

          <Countdown move={move} />

          {move.shareWithFamily && (
            <p className="house-elsewhere">
              Shared with the family: the children and the wall display see moving day and the steps marked “Whole family”. <Link to="/house/moving/family">See what they see</Link>
            </p>
          )}

          <Steps move={move} onEdit={(step) => setStepSheet({ step })} onCompare={(preset) => setJobSheet({ preset })} />
          <Jobs move={move} onCompare={(preset) => setJobSheet({ preset })} />
          <Addresses move={move} />

          <Attachments ownerType="house.move" ownerId={move.id} title="Paperwork" labels={['Contract', 'Survey', 'Mortgage offer', 'Tenancy', 'Inventory']} emptyHint="Keep the survey, mortgage offer and contracts here, with the move." />

          <section className="house-section" aria-label="Finish or switch off">
            <SectionTitle>When you are in</SectionTitle>
            <div className="house-move__actions">
              <Button variant="primary" onClick={() => void finish()}>
                We have moved in
              </Button>
              {!paused && (
                <Button icon={<Power size={16} />} onClick={() => switchMode(false)}>
                  Switch off for now
                </Button>
              )}
              <Button variant="ghost" icon={<Trash2 size={16} />} onClick={() => void remove()}>
                Delete the plan
              </Button>
            </div>
            <p className="house-help">Moving in puts the plan away and brings up “Getting settled” on Our home, with anything you already ticked here ticked there too.</p>
          </section>

          <PastMoves moves={state.finished} />
        </>
      )}

      <MoveSheet open={editing} move={move ?? undefined} onClose={() => setEditing(false)} />
      {move && <StepSheet move={move} target={stepSheet ? { step: openStep } : null} onClose={() => setStepSheet(null)} />}
      {move && <JobSheet move={move} open={Boolean(jobSheet)} preset={jobSheet?.preset ?? null} onClose={() => setJobSheet(null)} />}
    </HousePage>
  );
}

/** /house/moving/family — the countdown and the jobs for everyone, for the children (and a look at what they see). */
export function MovingFamilyPage() {
  const { isAdult } = useAuth();
  const query = useMovingFamily();
  const v = query.data;
  const back = isAdult ? { to: '/house/moving', label: 'Moving house' } : { to: '/house/emergency', label: 'Emergency' };
  return (
    <HousePage title="We are moving" subtitle={v?.movingDay ? longDate(v.movingDay) : undefined} back={back}>
      {query.isPending ? (
        <LoadingBlock label="Loading…" />
      ) : !v ? (
        <EmptyState icon="🏠" title="Nothing to show yet" body={isAdult ? 'Share the move with the family from Moving house, and the children will see the countdown and their jobs here.' : 'When the grown-ups share the move, the countdown and the jobs for everyone show up here.'} />
      ) : (
        <>
          <Card className="house-family">
            <IconTile tone="info">📦</IconTile>
            <div>
              <strong className="house-family__count">
                {v.daysLeft === null ? 'Moving day is not set yet' : v.daysLeft > 1 ? `${v.daysLeft} days to go` : v.daysLeft === 1 ? 'Tomorrow is moving day' : v.daysLeft === 0 ? 'Today is moving day' : 'We have moved'}
              </strong>
              {v.movingDay && <p className="muted">{longDate(v.movingDay)}</p>}
            </div>
          </Card>
          <section className="house-section" aria-label="Jobs for everyone">
            <SectionTitle>Jobs for everyone</SectionTitle>
            {v.steps.length === 0 ? (
              <p className="house-help">Nothing yet.</p>
            ) : (
              <ul className="house-log">
                {v.steps.map((s) => (
                  <li key={s.id} className={clsx(s.done && 'is-done')}>
                    <span className="house-log__main">
                      <strong>{s.title}</strong>
                      <span className="muted">{s.done ? 'Done' : s.dueDate ? shortDate(s.dueDate) : 'No date yet'}</span>
                    </span>
                    {s.done && <Pill tone="good">Done</Pill>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </HousePage>
  );
}

/** The overview's moving card: a countdown and the next step, or a way to start. */
export function MovingCard({ moving }: { moving: { id: string; active: boolean; movingDay: string | null; daysLeft: number | null; done: number; total: number } | null }) {
  if (!moving) {
    return (
      <Link to="/house/moving" className="house-linkcard">
        <span className="house-linkcard__icon">
          <Scale size={22} aria-hidden />
        </span>
        <span className="house-linkcard__text">
          <strong>Moving house?</strong>
          <span>A dated plan from the offer to settled in, with quotes side by side</span>
        </span>
        <ChevronRight size={20} aria-hidden className="house-chevron" />
      </Link>
    );
  }
  return (
    <Link to="/house/moving" className="house-linkcard house-movecard">
      <span className="house-linkcard__icon" aria-hidden>
        📦
      </span>
      <span className="house-linkcard__text">
        <strong>{moving.active ? (moving.daysLeft !== null && moving.daysLeft >= 0 ? (moving.daysLeft === 0 ? 'Moving day is today' : `Moving in ${timeLeft(moving.daysLeft)}`) : 'Moving house') : 'Moving house (switched off)'}</strong>
        <span>
          {moving.movingDay ? `${shortDate(moving.movingDay)} · ` : ''}
          {moving.done} of {moving.total} steps done
        </span>
        <Progress value={moving.done} max={moving.total} label="Moving plan progress" />
      </span>
      <ChevronRight size={20} aria-hidden className="house-chevron" />
    </Link>
  );
}
