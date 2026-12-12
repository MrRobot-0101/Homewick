import { useState, type FormEvent } from 'react';
import clsx from 'clsx';
import { Lock, Pencil, Plus, Trash2, Users } from 'lucide-react';
import type { ID, OccasionNote, OccasionNoteVisibility, OccasionView } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap, useMembers } from '../../lib/hooks';
import { Avatar, Button, Field, IconButton, Modal, SectionTitle, Spinner, TextArea, confirmDialog, toast, toastError } from '../../ui';
import { PlusBadge, PlusLock } from '../../lib/licence';
import { useDeleteNote, useOccasionNotes, useSaveNote } from './api';
import { Choice, FormError } from './parts';

type Target = { note?: OccasionNote } | null;

const VISIBILITY: { value: OccasionNoteVisibility; label: string }[] = [
  { value: 'adults', label: 'Grown-ups' },
  { value: 'adults-except', label: 'All but…' },
  { value: 'everyone', label: 'Everyone' },
];

/** Who can read a note, in words. */
function useWhoSees() {
  const members = useMemberMap();
  return (n: OccasionNote): string => {
    if (n.visibility === 'everyone') return 'Everyone can see this';
    if (n.visibility === 'adults') return 'Grown-ups only';
    const names = n.aboutIds.map((id) => members.get(id)?.name).filter(Boolean);
    return names.length ? `Grown-ups, not ${names.join(' or ')}` : 'Grown-ups only';
  };
}

function NoteSheet({ occasionId, target, onClose }: { occasionId: ID; target: Target; onClose: () => void }) {
  const { me } = useAuth();
  const members = useMembers();
  const save = useSaveNote(occasionId);
  const editing = target?.note;
  const [seen, setSeen] = useState<Target>(null);
  const [text, setText] = useState('');
  const [visibility, setVisibility] = useState<OccasionNoteVisibility>('adults');
  const [aboutIds, setAboutIds] = useState<ID[]>([]);
  const [error, setError] = useState<string | null>(null);
  if (target !== seen) {
    setSeen(target);
    setText(editing?.text ?? '');
    setVisibility(editing?.visibility ?? 'adults');
    setAboutIds(editing?.aboutIds ?? []);
    setError(null);
  }
  // Only grown-ups read these notes, so only a grown-up (other than you) can be left out of one.
  const others = members.filter((m) => m.id !== me?.id && (m.role === 'admin' || m.role === 'adult'));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return setError('Write the note first.');
    if (visibility === 'adults-except' && aboutIds.length === 0) return setError('Choose who it is kept from.');
    save.mutate(
      { id: editing?.id, input: { text: text.trim(), visibility, aboutIds: visibility === 'adults-except' ? aboutIds : [] } },
      { onSuccess: () => { toast(editing ? 'Note saved' : 'Note added', 'success'); onClose(); }, onError: toastError },
    );
  };

  return (
    <Modal
      open={target !== null}
      onClose={onClose}
      size="sm"
      title={editing ? 'Change note' : 'Add a note'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="occ-note-form" loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="occ-note-form" onSubmit={submit} className="occ-form">
        <Field label="Note">
          <TextArea value={text} onChange={(e) => setText(e.target.value)} placeholder="Where the presents are hidden, what to cook, who is coming…" maxLength={1000} autoFocus />
        </Field>
        <Field label="Who can see it?" hint={visibility === 'everyone' ? 'Children too, and anyone it is about.' : visibility === 'adults' ? 'Not the children, and never the person this occasion is about.' : 'The grown-ups, except whoever you choose below.'}>
          <Choice options={VISIBILITY} value={visibility} onChange={setVisibility} />
        </Field>
        {visibility === 'adults-except' &&
          (others.length === 0 ? (
            <p className="muted occ-hint">There are no other grown-ups to keep it from.</p>
          ) : (
            <Field label="Keep it from">
              <div className="occ-chips">
                {others.map((m) => {
                  const on = aboutIds.includes(m.id);
                  return (
                    <button key={m.id} type="button" aria-pressed={on} className={clsx('occ-person', on && 'is-selected')} onClick={() => setAboutIds(on ? aboutIds.filter((x) => x !== m.id) : [...aboutIds, m.id])}>
                      <Avatar member={m} size={24} />
                      {m.name}
                    </button>
                  );
                })}
              </div>
            </Field>
          ))}
        <FormError message={error} />
      </form>
    </Modal>
  );
}

/** The notes on an occasion the viewer may read; grown-ups add, change and delete them and say who sees each. */
export function NotesSection({ occasion, aboutMe }: { occasion: OccasionView; aboutMe: boolean }) {
  const { isAdult, isDisplay } = useAuth();
  const query = useOccasionNotes(occasion.id, !isDisplay && !aboutMe);
  const remove = useDeleteNote();
  const whoSees = useWhoSees();
  const [target, setTarget] = useState<Target>(null);
  if (isDisplay || aboutMe) return null;

  const notes = query.data ?? [];
  // Children only read; with nothing to read there is nothing to show them.
  if (!isAdult && !query.isPending && !query.isError && notes.length === 0) return null;

  const del = async (n: OccasionNote) => {
    if (!(await confirmDialog({ title: 'Delete this note?', body: 'It can’t be got back.', confirmLabel: 'Delete', danger: true }))) return;
    remove.mutate(n.id, { onSuccess: () => toast('Note deleted', 'success'), onError: toastError });
  };

  return (
    <section className="occ-notes" aria-label="Notes">
      <SectionTitle
        action={
          isAdult ? (
            <PlusLock feature="occasions.manage">
              {(locked) => (
                <Button size="sm" icon={<Plus size={16} />} onClick={() => setTarget({})} disabled={locked}>
                  Note {locked && <PlusBadge />}
                </Button>
              )}
            </PlusLock>
          ) : undefined
        }
      >
        Notes
      </SectionTitle>
      {query.isPending ? (
        <div className="occ-notes__loading">
          <Spinner size={18} /> <span className="muted">Loading notes…</span>
        </div>
      ) : query.isError ? (
        <p className="muted occ-hint">The notes could not be loaded. Try again in a moment.</p>
      ) : notes.length === 0 ? (
        <p className="muted occ-hint">No notes yet.</p>
      ) : (
        <ul className="occ-notes__list">
          {notes.map((n) => (
            <li key={n.id} className="occ-note">
              <p className="occ-note__text">{n.text}</p>
              <div className="occ-note__foot">
                <span className={clsx('occ-note__who', n.visibility !== 'everyone' && 'is-private')}>
                  {n.visibility === 'everyone' ? <Users size={14} aria-hidden /> : <Lock size={14} aria-hidden />}
                  {whoSees(n)}
                </span>
                {isAdult && (
                  <span className="occ-note__actions">
                    <IconButton label="Change note" onClick={() => setTarget({ note: n })}>
                      <Pencil size={16} />
                    </IconButton>
                    <IconButton label="Delete note" onClick={() => void del(n)}>
                      <Trash2 size={16} />
                    </IconButton>
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {isAdult && <NoteSheet occasionId={occasion.id} target={target} onClose={() => setTarget(null)} />}
    </section>
  );
}
