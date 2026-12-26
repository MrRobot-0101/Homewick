import { useId, useState, type FormEvent } from 'react';
import { Pencil, Plus, Trash2, UserPlus, UserRound } from 'lucide-react';
import type { Guest } from '@homewick/shared';
import { Button, EmptyState, Field, IconButton, LoadingBlock, Modal, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { useQuery } from '@tanstack/react-query';
import { api, readFailed } from '../../lib/api';
import { SettingsSection } from '../settings/SettingsSection';
import { ErrorNote, Panel } from '../settings/components';
import { useGuestMutations } from './data';
import { MAX_GUEST_NAME } from './filter';

/** Guests: people who come along to things but aren't in the household. Names only. */
export function GuestsSection() {
  const query = useQuery({ queryKey: ['guests'], queryFn: () => api.get<Guest[]>('/api/guests'), staleTime: 5 * 60_000 });
  const guests = query.data ?? [];
  const { remove } = useGuestMutations();
  const [dialog, setDialog] = useState<{ guest?: Guest } | null>(null);

  async function askRemove(g: Guest) {
    const ok = await confirmDialog({
      title: `Remove ${g.name}?`,
      body: `${g.name} will be taken off any events they are on. Their part of any shared cost stays as a record.`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    remove.mutate(g.id, { onSuccess: () => toast(`${g.name} removed`, 'success'), onError: toastError });
  }

  return (
    <>
      <SettingsSection
        title="Guests"
        description="People who come along but aren’t in the household, like grandparents or a friend. Pick them on an event, and include them when you share a cost."
        actions={
          <Button variant="primary" icon={<Plus size={18} />} onClick={() => setDialog({})}>
            Add guest
          </Button>
        }
      >
        <Panel>
          {query.isLoading ? (
            <LoadingBlock />
          ) : readFailed(query) ? (
            <ErrorNote message={query.error?.message} onRetry={() => query.refetch()} />
          ) : guests.length === 0 ? (
            <EmptyState
              icon={<UserPlus size={40} />}
              title="No guests yet"
              body="Add someone here, or type a new name when you add an event."
              action={
                <Button variant="primary" icon={<Plus size={18} />} onClick={() => setDialog({})}>
                  Add guest
                </Button>
              }
            />
          ) : (
            <ol className="set-rows">
              {guests.map((g) => (
                <li key={g.id} className="set-row">
                  <UserRound size={20} aria-hidden="true" />
                  <div className="set-row__main">
                    <div className="set-row__title">
                      <span>{g.name}</span>
                    </div>
                  </div>
                  <div className="set-row__actions">
                    <IconButton label={`Rename ${g.name}`} onClick={() => setDialog({ guest: g })}>
                      <Pencil size={18} />
                    </IconButton>
                    <IconButton label={`Remove ${g.name}`} disabled={remove.isPending} onClick={() => askRemove(g)}>
                      <Trash2 size={18} />
                    </IconButton>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </Panel>
      </SettingsSection>
      {dialog && <GuestDialog guest={dialog.guest} existing={guests} onClose={() => setDialog(null)} />}
    </>
  );
}

function GuestDialog({ guest, existing, onClose }: { guest?: Guest; existing: Guest[]; onClose: () => void }) {
  const formId = useId();
  const { create, rename } = useGuestMutations();
  const [name, setName] = useState(guest?.name ?? '');
  const [tried, setTried] = useState(false);
  const trimmed = name.trim().replace(/\s+/g, ' ');
  const clash = existing.some((g) => g.id !== guest?.id && g.name.toLowerCase() === trimmed.toLowerCase());
  const error = !trimmed ? 'Give them a name.' : clash ? 'There is already a guest with that name.' : null;
  const saving = create.isPending || rename.isPending;

  function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    if (error) return;
    const done = {
      onSuccess: () => {
        toast(guest ? 'Guest renamed' : `${trimmed} added`, 'success');
        onClose();
      },
      onError: toastError,
    };
    if (guest) rename.mutate({ id: guest.id, name: trimmed }, done);
    else create.mutate({ name: trimmed }, done);
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={guest ? 'Rename guest' : 'New guest'}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="primary" loading={saving}>
            {guest ? 'Save' : 'Add guest'}
          </Button>
        </>
      }
    >
      <form id={formId} className="set-form" onSubmit={submit} noValidate>
        <Field label="Name" error={tried ? error : null} hint="Just a name, like Nan or The Smiths.">
          <TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={MAX_GUEST_NAME} autoFocus placeholder="Nan" />
        </Field>
      </form>
    </Modal>
  );
}
