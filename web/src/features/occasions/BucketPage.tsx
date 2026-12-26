import { useEffect, useMemo, useState, type FormEvent } from 'react';
import clsx from 'clsx';
import { Check, Heart, Pencil, Plus, Trash2, Undo2 } from 'lucide-react';
import type { BucketCategory, BucketListInput, BucketListItem, BucketSeason, ID } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap } from '../../lib/hooks';
import { Avatar, AvatarStack, Button, Card, EmptyState, Field, IconButton, LoadingBlock, MemberPicker, Modal, Page, SegmentedControl, Select, TextArea, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { PlusBadge, PlusButton, PlusLock } from '../../lib/licence';
import { Attachments } from '../attachments/Attachments';
import { useBucket, useBucketDone, useDeleteBucket, useSaveBucket, useVoteBucket } from './api';
import { BUCKET_CATEGORIES, SEASONS, bucketCategory, bucketTarget, fullDate, isDate, useToday } from './format';
import { Choice, FormError, Group, LoadError, Tabs } from './parts';
import { readFailed } from '../../lib/api';

type BucketTarget = { item?: BucketListItem } | null;
type When = 'none' | 'season' | 'date';

function BucketEditor({ target, onClose }: { target: BucketTarget; onClose: () => void }) {
  const { me, isAdult } = useAuth();
  const editing = target?.item;
  const save = useSaveBucket();
  const remove = useDeleteBucket();
  const thisYear = new Date().getFullYear();
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<BucketCategory>('adventure');
  const [when, setWhen] = useState<When>('none');
  const [season, setSeason] = useState<BucketSeason>('summer');
  const [year, setYear] = useState(String(thisYear));
  const [date, setDate] = useState('');
  const [notes, setNotes] = useState('');
  const [suggestedBy, setSuggestedBy] = useState<ID | null>(null);
  const [error, setError] = useState<string | null>(null);
  const open = target !== null;

  useEffect(() => {
    if (!open) return;
    setError(null);
    setTitle(editing?.title ?? '');
    setCategory(editing?.category ?? 'adventure');
    setWhen(editing?.targetDate ? 'date' : editing?.targetSeason ? 'season' : 'none');
    setSeason(editing?.targetSeason ?? 'summer');
    setYear(String(editing?.targetYear ?? new Date().getFullYear()));
    setDate(editing?.targetDate ?? '');
    setNotes(editing?.notes ?? '');
    setSuggestedBy(editing ? editing.suggestedBy : (me?.id ?? null));
  }, [open, editing, me?.id]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return setError('Say what you would like to do.');
    if (when === 'date' && !isDate(date)) return setError('Pick the date to aim for.');
    const input: BucketListInput = {
      title: title.trim(),
      category,
      notes: notes.trim(),
      targetDate: when === 'date' ? date : null,
      targetSeason: when === 'season' ? season : null,
      targetYear: when === 'season' ? Number(year) : null,
      ...(isAdult ? { suggestedBy } : {}),
    };
    save.mutate({ id: editing?.id, input }, { onSuccess: () => { toast(editing ? 'Saved' : 'On the bucket list', 'success'); onClose(); }, onError: toastError });
  };
  const del = async () => {
    if (!editing) return;
    if (!(await confirmDialog({ title: `Take “${editing.title}” off the list?`, body: 'You can put it back from Recently deleted. Any photos still take up storage until it is deleted for good there.', confirmLabel: 'Remove', danger: true }))) return;
    remove.mutate(editing.id, { onSuccess: () => { toast('Removed'); onClose(); }, onError: toastError });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? 'Edit bucket-list idea' : 'Add to the bucket list'}
      footer={
        <>
          {editing && (
            <Button variant="ghost" icon={<Trash2 size={18} />} onClick={del} className="occ-footer-left">
              Remove
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <PlusButton feature="occasions.manage" variant="primary" type="submit" form="occ-bucket-form" loading={save.isPending}>
            {editing ? 'Save' : 'Add'}
          </PlusButton>
        </>
      }
    >
      <form id="occ-bucket-form" className="occ-form" onSubmit={submit}>
        <Field label="What shall we do?">
          <TextInput value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Sleep under the stars" maxLength={120} autoFocus={!editing} />
        </Field>
        <Group label="What sort of thing?">
          <div className="occ-chips">
            {BUCKET_CATEGORIES.map((c) => (
              <button key={c.value} type="button" aria-pressed={category === c.value} className={clsx('occ-choice', category === c.value && 'is-selected')} onClick={() => setCategory(c.value)}>
                <span aria-hidden>{c.emoji}</span> {c.label}
              </button>
            ))}
          </div>
        </Group>
        <Group label="When?">
          <Choice size="sm" value={when} onChange={setWhen} options={[{ value: 'none', label: 'One day' }, { value: 'season', label: 'A season' }, { value: 'date', label: 'A date' }]} />
        </Group>
        {when === 'season' && (
          <div className="occ-form__row">
            <Field label="Season">
              <Select value={season} onChange={(e) => setSeason(e.target.value as BucketSeason)}>
                {SEASONS.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.emoji} {s.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Year">
              <Select value={year} onChange={(e) => setYear(e.target.value)}>
                {[0, 1, 2, 3, 4].map((n) => (
                  <option key={n} value={thisYear + n}>
                    {thisYear + n}
                  </option>
                ))}
                {Number(year) < thisYear && <option value={year}>{year}</option>}
              </Select>
            </Field>
          </div>
        )}
        {when === 'date' && (
          <Field label="Aim for" hint={isAdult ? undefined : 'A grown-up will agree the date.'}>
            <TextInput type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        )}
        <Field label="Notes">
          <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Where, what we would need…" maxLength={1000} />
        </Field>
        {isAdult && (
          <Group label="Whose idea was it?">
            <MemberPicker value={suggestedBy} onChange={setSuggestedBy} />
          </Group>
        )}
        <FormError message={error} />
      </form>
    </Modal>
  );
}

/** "We did it!" — when, and a line about how it went. Photos are added on the card afterwards. */
export function DoneSheet({ item, onClose, onDone }: { item: BucketListItem | null; onClose: () => void; onDone: () => void }) {
  const today = useToday();
  const done = useBucketDone();
  const [date, setDate] = useState(today);
  const [notes, setNotes] = useState('');
  const open = item !== null;
  useEffect(() => {
    if (!open) return;
    setDate(today);
    // Ticked off before and put back on the list: the line about how it went is there to keep or change.
    setNotes(item?.doneNotes ?? '');
    // Filled in as the sheet opens, never over what is being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, today]);
  const valid = isDate(date) && date <= today;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!item || !valid) return;
    done.mutate({ id: item.id, done: true, date, notes: notes.trim() }, { onSuccess: () => { toast(`“${item.title}” done!`, 'success'); onClose(); onDone(); }, onError: toastError });
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      title="We did it!"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <PlusButton feature="occasions.manage" variant="primary" type="submit" form="occ-done-form" loading={done.isPending} disabled={!valid}>
            Mark as done
          </PlusButton>
        </>
      }
    >
      <form id="occ-done-form" className="occ-form" onSubmit={submit}>
        <p>
          <strong>{item?.title}</strong>
        </p>
        <Field label="When?" error={!valid ? 'Pick a day that has already happened.' : undefined}>
          <TextInput type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="How was it?" hint="Optional">
          <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Freezing, hilarious, would do again" maxLength={1000} />
        </Field>
      </form>
    </Modal>
  );
}

function TodoCard({ item, onEdit, onDone }: { item: BucketListItem; onEdit: () => void; onDone: () => void }) {
  const { me, isAdult } = useAuth();
  const members = useMemberMap();
  const vote = useVoteBucket(me?.id ?? null);
  const save = useSaveBucket();
  const cat = bucketCategory(item.category);
  // A date a child picked reminds only the grown-ups until one of them agrees it.
  const waiting = item.targetDate !== null && !item.targetConfirmed;
  const agree = () => save.mutate({ id: item.id, input: { targetDate: item.targetDate } }, { onSuccess: () => toast('Date agreed', 'success'), onError: toastError });
  const by = item.suggestedBy ? members.get(item.suggestedBy) : null;
  const target = bucketTarget(item);
  const canEdit = isAdult || item.suggestedBy === me?.id;
  return (
    <Card className="occ-bucket">
      <div className="occ-bucket__top">
        <span className="occ-icon occ-icon--md" aria-hidden>
          {cat.emoji}
        </span>
        <div className="occ-bucket__text">
          <h3>{item.title}</h3>
          <span className="occ-bucket__meta">
            {cat.label}
            {target && ` · ${target}`}
            {waiting && ' · date to be agreed'}
          </span>
        </div>
        {canEdit && (
          <IconButton label={`Edit ${item.title}`} onClick={onEdit}>
            <Pencil size={18} />
          </IconButton>
        )}
      </div>
      {item.notes && <p className="occ-bucket__notes">{item.notes}</p>}
      <div className="occ-bucket__foot">
        <button
          type="button"
          className={clsx('occ-heart', item.votedByMe && 'is-on')}
          aria-pressed={item.votedByMe}
          aria-label={item.votedByMe ? `Take your heart off ${item.title}` : `Give ${item.title} a heart`}
          onClick={() => vote.mutate({ id: item.id, on: !item.votedByMe }, { onError: toastError })}
        >
          <Heart size={20} fill={item.votedByMe ? 'currentColor' : 'none'} aria-hidden />
          <span>{item.votes.length}</span>
        </button>
        <AvatarStack memberIds={item.votes} size={24} max={5} />
        {by && (
          <span className="occ-bucket__by">
            <Avatar member={by} size={20} /> {by.id === me?.id ? 'Your idea' : `${by.name}’s idea`}
          </span>
        )}
        {isAdult && waiting && (
          <Button size="sm" variant="secondary" onClick={agree} disabled={save.isPending}>
            Agree the date
          </Button>
        )}
        {canEdit && (
          <PlusButton feature="occasions.manage" size="sm" icon={<Check size={16} />} onClick={onDone} className="occ-bucket__done">
            We did it
          </PlusButton>
        )}
      </div>
    </Card>
  );
}

function DoneCard({ item, onEdit }: { item: BucketListItem; onEdit: () => void }) {
  const { me, isAdult } = useAuth();
  const undo = useBucketDone();
  const cat = bucketCategory(item.category);
  const canEdit = isAdult || item.suggestedBy === me?.id;
  const notDone = async () => {
    if (!(await confirmDialog({ title: 'Not done after all?', body: `“${item.title}” goes back on the list. Photos are kept.`, confirmLabel: 'Put it back' }))) return;
    undo.mutate({ id: item.id, done: false }, { onSuccess: () => toast('Back on the list'), onError: toastError });
  };
  return (
    <Card className="occ-done">
      <div className="occ-bucket__top">
        <span className="occ-icon occ-icon--md occ-icon--done" aria-hidden>
          {cat.emoji}
        </span>
        <div className="occ-bucket__text">
          <h3>{item.title}</h3>
          <span className="occ-bucket__meta">Done {item.doneOn && fullDate(item.doneOn)}</span>
        </div>
        {canEdit && (
          <IconButton label={`Put ${item.title} back on the list`} onClick={notDone}>
            <Undo2 size={18} />
          </IconButton>
        )}
        {canEdit && (
          <IconButton label={`Edit ${item.title}`} onClick={onEdit}>
            <Pencil size={18} />
          </IconButton>
        )}
      </div>
      {item.doneNotes && <p className="occ-bucket__notes">“{item.doneNotes}”</p>}
      <Attachments ownerType="occasions.bucket" ownerId={item.id} childrenMayChange={!isAdult && item.suggestedBy === me?.id} title="Photos" accept="image/*" compact emptyHint="No photos yet." />
    </Card>
  );
}

/** /occasions/bucket — things the family wants to do together, and the wall of what has been done. */
export function BucketPage() {
  const query = useBucket();
  const [tab, setTab] = useState<'todo' | 'done'>('todo');
  const [editor, setEditor] = useState<BucketTarget>(null);
  const [finishing, setFinishing] = useState<BucketListItem | null>(null);

  const todo = useMemo(() => (query.data ?? []).filter((b) => b.doneOn === null), [query.data]);
  const done = useMemo(() => (query.data ?? []).filter((b) => b.doneOn !== null), [query.data]);

  return (
    <Page
      title="Occasions"
      className="occ"
      actions={
        <PlusLock feature="occasions.manage">
          {(locked) => (
            <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditor({})} disabled={locked}>
              Add an idea {locked && <PlusBadge />}
            </Button>
          )}
        </PlusLock>
      }
    >
      <Tabs />
      <SegmentedControl value={tab} onChange={setTab} options={[{ value: 'todo', label: `To do${todo.length ? ` (${todo.length})` : ''}` }, { value: 'done', label: `Done${done.length ? ` (${done.length})` : ''}` }]} />
      {query.isPending ? (
        <LoadingBlock label="Unrolling the list…" />
      ) : readFailed(query) ? (
        <LoadError what="the bucket list" onRetry={() => void query.refetch()} />
      ) : tab === 'todo' ? (
        todo.length === 0 ? (
          <EmptyState
            icon="⭐"
            title={done.length ? 'Everything is ticked off' : 'The bucket list is empty'}
            action={
              <PlusLock feature="occasions.manage">
                {(locked) => (
                  <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditor({})} disabled={locked}>
                    Add the first idea {locked && <PlusBadge />}
                  </Button>
                )}
              </PlusLock>
            }
          />
        ) : (
          <div className="occ-bucket-grid">
            {todo.map((b) => (
              <TodoCard key={b.id} item={b} onEdit={() => setEditor({ item: b })} onDone={() => setFinishing(b)} />
            ))}
          </div>
        )
      ) : done.length === 0 ? (
        <EmptyState icon="🏆" title="Nothing done yet" />
      ) : (
        <div className="occ-bucket-grid">
          {done.map((b) => (
            <DoneCard key={b.id} item={b} onEdit={() => setEditor({ item: b })} />
          ))}
        </div>
      )}
      <BucketEditor target={editor} onClose={() => setEditor(null)} />
      <DoneSheet item={finishing} onClose={() => setFinishing(null)} onDone={() => setTab('done')} />
    </Page>
  );
}
