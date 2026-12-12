import { useEffect, useMemo, useState, type FormEvent } from 'react';
import clsx from 'clsx';
import { format, parseISO } from 'date-fns';
import { CalendarCheck, CalendarPlus, Check, ExternalLink, Pencil, Plus, Trash2, X } from 'lucide-react';
import type { DateIdea, DateSlot, ID } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useMembers, useTimeFormatter } from '../../lib/hooks';
import { Button, Card, EmptyState, Field, IconButton, LoadingBlock, Modal, Page, SectionTitle, TextArea, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { PlusBadge, PlusLock } from '../../lib/licence';
import { useAddToCalendar, useDateIdeaDone, useDateIdeas, useDateNights, useDeleteDateIdea, useIdeaOffCalendar, useIdeaToCalendar, useSaveDateIdea } from './api';
import { fullDate, parseMoney, pounds, useToday } from './format';
import { Choice, FormError, Group, LoadError, MemberChips, MoneyInput, Pill, Tabs } from './parts';

type IdeaTarget = { idea?: DateIdea } | null;

/** "On the calendar for Wed 9 Dec" */
const onCalendarLine = (idea: Pick<DateIdea, 'calendarDate'>): string | null => (idea.calendarDate ? `On the calendar for ${format(parseISO(idea.calendarDate), 'EEE d MMM')}` : null);

const costLine = (idea: DateIdea): string | null => (idea.roughCost === null ? null : idea.roughCost === 0 ? 'Free' : `About ${pounds(idea.roughCost)}`);

function IdeaEditor({ target, onClose }: { target: IdeaTarget; onClose: () => void }) {
  const editing = target?.idea;
  const save = useSaveDateIdea();
  const remove = useDeleteDateIdea();
  const [title, setTitle] = useState('');
  const [setting, setSetting] = useState<'home' | 'out'>('out');
  const [suits, setSuits] = useState<'evening' | 'day' | 'either'>('either');
  const [cost, setCost] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const open = target !== null;

  useEffect(() => {
    if (!open) return;
    setError(null);
    setTitle(editing?.title ?? '');
    setSetting(editing?.setting ?? 'out');
    setSuits(editing?.suits ?? 'either');
    setCost(editing?.roughCost !== null && editing?.roughCost !== undefined ? String(editing.roughCost) : '');
    setNotes(editing?.notes ?? '');
  }, [open, editing]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return setError('Give the idea a name.');
    const amount = parseMoney(cost);
    if (amount === undefined) return setError('The cost should be a number, like 40.');
    save.mutate(
      { id: editing?.id, input: { title: title.trim(), setting, suits, roughCost: amount, notes: notes.trim() } },
      { onSuccess: () => { toast(editing ? 'Saved' : 'Idea added', 'success'); onClose(); }, onError: toastError },
    );
  };
  const del = async () => {
    if (!editing) return;
    if (!(await confirmDialog({ title: `Delete “${editing.title}”?`, confirmLabel: 'Delete', danger: true }))) return;
    remove.mutate(editing.id, { onSuccess: () => { toast('Deleted'); onClose(); }, onError: toastError });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? 'Edit date idea' : 'Add a date idea'}
      footer={
        <>
          {editing && (
            <Button variant="ghost" icon={<Trash2 size={18} />} onClick={del} className="occ-footer-left">
              Delete
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="occ-idea-form" loading={save.isPending}>
            {editing ? 'Save' : 'Add'}
          </Button>
        </>
      }
    >
      <form id="occ-idea-form" className="occ-form" onSubmit={submit}>
        <Field label="What would you do?">
          <TextInput value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Tapas and a film" maxLength={120} autoFocus={!editing} />
        </Field>
        <Group label="Where?">
          <Choice value={setting} onChange={setSetting} options={[{ value: 'out', label: 'Going out' }, { value: 'home', label: 'At home' }]} />
        </Group>
        <Group label="When does it work?">
          <Choice size="sm" value={suits} onChange={setSuits} options={[{ value: 'either', label: 'Any time' }, { value: 'evening', label: 'Evenings' }, { value: 'day', label: 'Daytime' }]} />
        </Group>
        <Field label="Roughly how much?" hint="For the two of you together. 0 for free.">
          <MoneyInput value={cost} onChange={setCost} placeholder="" />
        </Field>
        <Field label="Notes">
          <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Book ahead, needs a babysitter…" maxLength={1000} />
        </Field>
        <FormError message={error} />
      </form>
    </Modal>
  );
}

/** How many free times to show before "Show more". */
const FIRST_SLOTS = 4;

function SlotCard({ slot, memberIds, ideas }: { slot: DateSlot; memberIds: ID[]; ideas: Map<ID, DateIdea> }) {
  const fmt = useTimeFormatter();
  const add = useAddToCalendar();
  const put = useIdeaToCalendar();
  const [added, setAdded] = useState<string | null>(null);
  const day = parseISO(slot.date);
  const when = `${fmt(slot.start)}–${fmt(slot.end)}`;
  const busy = add.isPending || put.isPending;
  const booked = (key: string, title: string) => {
    setAdded(key);
    toast(`“${title}” is in the calendar for ${format(day, 'EEE d MMM')}`, 'success');
  };

  /** Something that is not one of your ideas: a plain calendar entry. */
  const book = (key: string, title: string, description: string, location = '') =>
    add.mutate({ title, start: slot.start, end: slot.end, allDay: false, memberIds, description, location }, { onSuccess: () => booked(key, title), onError: toastError });
  /** One of your ideas: the idea remembers its calendar entry (and moves it, if it was on another day). */
  const bookIdea = (idea: DateIdea) =>
    put.mutate({ id: idea.id, input: { date: slot.date, start: slot.start, end: slot.end, memberIds } }, { onSuccess: () => booked(idea.id, idea.title), onError: toastError });

  return (
    <Card className={clsx('occ-slot', added && 'occ-slot--added')}>
      <header className="occ-slot__head">
        <span className="occ-slot__date">
          <strong>{format(day, 'EEEE d MMMM')}</strong>
          <span className="muted">
            {slot.kind === 'evening' ? 'Evening free' : 'Daytime free'} · {when}
          </span>
        </span>
        <Pill tone={slot.kind === 'evening' ? 'info' : 'warning'}>{slot.kind === 'evening' ? '🌙 Evening' : '☀️ Day'}</Pill>
      </header>
      {slot.alsoThatDay.length > 0 && <p className="occ-slot__also muted">Also that day: {slot.alsoThatDay.join(', ')}</p>}
      <ul className="occ-slot__ideas">
        {slot.suggestions.map((s) => {
          if (s.kind === 'idea') {
            // The plan may be a little older than the list of ideas: use the freshest copy.
            const idea = ideas.get(s.idea.id) ?? s.idea;
            const here = idea.calendarDate === slot.date;
            return (
              <li key={`idea-${idea.id}`}>
                <span className="occ-slot__idea">
                  <span>{idea.setting === 'home' ? '🏡' : '🥂'} {idea.title}</span>
                  <span className="muted">{[onCalendarLine(idea), costLine(idea), idea.lastDone ? `last done ${format(parseISO(idea.lastDone), 'MMM yyyy')}` : 'not done yet'].filter(Boolean).join(' · ')}</span>
                </span>
                <Button size="sm" icon={added === idea.id || here ? <Check size={16} /> : <CalendarPlus size={16} />} disabled={busy || added !== null || here} onClick={() => bookIdea(idea)}>
                  {added === idea.id || here ? 'Added' : idea.calendarDate ? 'Move here' : 'Add to calendar'}
                </Button>
              </li>
            );
          }
          return (
            <li key={`event-${s.event.id}`}>
              <span className="occ-slot__idea">
                <span>
                  🎟️ {s.event.title}{' '}
                  <a href={s.event.url} target="_blank" rel="noopener noreferrer" aria-label={`Tickets for ${s.event.title} (new tab)`}>
                    <ExternalLink size={14} />
                  </a>
                </span>
                <span className="muted">{[`On nearby · ${s.event.venue}`, s.event.time, s.event.priceFrom !== null ? `from ${pounds(s.event.priceFrom)}` : null].filter(Boolean).join(' · ')}</span>
              </span>
              <Button size="sm" icon={added === s.event.id ? <Check size={16} /> : <CalendarPlus size={16} />} disabled={busy || added !== null} onClick={() => book(s.event.id, s.event.title, s.event.url, s.event.venue)}>
                {added === s.event.id ? 'Added' : 'Add to calendar'}
              </Button>
            </li>
          );
        })}
        <li>
          <span className="occ-slot__idea">
            <span>💫 {slot.suggestions.length ? 'Something else' : 'Keep it free for the two of you'}</span>
            <span className="muted">Pencil it in and decide later</span>
          </span>
          <Button size="sm" variant="ghost" icon={added === 'plain' ? <Check size={16} /> : <CalendarPlus size={16} />} disabled={busy || added !== null} onClick={() => book('plain', slot.kind === 'evening' ? 'Date night' : 'Day out together', '')}>
            {added === 'plain' ? 'Added' : 'Add to calendar'}
          </Button>
        </li>
      </ul>
    </Card>
  );
}

/** /occasions/dates — evenings when you are both free, and things to do with them. Adults only. */
export function DateNightsPage() {
  const { me } = useAuth();
  const members = useMembers();
  const today = useToday();
  const adults = useMemo(() => members.filter((m) => m.role !== 'child'), [members]);
  const [who, setWho] = useState<ID[] | null>(null);
  const [days, setDays] = useState<'14' | '28' | '56'>('28');
  const [editor, setEditor] = useState<IdeaTarget>(null);
  const [showAll, setShowAll] = useState(false);

  // Start with the couple when the household has exactly two grown-ups; otherwise just whoever is looking.
  const memberIds = who ?? (adults.length === 2 ? adults.map((m) => m.id) : me ? [me.id] : []);
  const plan = useDateNights(memberIds, Number(days));
  const ideas = useDateIdeas();
  const done = useDateIdeaDone();
  const off = useIdeaOffCalendar();
  const ideaMap = useMemo(() => new Map((ideas.data ?? []).map((i) => [i.id, i])), [ideas.data]);
  const takeOff = (idea: DateIdea) => off.mutate(idea.id, { onSuccess: () => toast(`“${idea.title}” is off the calendar`), onError: toastError });

  const markDone = (idea: DateIdea) => done.mutate({ id: idea.id, date: today }, { onSuccess: () => toast(`“${idea.title}” done — lovely`, 'success'), onError: toastError });

  return (
    <Page
      title="Occasions"
      subtitle="Time for the two of you"
      className="occ"
      actions={
        <PlusLock feature="occasions.dateNights">
          {(locked) => (
            <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditor({})} disabled={locked}>
              Date idea {locked && <PlusBadge />}
            </Button>
          )}
        </PlusLock>
      }
    >
      <Tabs />
      <Card className="occ-who">
        <Group label="Who is going?" hint={memberIds.length < 2 ? 'Pick at least two people to find when you are all free.' : undefined}>
          <MemberChips label="Who is going" value={memberIds} onChange={setWho} />
        </Group>
        <Group label="Look ahead">
          <Choice size="sm" value={days} onChange={setDays} options={[{ value: '14', label: '2 weeks' }, { value: '28', label: '4 weeks' }, { value: '56', label: '8 weeks' }]} />
        </Group>
      </Card>

      <section aria-label="When you are free">
        <SectionTitle>When you are all free</SectionTitle>
        {memberIds.length < 2 ? (
          <p className="muted occ-hint">Choose who is going above.</p>
        ) : plan.isPending ? (
          <LoadingBlock label="Checking everyone’s calendar…" />
        ) : plan.isError || !plan.data ? (
          <LoadError what="your free evenings" onRetry={() => void plan.refetch()} />
        ) : plan.data.slots.length === 0 ? (
          <EmptyState icon="🗓️" title="No free evenings in that time" body="Everyone is busy. Try looking further ahead — or move something." action={days !== '56' ? <Button onClick={() => setDays('56')}>Look 8 weeks ahead</Button> : undefined} />
        ) : (
          <>
            {!plan.data.calendarAvailable && <p className="occ-tip"><span aria-hidden>⚠️</span><span>Homewick could not read the calendar just now, so these are simply the next evenings — check them yourself.</span></p>}
            <div className="occ-slots">
              {(showAll ? plan.data.slots : plan.data.slots.slice(0, FIRST_SLOTS)).map((slot) => (
                <SlotCard key={`${slot.date}-${slot.kind}`} slot={slot} memberIds={memberIds} ideas={ideaMap} />
              ))}
            </div>
            {!showAll && plan.data.slots.length > FIRST_SLOTS && (
              <div className="occ-more">
                <Button variant="ghost" onClick={() => setShowAll(true)}>
                  Show {plan.data.slots.length - FIRST_SLOTS} more
                </Button>
              </div>
            )}
          </>
        )}
      </section>

      <section aria-label="Our date ideas">
        <SectionTitle>Our date ideas</SectionTitle>
        {ideas.isPending ? (
          <LoadingBlock />
        ) : ideas.isError ? (
          <LoadError what="your date ideas" onRetry={() => void ideas.refetch()} />
        ) : (ideas.data ?? []).length === 0 ? (
          <EmptyState
            icon="💡"
            title="No date ideas yet"
            body="Keep a list of things you would both enjoy: a walk and a pub lunch, a film at home, that restaurant."
            action={
              <PlusLock feature="occasions.dateNights">
                {(locked) => (
                  <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditor({})} disabled={locked}>
                    Add the first idea {locked && <PlusBadge />}
                  </Button>
                )}
              </PlusLock>
            }
          />
        ) : (
          <ul className="occ-list">
            {(ideas.data ?? []).map((idea) => (
              <li key={idea.id} className="occ-row occ-row--static">
                <span className="occ-icon occ-icon--md" aria-hidden>
                  {idea.setting === 'home' ? '🏡' : '🥂'}
                </span>
                <span className="occ-row__text">
                  <span className="occ-row__title">{idea.title}</span>
                  <span className="occ-row__meta">
                    {[idea.setting === 'home' ? 'At home' : 'Going out', costLine(idea), idea.lastDone ? `Last done ${fullDate(idea.lastDone)}${idea.timesDone > 1 ? ` · ${idea.timesDone} times` : ''}` : 'Not done yet'].filter(Boolean).join(' · ')}
                  </span>
                  {idea.notes && <span className="occ-row__gifts">{idea.notes}</span>}
                  {idea.calendarDate && (
                    <span className="occ-row__calendar">
                      <CalendarCheck size={14} aria-hidden /> {onCalendarLine(idea)}
                    </span>
                  )}
                </span>
                <span className="occ-row__actions">
                  {idea.calendarDate && (
                    <IconButton label={`Take ${idea.title} off the calendar`} onClick={() => takeOff(idea)} disabled={off.isPending}>
                      <X size={18} />
                    </IconButton>
                  )}
                  <Button size="sm" icon={<Check size={16} />} onClick={() => markDone(idea)} disabled={done.isPending || idea.lastDone === today}>
                    {idea.lastDone === today ? 'Done today' : 'Done'}
                  </Button>
                  <IconButton label={`Edit ${idea.title}`} onClick={() => setEditor({ idea })}>
                    <Pencil size={18} />
                  </IconButton>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <IdeaEditor target={editor} onClose={() => setEditor(null)} />
    </Page>
  );
}
