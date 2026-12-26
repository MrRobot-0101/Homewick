import { useState, type FormEvent } from 'react';
import clsx from 'clsx';
import { Lock, Pencil, Plus, Trash2, Users } from 'lucide-react';
import type { ID, OccasionNote, OccasionNoteVisibility, OccasionView } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap, useMembers } from '../../lib/hooks';
import { Avatar, Button, Field, IconButton, Modal, SectionTitle, Spinner, TextArea, confirmDialog, toast, toastError } from '../../ui';
import { PlusBadge, PlusButton, PlusLock } from '../../lib/licence';
import { useDeleteNote, useOccasionNotes, useSaveNote } from './api';
import { Choice, FormError } from './parts';
import { readFailed } from '../../lib/api';

type Target = { note?: OccasionNote } | null;

const VISIBILITY: { value: OccasionNoteVisibility; label: string }[] = [
  { value: 'adults', label: 'Grown-ups' },
  { value: 'adults-except', label: 'All but…' },
  { value: 'everyone', label: 'Everyone' },
];

/** How many people in the family an occasion's notes are kept from because it is about them. */
const aboutCount = (o: Pick<OccasionView, 'forEveryone' | 'memberIds'>): number => (o.forEveryone ? 0 : o.memberIds.length);

/** Who can read a note, in words. */
function useWhoSees(about: number) {
  const members = useMemberMap();
  return (n: OccasionNote): string => {
    if (n.visibility === 'everyone') return about === 0 ? 'Everyone can see this' : `Everyone but the ${about === 1 ? 'person' : 'people'} it’s about can see this`;
    if (n.visibility === 'adults') return 'Grown-ups only';
    const names = n.aboutIds.map((id) => members.get(id)?.name).filter(Boolean);
    return names.length ? `Grown-ups, not ${names.join(' or ')}` : 'Grown-ups only';
  };
}

/** What the note form says about who will read the note being written. */
export function visibilityHint(visibility: OccasionNoteVisibility, forEveryone: boolean, about = 0): string {
  if (visibility === 'everyone') return !forEveryone && about > 0 ? `Including children, but not the ${about === 1 ? 'person' : 'people'} it’s about.` : 'Including children.';
  if (visibility === 'adults-except') return 'Grown-ups, except those chosen below.';
  // An occasion for the whole family (Christmas) is about everyone, so nobody is left out of its notes by itself.
  return forEveryone ? 'Every grown-up can read this. To keep it from someone, use “All but…”.' : 'Not children, and never the person it’s about.';
}

function NoteSheet({ occasion, target, onClose }: { occasion: Pick<OccasionView, 'id' | 'forEveryone' | 'memberIds'>; target: Target; onClose: () => void }) {
  const { me } = useAuth();
  const members = useMembers();
  const save = useSaveNote(occasion.id);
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
          <PlusButton feature="occasions.manage" variant="primary" type="submit" form="occ-note-form" loading={save.isPending}>
            Save
          </PlusButton>
        </>
      }
    >
      <form id="occ-note-form" onSubmit={submit} className="occ-form">
        <Field label="Note">
          <TextArea value={text} onChange={(e) => setText(e.target.value)} placeholder="Where the presents are hidden, what to cook, who is coming…" maxLength={1000} autoFocus />
        </Field>
        <Field label="Who can see it?" hint={visibilityHint(visibility, occasion.forEveryone, aboutCount(occasion))}>
          <Choice options={VISIBILITY} value={visibility} onChange={setVisibility} />
        </Field>
        {visibility === 'adults-except' &&
          (others.length === 0 ? (
            <p className="muted occ-hint">No other grown-ups to hide it from.</p>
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
  // On an occasion about them, someone still reads the notes they wrote themselves (the server sends no others).
  const query = useOccasionNotes(occasion.id, !isDisplay);
  const remove = useDeleteNote();
  const whoSees = useWhoSees(aboutCount(occasion));
  const [target, setTarget] = useState<Target>(null);
  const notes = query.data ?? [];
  if (isDisplay || (aboutMe && !notes.length)) return null;
  // Children only read; with nothing to read there is nothing to show them.
  if (!isAdult && !query.isPending && !readFailed(query) && notes.length === 0) return null;

  const del = async (n: OccasionNote) => {
    if (!(await confirmDialog({ title: 'Delete this note?', body: 'It can’t be got back.', confirmLabel: 'Delete', danger: true }))) return;
    remove.mutate(n.id, { onSuccess: () => toast('Note deleted', 'success'), onError: toastError });
  };

  return (
    <section className="occ-notes" aria-label="Notes">
      <SectionTitle
        action={
          isAdult && !aboutMe ? (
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
      ) : readFailed(query) ? (
        <p className="muted occ-hint">Couldn’t load the notes.</p>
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
      {isAdult && <NoteSheet occasion={occasion} target={target} onClose={() => setTarget(null)} />}
    </section>
  );
}
