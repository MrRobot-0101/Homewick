import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArchiveRestore, Trash2 } from 'lucide-react';
import type { DeletedItem } from '@hearth/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useMemberMap } from '../../lib/hooks';
import { Button, EmptyState, LoadingBlock, confirmDialog, toast, toastError } from '../../ui';
import { dayLabel, whenAgo } from '../activity/api';
import { RetentionOptions } from '../activity/RetentionOptions';
import { areaInfo } from '../search/areaInfo';
import './trash.css';

function useDeleted() {
  return useQuery({ queryKey: ['trash', 'items'], queryFn: () => api.get<DeletedItem[]>('/api/trash') });
}

/** Settings → Recently deleted: put things back, or delete them for good. */
export function RecentlyDeleted() {
  const { isAdult } = useAuth();
  const members = useMemberMap();
  const qc = useQueryClient();
  const q = useDeleted();

  const refresh = (item: DeletedItem) => {
    qc.invalidateQueries({ queryKey: ['trash'] });
    // The record's own area refreshes too (the server also announces it).
    qc.invalidateQueries({ queryKey: [item.module === 'calendar' ? 'events' : item.module] });
  };

  const restore = useMutation({
    mutationFn: (item: DeletedItem) => api.post(`/api/trash/${item.id}/restore`),
    onSuccess: (_d, item) => {
      refresh(item);
      toast(`“${item.title}” is back`, 'success');
    },
    onError: (err, item) => {
      toastError(err);
      refresh(item);
    },
  });

  const purge = useMutation({
    mutationFn: (item: DeletedItem) => api.delete(`/api/trash/${item.id}`),
    onSuccess: (_d, item) => {
      refresh(item);
      toast(`“${item.title}” has been deleted for good`);
    },
    onError: toastError,
  });

  const items = q.data ?? [];
  const groups = useMemo(() => {
    const map = new Map<string, DeletedItem[]>();
    for (const i of items) map.set(i.module, [...(map.get(i.module) ?? []), i]);
    return [...map.entries()].map(([module, list]) => ({ module, area: areaInfo(module), list })).sort((a, b) => a.area.order - b.area.order);
  }, [items]);

  const forGood = async (item: DeletedItem) => {
    const yes = await confirmDialog({
      title: `Delete “${item.title}” for good?`,
      body: 'It can’t be put back after this, and any files attached to it go too.',
      confirmLabel: 'Delete for good',
      danger: true,
    });
    if (yes) purge.mutate(item);
  };

  if (q.isLoading) return <LoadingBlock label="Loading…" />;
  if (q.isError) {
    return (
      <EmptyState
        icon={<Trash2 size={28} />}
        title="Couldn’t load Recently deleted"
        body={q.error instanceof Error ? q.error.message : 'Something went wrong'}
        action={<Button onClick={() => q.refetch()}>Try again</Button>}
      />
    );
  }

  return (
    <div className="trash">
      {items.length === 0 ? (
        <EmptyState
          icon={<ArchiveRestore size={28} />}
          title="Nothing deleted lately"
          body={isAdult ? 'Deleted events, lists and other things wait here for a while, so you can put them back if it was a mistake.' : 'Things you can put back after deleting them show up here.'}
        />
      ) : (
        groups.map((g) => (
          <section key={g.module} className="trash-group" aria-label={g.area.label}>
            <h2 className="trash-group__title">
              <g.area.icon size={16} aria-hidden /> {g.area.label}
            </h2>
            <ul className="trash-list">
              {g.list.map((item) => {
                const by = item.deletedBy ? members.get(item.deletedBy)?.name : null;
                const busy = (restore.isPending && restore.variables?.id === item.id) || (purge.isPending && purge.variables?.id === item.id);
                return (
                  <li key={item.id} className="trash-item">
                    <div className="trash-item__text">
                      <p className="trash-item__title">{item.title}</p>
                      <p className="trash-item__meta">
                        Deleted {whenAgo(item.deletedAt)}
                        {by ? ` by ${by}` : ''} · goes for good on {dayLabel(item.purgeAt)}
                      </p>
                    </div>
                    <div className="trash-item__actions">
                      <Button
                        size="sm"
                        variant="primary"
                        icon={<ArchiveRestore size={16} />}
                        loading={restore.isPending && restore.variables?.id === item.id}
                        disabled={busy}
                        onClick={() => restore.mutate(item)}
                      >
                        Put back
                      </Button>
                      {isAdult && (
                        <Button size="sm" variant="ghost" icon={<Trash2 size={16} />} disabled={busy} onClick={() => void forGood(item)} aria-label={`Delete “${item.title}” for good`}>
                          Delete for good
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      )}
      <RetentionOptions field="trashDays" />
    </div>
  );
}

export default RecentlyDeleted;
