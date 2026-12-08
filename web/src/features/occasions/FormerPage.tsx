import { Link } from 'react-router-dom';
import { ArrowLeft, Trash2 } from 'lucide-react';
import type { ArchivedGift, FormerMemberArchive } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { Button, Card, EmptyState, IconButton, LoadingBlock, Page, confirmDialog, toast, toastError } from '../../ui';
import { useDeleteArchivedGift, useFormerArchive, usePurgeFormer } from './api';
import { STATUS, pounds } from './format';
import { LoadError, Pill, Tabs } from './parts';

function GiftLine({ gift }: { gift: ArchivedGift }) {
  const remove = useDeleteArchivedGift();
  const del = async () => {
    if (!(await confirmDialog({ title: `Delete “${gift.name}” for good?`, body: 'It won’t go to Recently deleted, so it can’t be put back.', confirmLabel: 'Delete for good', danger: true }))) return;
    remove.mutate(gift.id, { onSuccess: () => toast('Deleted for good', 'success'), onError: toastError });
  };
  const when = [gift.occasion, gift.year].filter(Boolean).join(' ') || 'Any time';
  return (
    <li className="occ-row occ-row--static">
      <span className="occ-row__text">
        <span className="occ-row__title">{gift.name}</span>
        <span className="occ-row__meta">
          {when}
          {gift.price !== null && ` · ${pounds(gift.price)}`}
        </span>
      </span>
      <Pill>{STATUS[gift.status].label}</Pill>
      <IconButton label={`Delete “${gift.name}” for good`} onClick={() => void del()}>
        <Trash2 size={18} />
      </IconButton>
    </li>
  );
}

function FormerCard({ entry }: { entry: FormerMemberArchive }) {
  const { isAdmin } = useAuth();
  const purge = usePurgeFormer();
  const everything = async () => {
    const ok = await confirmDialog({
      title: `Delete everything kept for ${entry.name}?`,
      body: 'Their presents, receipts, budgets and the notes about them are deleted for good, including any you can’t see. This can’t be undone.',
      confirmLabel: 'Delete everything',
      danger: true,
    });
    if (!ok) return;
    purge.mutate(entry.id, { onSuccess: () => toast(`Everything kept for ${entry.name} is deleted`, 'success'), onError: toastError });
  };
  const notes = entry.noteCount === 0 ? null : entry.noteCount === 1 ? '1 note about them' : `${entry.noteCount} notes about them`;
  return (
    <Card className="occ-recipient" padded={false}>
      <header className="occ-recipient__head">
        <span className="occ-person__initial occ-person__initial--lg" aria-hidden>
          {entry.name.slice(0, 1).toUpperCase()}
        </span>
        <div className="occ-recipient__title">
          <h3>{entry.name}</h3>
          <span className="muted">
            Left {new Date(entry.removedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}
            {notes && ` · ${notes}`}
          </span>
        </div>
        {isAdmin && (
          <Button size="sm" variant="danger" loading={purge.isPending} onClick={() => void everything()}>
            Delete everything
          </Button>
        )}
      </header>
      {entry.gifts.length === 0 ? (
        <p className="muted occ-hint occ-former__none">No presents you can see.</p>
      ) : (
        <ul className="occ-list occ-former__gifts">
          {entry.gifts.map((g) => (
            <GiftLine key={g.id} gift={g} />
          ))}
        </ul>
      )}
    </Card>
  );
}

/** /occasions/former — presents (and notes) kept for people who have left the household. Grown-ups only. */
export function FormerPage() {
  const { isAdmin } = useAuth();
  const archive = useFormerArchive();
  return (
    <Page title="People who have left" subtitle="Presents kept after someone left the household" className="occ">
      <Link to="/occasions/gifts" className="occ-back">
        <ArrowLeft size={18} aria-hidden /> Gifts
      </Link>
      <Tabs />
      <p className="muted occ-hint">
        When someone leaves, the presents planned for them are kept here rather than deleted. They are out of every list and total. Delete them for good when you no longer need them
        {isAdmin ? ', or delete everything kept for someone in one go.' : '. An admin can delete everything kept for someone in one go.'}
      </p>
      {archive.isPending ? (
        <LoadingBlock />
      ) : archive.isError ? (
        <LoadError what="the presents kept" onRetry={() => void archive.refetch()} />
      ) : archive.data.length === 0 ? (
        <EmptyState icon="📦" title="Nothing kept" body="Nobody who has left had presents or notes waiting for them." />
      ) : (
        <div className="occ-recipients">
          {archive.data.map((e) => (
            <FormerCard key={e.id} entry={e} />
          ))}
        </div>
      )}
    </Page>
  );
}
