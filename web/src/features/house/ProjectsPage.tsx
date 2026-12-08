import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Check, ChevronRight, Pencil, Plus, Trash2, X } from 'lucide-react';
import type { HouseContact, HouseProject, HouseProjectInput, HouseProjectQuote, HouseProjectStatus } from '@hearth/shared';
import { AttachmentCount, Attachments } from '../attachments/Attachments';
import { Button, Card, Checkbox, Chip, EmptyState, Field, IconButton, LoadingBlock, Modal, SectionTitle, SegmentedControl, Switch, TextArea, TextInput, confirmDialog } from '../../ui';
import { houseApi, useAct, useContacts, useHouseSettings, useProject, useProjects } from './api';
import { PROJECT_STATUSES, daysUntil, fromNumber, inDays, money, orNull, perPeriod, pounds, quoteJobMeta, shortDate, statusMeta, termText, toNumber, useToday } from './format';
import { DateField, FieldRow, HousePage, LoadError, MoneyField, MoreDetails, NotesField, NumberField, Pill, Progress, SelectField, SheetFooter, Stat, TextField, useFields } from './parts';

/* ───────── Add / edit a project ───────── */

function ProjectSheet({ target, onClose, onDeleted }: { target: { project?: HouseProject } | null; onClose: () => void; onDeleted?: () => void }) {
  const project = target?.project;
  const navigate = useNavigate();
  const rooms = useHouseSettings().data?.rooms ?? [];
  const { run, busy } = useAct();
  const [f, set, setAll] = useFields({ name: '', room: '', status: 'idea' as string, budget: '', startDate: '', targetDate: '', description: '' });
  const [error, setError] = useState('');

  useEffect(() => {
    if (!target) return;
    setError('');
    setAll({
      name: project?.name ?? '',
      room: project?.room ?? '',
      status: project?.status ?? 'idea',
      budget: fromNumber(project?.budget),
      startDate: project?.startDate ?? '',
      targetDate: project?.targetDate ?? '',
      description: project?.description ?? '',
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(target), project?.id]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const budget = toNumber(f.budget);
    if (budget === undefined) return setError('Enter an amount like 6000');
    const input: HouseProjectInput = { name: f.name.trim(), room: orNull(f.room), status: f.status as HouseProjectStatus, budget, startDate: orNull(f.startDate), targetDate: orNull(f.targetDate), description: f.description.trim() };
    const saved = await run(() => (project ? houseApi.updateProject(project.id, input) : houseApi.createProject(input)), project ? 'Saved' : undefined);
    if (!saved) return;
    onClose();
    if (!project) navigate(`/house/projects/${saved.id}`);
  };
  const remove = async () => {
    if (!project) return;
    if (!(await confirmDialog({ title: `Delete ${project.name}?`, body: 'Its tasks, quotes, spending, photos and documents go too.', confirmLabel: 'Delete', danger: true }))) return;
    if (await run(() => houseApi.deleteProject(project.id), `${project.name} deleted`)) {
      onClose();
      onDeleted?.();
    }
  };
  const roomOptions = [{ value: '', label: 'The whole house' }, ...(f.room && !rooms.includes(f.room) ? [f.room, ...rooms] : rooms).map((r) => ({ value: r, label: r }))];

  return (
    <Modal
      open={Boolean(target)}
      onClose={onClose}
      title={project ? `Edit ${project.name}` : 'New project'}
      size="lg"
      footer={<SheetFooter formId="house-project-form" saving={busy} saveLabel={project ? 'Save' : 'Create'} onCancel={onClose} onDelete={project ? () => void remove() : undefined} />}
    >
      <form id="house-project-form" className="house-form" onSubmit={(e) => void submit(e)}>
        <TextField label="What is the project?" value={f.name} onChange={set('name')} placeholder="New bathroom" required maxLength={120} autoFocus={!project} />
        <FieldRow>
          <SelectField label="Where?" value={f.room} onChange={set('room')} options={roomOptions} />
          <SelectField label="How far along?" value={f.status} onChange={set('status')} options={PROJECT_STATUSES.map((s) => ({ value: s.value, label: s.label }))} />
        </FieldRow>
        <MoneyField label="Budget" value={f.budget} onChange={(v) => (setError(''), set('budget')(v))} error={error} placeholder="6,000" hint="A rough figure is fine. Leave it blank for an idea you are still mulling over." />
        <FieldRow>
          <DateField label="Starts" value={f.startDate} onChange={set('startDate')} />
          <DateField label="Aiming to finish" value={f.targetDate} onChange={set('targetDate')} min={f.startDate || undefined} />
        </FieldRow>
        <NotesField label="What do you want to do?" value={f.description} onChange={set('description')} placeholder="Walk-in shower instead of the bath, new tiles, move the radiator…" />
      </form>
    </Modal>
  );
}

/* ───────── The list ───────── */

function ProjectCard({ p }: { p: HouseProject }) {
  const status = statusMeta(p.status);
  const done = p.tasks.filter((t) => t.done).length;
  if (p.jobKind) {
    const chosen = p.quotes.find((q) => q.id === p.comparison?.chosenId);
    const cheapest = p.quotes.find((q) => q.id === p.comparison?.cheapestId);
    const line = chosen ? `Going with ${chosen.from || 'the chosen quote'}` : cheapest && p.quotes.length > 1 ? `Cheapest so far: ${cheapest.from || 'one quote'}` : null;
    return (
      <li>
        <Link to={`/house/projects/${p.id}`} className={clsx('house-project', p.status === 'done' && 'is-done')}>
          <span className="house-project__top">
            <span className="house-row__title">
              <span aria-hidden>{quoteJobMeta(p.jobKind).icon}</span> {p.name}
            </span>
            {chosen ? <Pill tone="good">Chosen</Pill> : <Pill>{p.quotes.length === 1 ? '1 quote' : `${p.quotes.length} quotes`}</Pill>}
          </span>
          <span className="house-row__sub">{[p.moveId ? 'For the move' : null, line].filter(Boolean).join(' · ') || 'Add the quotes as they arrive'}</span>
        </Link>
      </li>
    );
  }
  return (
    <li>
      <Link to={`/house/projects/${p.id}`} className={clsx('house-project', p.status === 'done' && 'is-done')}>
        <span className="house-project__top">
          <span className="house-row__title">{p.name}</span>
          <Pill tone={status.tone}>{status.label}</Pill>
        </span>
        <span className="house-row__sub">
          {[p.room, p.targetDate && p.status !== 'done' ? `aiming for ${shortDate(p.targetDate)}` : null, p.tasks.length ? `${done} of ${p.tasks.length} tasks done` : null, p.quotes.length ? `${p.quotes.length} ${p.quotes.length === 1 ? 'quote' : 'quotes'}` : null].filter(Boolean).join(' · ') || p.description.slice(0, 100) || 'Tap to plan it'}
        </span>
        {p.budget !== null && (
          <span className="house-project__money">
            <Progress value={p.spent} max={p.budget} label="Budget spent" />
            <span className="tabular">
              {pounds(p.spent)} of {pounds(p.budget)}
            </span>
          </span>
        )}
        {p.budget === null && p.spent > 0 && <span className="house-row__sub tabular">{pounds(p.spent)} spent</span>}
      </Link>
    </li>
  );
}

/** /house/projects — improvements and renovations, from idea to done. */
export function ProjectsPage() {
  const query = useProjects();
  const [sheet, setSheet] = useState<{ project?: HouseProject } | null>(null);
  const projects = query.data;
  const comparing = (projects ?? []).filter((p) => p.jobKind && p.status !== 'done');
  const active = (projects ?? []).filter((p) => !p.jobKind && p.status !== 'idea' && p.status !== 'done');
  const ideas = (projects ?? []).filter((p) => !p.jobKind && p.status === 'idea');
  const finished = (projects ?? []).filter((p) => p.status === 'done');
  const planned = active.reduce((sum, p) => sum + p.plannedSpend, 0);

  return (
    <HousePage
      title="Projects"
      subtitle="Improvements and renovations, from idea to done"
      actions={
        <Button variant="primary" icon={<Plus size={18} />} onClick={() => setSheet({})}>
          New project
        </Button>
      }
    >
      {query.isPending ? (
        <LoadingBlock label="Loading your projects…" />
      ) : query.isError || !projects ? (
        <LoadError what="your projects" error={query.error} onRetry={() => void query.refetch()} />
      ) : projects.length === 0 ? (
        <EmptyState
          icon="🛠️"
          title="No projects yet"
          body="Jot down the things you would like to do to the house — even the someday ones. Each project keeps its to-do list, quotes, spending and before-and-after photos together."
          action={
            <Button variant="primary" icon={<Plus size={18} />} onClick={() => setSheet({})}>
              Start a project
            </Button>
          }
        />
      ) : (
        <>
          {planned > 0 && (
            <p className="house-summaryline">
              <strong>About {pounds(planned)}</strong> still to spend on {active.length === 1 ? 'the project' : `the ${active.length} projects`} under way
            </p>
          )}
          {[
            { title: 'Under way', items: active },
            { title: 'Comparing quotes', items: comparing },
            { title: 'Ideas', items: ideas },
            { title: 'Finished', items: finished },
          ]
            .filter((g) => g.items.length)
            .map((g) => (
              <section key={g.title} className="house-section" aria-label={g.title}>
                <SectionTitle>{g.title}</SectionTitle>
                <ul className="house-projects">
                  {g.items.map((p) => (
                    <ProjectCard key={p.id} p={p} />
                  ))}
                </ul>
              </section>
            ))}
        </>
      )}
      <ProjectSheet target={sheet} onClose={() => setSheet(null)} />
    </HousePage>
  );
}

/* ───────── One project ───────── */

function QuoteSheet({ project, target, contacts, onClose }: { project: HouseProject; target: { quote?: HouseProjectQuote } | null; contacts: HouseContact[]; onClose: () => void }) {
  const quote = target?.quote;
  const today = useToday();
  const { run, busy } = useAct();
  const [f, set, setAll] = useFields({ contactId: '', from: '', amount: '', date: today, accepted: false as boolean, notes: '', regular: '', regularPeriod: 'month' as string, termMonths: '', validUntil: '' });
  const [error, setError] = useState<{ field: 'amount' | 'regular' | 'term'; text: string } | null>(null);
  useEffect(() => {
    if (!target) return;
    setError(null);
    setAll({
      contactId: quote?.contactId ?? '',
      from: quote?.from ?? '',
      amount: fromNumber(quote?.amount),
      date: quote ? (quote.date ?? '') : today,
      accepted: quote?.accepted ?? false,
      notes: quote?.notes ?? '',
      regular: fromNumber(quote?.regular),
      regularPeriod: quote?.regularPeriod ?? 'month',
      termMonths: quote?.termMonths ? String(quote.termMonths) : '',
      validUntil: quote?.validUntil ?? '',
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(target), quote?.id]);
  // Broadband, insurance and energy are mostly a monthly charge: ask for it up front. Elsewhere it waits under "More details".
  const regularJob = project.jobKind ? quoteJobMeta(project.jobKind).regular : false;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const regular = toNumber(f.regular);
    if (regular === undefined) return setError({ field: 'regular', text: 'Enter an amount like 27.50, or leave it blank' });
    const rawAmount = toNumber(f.amount);
    if (rawAmount === undefined || (rawAmount === null && regular === null)) return setError({ field: 'amount', text: regularJob ? 'Enter the set-up cost (0 if none), or a regular charge' : 'Enter the amount quoted, like 5200' });
    const term = f.termMonths.trim() === '' ? null : Number(f.termMonths);
    if (term !== null && (!Number.isInteger(term) || term < 1 || term > 600)) return setError({ field: 'term', text: 'Enter the number of months, like 24' });
    const input = {
      contactId: orNull(f.contactId),
      from: f.contactId ? '' : f.from.trim(),
      amount: rawAmount ?? 0,
      date: orNull(f.date),
      accepted: f.accepted,
      notes: f.notes.trim(),
      regular,
      regularPeriod: f.regularPeriod as 'month' | 'year',
      termMonths: term,
      validUntil: orNull(f.validUntil),
    };
    if (await run(() => (quote ? houseApi.updateQuote(project.id, quote.id, input) : houseApi.addQuote(project.id, input)), 'Saved')) onClose();
  };
  const remove = async () => {
    if (!quote) return;
    if (!(await confirmDialog({ title: 'Delete this quote?', body: `${quote.from || 'Quote'} — ${money(quote.amount)}`, confirmLabel: 'Delete', danger: true }))) return;
    if (await run(() => houseApi.deleteQuote(project.id, quote.id), 'Quote deleted')) onClose();
  };
  const clear = () => setError(null);
  const regularFields = (
    <>
      <FieldRow>
        <MoneyField label="Regular charge" value={f.regular} onChange={(v) => (clear(), set('regular')(v))} error={error?.field === 'regular' ? error.text : undefined} placeholder="27.50" hint="Leave blank for a one-off price." />
        <Field label="Paid every">
          <SegmentedControl
            value={f.regularPeriod}
            onChange={set('regularPeriod')}
            options={[
              { value: 'month', label: 'Month' },
              { value: 'year', label: 'Year' },
            ]}
          />
        </Field>
      </FieldRow>
      <NumberField label="Contract length" suffix="months" inputMode="numeric" value={f.termMonths} onChange={(v) => (clear(), set('termMonths')(v))} error={error?.field === 'term' ? error.text : undefined} placeholder="24" hint="Without one, the first year is used for the total." />
    </>
  );
  const validField = <DateField label="Price stands until" value={f.validUntil} onChange={set('validUntil')} hint="You get a reminder a few days before it runs out." />;
  const showRegular = regularJob || Boolean(quote && (quote.regular !== null || quote.termMonths !== null));
  const showValid = Boolean(project.jobKind || quote?.validUntil);
  return (
    <Modal open={Boolean(target)} onClose={onClose} title={quote ? `Quote from ${quote.from || 'someone'}` : 'Add a quote'} footer={<SheetFooter formId="house-quote-form" saving={busy} onCancel={onClose} onDelete={quote ? () => void remove() : undefined} />}>
      <form id="house-quote-form" className="house-form" onSubmit={(e) => void submit(e)}>
        {contacts.length > 0 && (
          <SelectField label="Who from?" value={f.contactId} onChange={set('contactId')} options={[{ value: '', label: 'Someone not in Contacts' }, ...contacts.map((c) => ({ value: c.id, label: c.trade ? `${c.name} (${c.trade})` : c.name }))]} />
        )}
        {!f.contactId && <TextField label={contacts.length ? 'Their name' : 'Who from?'} value={f.from} onChange={set('from')} placeholder={project.jobKind ? quoteJobMeta(project.jobKind).label : 'Avon Bathrooms'} maxLength={80} autoFocus={!quote} />}
        <FieldRow>
          <MoneyField
            label={regularJob ? 'Set-up or up-front cost' : 'How much?'}
            value={f.amount}
            onChange={(v) => (clear(), set('amount')(v))}
            error={error?.field === 'amount' ? error.text : undefined}
            placeholder={regularJob ? '0' : '5,200'}
            hint={project.jobKind && !regularJob ? 'The whole price, including VAT and fees.' : undefined}
          />
          <DateField label="Quoted on" value={f.date} onChange={set('date')} />
        </FieldRow>
        {showRegular && regularFields}
        {showValid && validField}
        {(!showRegular || !showValid) && (
          <MoreDetails label={showValid ? 'A regular charge or contract length' : 'A regular charge, contract length or expiry date'}>
            {!showRegular && regularFields}
            {!showValid && validField}
          </MoreDetails>
        )}
        <NotesField value={f.notes} onChange={set('notes')} rows={2} placeholder="What it includes, when they could start, anything left out…" />
        <Switch checked={f.accepted} onChange={set('accepted')} label="We have gone with this one" description="Accepted quotes count as the plan for what it will cost." />
      </form>
      {quote && <Attachments ownerType="house.quote" ownerId={quote.id} title="The quote itself" labels={['Quote']} compact emptyHint="Attach the PDF or a photo of the quote." />}
    </Modal>
  );
}

/** The quotes side by side: one column each, with the total over the contract and a way to choose. */
function Comparison({ project, onOpen }: { project: HouseProject; onOpen: (q: HouseProjectQuote) => void }) {
  const { run, busy } = useAct();
  const c = project.comparison;
  const quotes = project.quotes;
  if (!c || quotes.length < 2) return null;
  const anyRegular = quotes.some((q) => q.regular !== null);
  const anyTerm = quotes.some((q) => q.termMonths !== null);
  const anyValid = quotes.some((q) => q.validUntil);
  const choose = (q: HouseProjectQuote) => void run(() => houseApi.chooseQuote(project.id, q.id), `Going with ${q.from || 'this quote'}`);
  const row = (label: string, cell: (q: HouseProjectQuote) => ReactNode) => (
    <tr>
      <th scope="row">{label}</th>
      {quotes.map((q) => (
        <td key={q.id} className={clsx(q.id === c.chosenId && 'is-chosen')}>
          {cell(q)}
        </td>
      ))}
    </tr>
  );
  return (
    <div className="house-compare">
      <div className="house-compare__scroll" tabIndex={0} role="region" aria-label="Quotes side by side">
        <table className="house-compare__table">
          <thead>
            <tr>
              <td />
              {quotes.map((q) => (
                <th key={q.id} scope="col" className={clsx(q.id === c.chosenId && 'is-chosen')}>
                  <button type="button" className="house-compare__who" onClick={() => onOpen(q)}>
                    {q.from || 'Quote'}
                  </button>
                  <span className="house-compare__marks">
                    {q.id === c.chosenId && <Pill tone="good">Chosen</Pill>}
                    {q.id === c.cheapestId && <Pill tone="accent">Cheapest</Pill>}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {row(anyRegular ? 'Up front' : 'Price', (q) => <span className="tabular">{money(q.amount)}</span>)}
            {anyRegular && row('Regular charge', (q) => (q.regular !== null ? <span className="tabular">{perPeriod(q.regular, q.regularPeriod)}</span> : <span className="muted">None</span>))}
            {anyTerm && row('Contract', (q) => (q.termMonths ? termText(q.termMonths) : <span className="muted">Not said</span>))}
            {anyRegular &&
              row('Over the contract', (q) => (
                <span className="tabular">
                  {money(q.termTotal)}
                  {q.termAssumed && <span className="muted"> (first year)</span>}
                </span>
              ))}
            {c.basis === 'monthly' && row('A month on average', (q) => (q.averageMonthly !== null ? <strong className="tabular">{money(q.averageMonthly)}</strong> : <span className="muted">—</span>))}
            {anyValid && row('Price stands until', (q) => (q.validUntil ? <span className={clsx(daysUntil(q.validUntil) < 0 && 'house-bad')}>{shortDate(q.validUntil)}</span> : <span className="muted">Not said</span>))}
            <tr>
              <th scope="row">
                <span className="sr-only">Choose</span>
              </th>
              {quotes.map((q) => (
                <td key={q.id} className={clsx(q.id === c.chosenId && 'is-chosen')}>
                  {q.id === c.chosenId ? (
                    <span className="house-good">Going with this one</span>
                  ) : (
                    <Button onClick={() => choose(q)} disabled={busy}>
                      Choose this one
                    </Button>
                  )}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      <p className="house-help">
        {c.note}
        {c.spread !== null && c.spread > 0 && !c.chosenId && ` The dearest is ${c.basis === 'monthly' ? `${money(c.spread)} a month` : money(c.spread)} more than the cheapest.`}
      </p>
    </div>
  );
}

function SpendSheet({ project, open, onClose }: { project: HouseProject; open: boolean; onClose: () => void }) {
  const today = useToday();
  const { run, busy } = useAct();
  const [f, set, setAll] = useFields({ amount: '', description: '', date: today });
  const [error, setError] = useState('');
  useEffect(() => {
    if (open) setAll({ amount: '', description: '', date: today });
    setError('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const amount = toNumber(f.amount);
    if (!amount) return setError('Enter the amount, like 349.99');
    if (await run(() => houseApi.addSpend(project.id, { amount, description: f.description.trim(), date: f.date || today }), 'Added')) onClose();
  };
  return (
    <Modal open={open} onClose={onClose} title="Add spending" footer={<SheetFooter formId="house-spend-form" saving={busy} saveLabel="Add" onCancel={onClose} />}>
      <form id="house-spend-form" className="house-form" onSubmit={(e) => void submit(e)}>
        <FieldRow>
          <MoneyField label="How much?" value={f.amount} onChange={(v) => (setError(''), set('amount')(v))} error={error} placeholder="349.99" autoFocus />
          <DateField label="When?" value={f.date} onChange={set('date')} max={today} />
        </FieldRow>
        <TextField label="What for?" value={f.description} onChange={set('description')} placeholder="Tiles" maxLength={200} />
      </form>
    </Modal>
  );
}

function Tasks({ project }: { project: HouseProject }) {
  const qc = useQueryClient();
  const { run } = useAct();
  const [adding, setAdding] = useState('');
  const tick = (taskId: string, done: boolean) => {
    // Tick straight away; the server catches up.
    qc.setQueryData<HouseProject>(['house', 'projects', project.id], (old) => (old ? { ...old, tasks: old.tasks.map((t) => (t.id === taskId ? { ...t, done } : t)) } : old));
    void run(() => houseApi.updateTask(project.id, taskId, { done }));
  };
  const add = (e: FormEvent) => {
    e.preventDefault();
    const title = adding.trim();
    if (!title) return;
    setAdding('');
    void run(() => houseApi.addTask(project.id, title));
  };
  const done = project.tasks.filter((t) => t.done).length;
  return (
    <section className="house-section" aria-label="To do">
      <SectionTitle action={project.tasks.length > 0 && <span className="muted tabular">{done} of {project.tasks.length} done</span>}>To do</SectionTitle>
      {project.tasks.length > 0 && (
        <ul className="house-checks">
          {project.tasks.map((t) => (
            <li key={t.id} className={clsx('house-check', t.done && 'is-done')}>
              <Checkbox checked={t.done} onChange={(v) => tick(t.id, v)} label={<span className="house-check__title">{t.title}</span>} />
              <IconButton label={`Remove "${t.title}"`} size="sm" onClick={() => void run(() => houseApi.deleteTask(project.id, t.id))}>
                <X size={16} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      <form className="house-inline-add" onSubmit={add}>
        <TextInput value={adding} onChange={(e) => setAdding(e.target.value)} placeholder={project.tasks.length ? 'Add another…' : 'First thing to do — get three quotes?'} aria-label="Add a task" maxLength={200} />
        <Button type="submit" icon={<Plus size={18} />} disabled={!adding.trim()}>
          Add
        </Button>
      </form>
    </section>
  );
}

function Notes({ project }: { project: HouseProject }) {
  const { run } = useAct();
  const [value, setValue] = useState(project.notes);
  useEffect(() => setValue(project.notes), [project.id, project.notes]);
  const save = () => {
    if (value.trim() !== project.notes) void run(() => houseApi.updateProject(project.id, { notes: value.trim() }), 'Notes saved');
  };
  return (
    <section className="house-section" aria-label="Notes">
      <SectionTitle>Notes</SectionTitle>
      <TextArea value={value} onChange={(e) => setValue(e.target.value)} onBlur={save} rows={4} placeholder="Measurements, paint colours, decisions made, things to chase…" aria-label="Project notes" maxLength={4000} />
    </section>
  );
}

/** /house/projects/:id — one project's plan, money and paperwork. */
export function ProjectPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const query = useProject(id);
  const contacts = useContacts().data ?? [];
  const { run } = useAct();
  const [editing, setEditing] = useState(false);
  const [quoteSheet, setQuoteSheet] = useState<{ quote?: HouseProjectQuote } | null>(null);
  const [spendOpen, setSpendOpen] = useState(false);
  const p = query.data;
  const back = p?.moveId ? { to: '/house/moving', label: 'Moving house' } : { to: '/house/projects', label: 'All projects' };

  if (!p) {
    return (
      <HousePage title="Project" back={back}>
        {query.isPending ? <LoadingBlock label="Loading the project…" /> : <LoadError what="this project" error={query.error} onRetry={() => void query.refetch()} />}
      </HousePage>
    );
  }

  const over = p.remaining !== null && p.remaining < 0;
  const openQuote = quoteSheet?.quote ? (p.quotes.find((q) => q.id === quoteSheet.quote!.id) ?? quoteSheet.quote) : undefined;

  return (
    <HousePage
      title={p.name}
      subtitle={[p.room, p.startDate && `starts ${shortDate(p.startDate)}`, p.targetDate && `aiming for ${shortDate(p.targetDate)}`].filter(Boolean).join(' · ') || undefined}
      back={back}
      actions={
        <Button icon={<Pencil size={16} />} onClick={() => setEditing(true)}>
          Edit
        </Button>
      }
    >
      <div className="house-chips" role="group" aria-label="How far along">
        {PROJECT_STATUSES.map((s) => (
          <Chip key={s.value} selected={p.status === s.value} icon={p.status === s.value ? <Check size={14} /> : undefined} onClick={() => p.status !== s.value && void run(() => houseApi.updateProject(p.id, { status: s.value }))}>
            {s.label}
          </Chip>
        ))}
      </div>

      {p.description && <p className="house-description">{p.description}</p>}

      {(!p.jobKind || p.budget !== null || p.spent > 0) && (
      <Card className="house-budget">
        <div className="house-stats house-stats--inner">
          <Stat label="Budget" value={p.budget !== null ? pounds(p.budget) : '—'} note={p.budget === null ? 'Tap Edit to set one' : undefined} />
          <Stat label="Spent so far" value={money(p.spent)} note={p.quoted > 0 ? `${pounds(p.quoted)} agreed in quotes` : undefined} />
          <Stat label={over ? 'Over budget by' : 'Left'} value={p.remaining !== null ? money(Math.abs(p.remaining)) : '—'} tone={over ? 'danger' : undefined} note={p.targetDate && p.status !== 'done' ? `Target ${inDays(daysUntil(p.targetDate))}` : undefined} />
        </div>
        {p.budget !== null && <Progress value={p.spent} max={p.budget} label="Budget spent" />}
      </Card>
      )}

      {!p.jobKind && <Tasks project={p} />}

      <section className="house-section" aria-label="Quotes">
        <SectionTitle
          action={
            <Button size="sm" icon={<Plus size={16} />} onClick={() => setQuoteSheet({})}>
              Add a quote
            </Button>
          }
        >
          Quotes
        </SectionTitle>
        <Comparison project={p} onOpen={(quote) => setQuoteSheet({ quote })} />
        {p.quotes.length === 0 ? (
          <p className="house-help">No quotes yet. Three is the usual advice for anything sizeable — add each one here to compare them side by side.</p>
        ) : (
          <ul className="house-log">
            {p.quotes.map((q) => (
              <li key={q.id}>
                <button type="button" className="house-log__button" onClick={() => setQuoteSheet({ quote: q })}>
                  <span className="house-log__main">
                    <strong>{q.from || 'Quote'}</strong>
                    <span className="muted">{[q.regular !== null ? `${q.amount > 0 ? `${money(q.amount)} then ` : ''}${perPeriod(q.regular, q.regularPeriod)}` : null, q.termMonths ? termText(q.termMonths) : null, q.date && shortDate(q.date), q.notes].filter(Boolean).join(' · ')}</span>
                  </span>
                  {q.accepted && <Pill tone="good">{p.jobKind ? 'Chosen' : 'Accepted'}</Pill>}
                  <AttachmentCount ownerType="house.quote" ownerId={q.id} />
                  <span className="tabular">{money(q.regular !== null ? q.termTotal : q.amount)}</span>
                  <ChevronRight size={16} aria-hidden className="house-chevron" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {p.jobKind && <Tasks project={p} />}

      <section className="house-section" aria-label="Spending">
        <SectionTitle
          action={
            <Button size="sm" icon={<Plus size={16} />} onClick={() => setSpendOpen(true)}>
              Add spending
            </Button>
          }
        >
          Spending
        </SectionTitle>
        {p.spending.length === 0 ? (
          <p className="house-help">Nothing spent yet. Add deposits, materials and invoices as they come, and Homewick keeps the running total against your budget.</p>
        ) : (
          <ul className="house-log">
            {p.spending.map((s) => (
              <li key={s.id}>
                <span className="house-log__main">
                  <strong>{s.description || 'Spending'}</strong>
                  <span className="muted">{shortDate(s.date)}</span>
                </span>
                <span className="tabular">{money(s.amount)}</span>
                <IconButton label={`Remove ${s.description || 'this spending'}`} size="sm" onClick={() => void (async () => { if (await confirmDialog({ title: 'Remove this spending?', body: `${money(s.amount)}${s.description ? ` — ${s.description}` : ''}`, confirmLabel: 'Remove', danger: true })) await run(() => houseApi.deleteSpend(p.id, s.id), 'Removed'); })()}>
                  <Trash2 size={16} />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Attachments ownerType="house.project" ownerId={p.id} title="Photos and documents" labels={['Before', 'After', 'Plan', 'Invoice']} emptyHint="Take a “before” photo now — you will be glad of it." />

      <Notes project={p} />

      <ProjectSheet target={editing ? { project: p } : null} onClose={() => setEditing(false)} onDeleted={() => navigate('/house/projects', { replace: true })} />
      <QuoteSheet project={p} target={quoteSheet ? { quote: openQuote } : null} contacts={contacts} onClose={() => setQuoteSheet(null)} />
      <SpendSheet project={p} open={spendOpen} onClose={() => setSpendOpen(false)} />
    </HousePage>
  );
}
