import { useState, type FormEvent } from 'react';
import { Trash2 } from 'lucide-react';
import type { ID, PetWalk, PetWalkDue } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useMembers } from '../../lib/hooks';
import { Button, Field, MemberPicker, Modal, TextInput, toast } from '../../ui';
import { petsApi, usePetsAction } from './api';
import { dayLabel, daysFromToday, numberFrom } from './format';

/** After "Walked": how long, a note — or take the tick back. */
export function WalkSheet({ walk, petName, onClose }: { walk: PetWalk; petName: string; onClose: () => void }) {
  const act = usePetsAction();
  const [minutes, setMinutes] = useState(walk.minutes ? String(walk.minutes) : '');
  const [note, setNote] = useState(walk.note);
  const mins = numberFrom(minutes);
  const bad = minutes.trim() !== '' && (mins === null || mins < 1 || mins > 600 || !Number.isInteger(mins));

  const save = (e: FormEvent) => {
    e.preventDefault();
    if (bad) return;
    act.mutate(() => petsApi.updateWalk(walk.id, { minutes: mins, note: note.trim() }), { onSuccess: onClose });
  };
  const undo = () => act.mutate(() => petsApi.undoWalked(walk.id), { onSuccess: () => (toast('Walk taken off'), onClose()) });

  return (
    <Modal
      open
      onClose={onClose}
      title={`${petName}'s walk`}
      size="sm"
      footer={
        <>
          <Button variant="ghost" icon={<Trash2 size={16} />} onClick={undo}>
            Not walked
          </Button>
          <Button variant="primary" type="submit" form="pets-walk-form" loading={act.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="pets-walk-form" className="pets-form" onSubmit={save}>
        <Field label="How long? (minutes)" error={bad ? 'A whole number of minutes, please' : undefined}>
          <TextInput inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} placeholder="30" autoFocus />
        </Field>
        <Field label="Anything to mention?">
          <TextInput value={note} onChange={(e) => setNote(e.target.value)} placeholder="Round the park, met Bella" maxLength={300} />
        </Field>
      </form>
    </Modal>
  );
}

/** Hand one walk on one day to someone else. */
export function SwapSheet({ walk, onClose }: { walk: PetWalkDue; onClose: () => void }) {
  const { me, isAdult } = useAuth();
  const members = useMembers();
  const act = usePetsAction();
  const [memberId, setMemberId] = useState<ID | null>(walk.walkerId);
  const mine = walk.walkerId === me?.id;
  // Children can pass on their own walk, or put their own hand up for someone else's.
  const allowed = isAdult || mine || memberId === me?.id;
  const when = daysFromToday(walk.date) === 0 ? 'today' : `on ${dayLabel(walk.date)}`;

  const save = () => {
    if (!memberId || !walk.slotId) return;
    act.mutate(() => petsApi.swapWalk(walk.petId, { date: walk.date, slotId: walk.slotId!, memberId }), {
      onSuccess: () => {
        const name = members.find((m) => m.id === memberId)?.name ?? 'They';
        toast(memberId === me?.id ? `You're walking ${walk.petName} ${when}` : `${name} is walking ${walk.petName} ${when} — we've let them know`, 'success');
        onClose();
      },
    });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`Who walks ${walk.petName}?`}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} disabled={!memberId || memberId === walk.walkerId || !allowed} loading={act.isPending}>
            Swap
          </Button>
        </>
      }
    >
      <p className="muted">
        {walk.slotName} walk {when}. This changes just this one walk — the weekly rota stays as it is.
      </p>
      <MemberPicker value={memberId} onChange={(id) => setMemberId(id)} allowNone={false} />
      {!allowed && <p className="pets-hint">You can pass on your own walks or take one yourself. Ask a grown-up to change this one.</p>}
    </Modal>
  );
}

/** Log a walk that was not on the rota. */
export function ExtraWalkSheet({ petId, petName, onClose }: { petId: ID; petName: string; onClose: () => void }) {
  const act = usePetsAction();
  const [minutes, setMinutes] = useState('');
  const [note, setNote] = useState('');
  const mins = numberFrom(minutes);
  const bad = minutes.trim() !== '' && (mins === null || mins < 1 || mins > 600 || !Number.isInteger(mins));
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (bad) return;
    act.mutate(() => petsApi.markWalked(petId, { minutes: mins, note: note.trim() }), { onSuccess: () => (toast(`Walk logged for ${petName}`, 'success'), onClose()) });
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={`Extra walk for ${petName}`}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="pets-extra-walk" loading={act.isPending}>
            Log walk
          </Button>
        </>
      }
    >
      <form id="pets-extra-walk" className="pets-form" onSubmit={save}>
        <Field label="How long? (minutes)" hint="Leave empty if you're not sure" error={bad ? 'A whole number of minutes, please' : undefined}>
          <TextInput inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} placeholder="20" autoFocus />
        </Field>
        <Field label="Anything to mention?">
          <TextInput value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
        </Field>
      </form>
    </Modal>
  );
}
