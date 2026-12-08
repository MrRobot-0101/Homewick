import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import clsx from 'clsx';
import type { Conversation, ID } from '@hearth/shared';
import { api } from '../../lib/api';
import { Button, EmptyState, IconButton, LoadingBlock, Modal, confirmDialog, toast, toastError } from '../../ui';
import { Ember } from './Ember';
import { assistantKeys, timeAgo, useNow } from './data';

interface HistorySheetProps {
  open: boolean;
  onClose: () => void;
  activeId: ID | null;
  onOpen: (id: ID) => void;
  onNew: () => void;
  /** Called after the conversation currently on screen has been deleted. */
  onDeletedActive: () => void;
  /** Children's chats leave their history but stay readable by their grown-ups (safeguarding). */
  child?: boolean;
}

/** The caller's past conversations: tap to reopen, bin to delete, or start a new one. */
export function HistorySheet({ open, onClose, activeId, onOpen, onNew, onDeletedActive, child = false }: HistorySheetProps) {
  const qc = useQueryClient();
  const now = useNow();
  const list = useQuery({ queryKey: assistantKeys.conversations, queryFn: () => api.get<Conversation[]>('/api/assistant/conversations'), enabled: open });

  const remove = useMutation({
    mutationFn: (id: ID) => api.delete(`/api/assistant/conversations/${encodeURIComponent(id)}`),
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: assistantKeys.conversations });
      const before = qc.getQueryData<Conversation[]>(assistantKeys.conversations);
      qc.setQueryData<Conversation[]>(assistantKeys.conversations, (old) => old?.filter((c) => c.id !== id));
      return { before };
    },
    onError: (err, _id, ctx) => {
      if (ctx?.before) qc.setQueryData(assistantKeys.conversations, ctx.before);
      toastError(err);
    },
    onSuccess: (_res, id) => {
      qc.removeQueries({ queryKey: assistantKeys.conversation(id) });
      toast(child ? 'Removed from your chats' : 'Conversation deleted');
      if (id === activeId) onDeletedActive();
    },
    onSettled: () => qc.invalidateQueries({ queryKey: assistantKeys.conversations }),
  });

  const askDelete = async (c: Conversation) => {
    const name = c.title || 'Untitled chat';
    const ok = await confirmDialog({
      title: 'Delete this conversation?',
      body: child ? `“${name}” will be removed from your chats. Your grown-ups can still read it for a while.` : `“${name}” will be removed for good.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (ok) remove.mutate(c.id);
  };

  const conversations = list.data ?? [];

  return (
    <Modal open={open} onClose={onClose} title="Conversations">
      <Button variant="primary" block icon={<Plus size={18} />} onClick={onNew}>
        New chat
      </Button>

      {list.isPending ? (
        <LoadingBlock label="Fetching your chats…" />
      ) : list.isError ? (
        <EmptyState
          title="Couldn't load your conversations"
          body={list.error instanceof Error ? list.error.message : undefined}
          action={
            <Button onClick={() => list.refetch()} loading={list.isRefetching}>
              Try again
            </Button>
          }
        />
      ) : conversations.length === 0 ? (
        <EmptyState icon={<Ember size={72} mood="idle" />} title="Nothing here yet" body="Whatever you ask Ember is kept here, so you can pick it up again later." />
      ) : (
        <ul className="ember-history">
          {conversations.map((c) => (
            <li key={c.id} className={clsx('ember-history__row', c.id === activeId && 'is-active')}>
              <button type="button" className="ember-history__open" onClick={() => onOpen(c.id)} aria-current={c.id === activeId ? 'true' : undefined}>
                <span className="ember-history__top">
                  <span className="ember-history__title">{c.title || 'Untitled chat'}</span>
                  <span className="ember-history__time">{timeAgo(c.updatedAt, now)}</span>
                </span>
                {c.preview && <span className="ember-history__preview">{c.preview}</span>}
              </button>
              <IconButton label={`Delete ${c.title || 'conversation'}`} onClick={() => askDelete(c)}>
                <Trash2 size={18} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
