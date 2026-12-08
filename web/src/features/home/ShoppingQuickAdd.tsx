import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import clsx from 'clsx';
import type { List, ListItem, ListWithItems } from '@hearth/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { isHeld, isTempId, outbox } from '../../lib/outbox';
import { IconButton, TextInput, toastError } from '../../ui';
import { listItemAddChange, listItemStandIn } from '../lists/data';
import { HomeCard, Skeleton } from './parts';
import { SHOPPING_INPUT_ID } from './QuickActions';

const CHIPS_SHOWN = 6;

/** "milk, eggs , bread" → ["milk", "eggs", "bread"] */
const splitItems = (raw: string) =>
  raw
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);

/** The shopping list at a glance, with a field to add to it without leaving Today. */
export function ShoppingQuickAdd() {
  const { me } = useAuth();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [announce, setAnnounce] = useState('');

  const indexKey = ['lists', 'home', 'index'];
  const lists = useQuery({ queryKey: indexKey, queryFn: () => api.get<List[]>('/api/lists') });
  const list = Array.isArray(lists.data) ? lists.data.find((l) => l.type === 'shopping' && !l.archived) : undefined;

  const detailKey = ['lists', 'home', 'detail', list?.id];
  const detail = useQuery({
    queryKey: detailKey,
    queryFn: () => api.get<ListWithItems>(`/api/lists/${encodeURIComponent(list!.id)}`),
    enabled: Boolean(list),
  });

  const add = useMutation({
    // One at a time so they land on the list in the order they were typed. With no signal they are kept on
    // the phone and added when it is back (lib/outbox); `null` marks one that is waiting.
    mutationFn: async (temp: ListItem[]) => {
      const done: (ListItem | null)[] = [];
      for (const t of temp) done.push(await outbox.send<ListItem>(listItemAddChange(list!, t, { text: t.text })));
      return done;
    },
    onMutate: async (temp) => {
      await qc.cancelQueries({ queryKey: ['lists', 'home'] });
      const previousIndex = qc.getQueryData<List[]>(indexKey);
      const previousDetail = qc.getQueryData<ListWithItems>(detailKey);
      qc.setQueryData<List[]>(indexKey, (all) => all?.map((l) => (l.id === list!.id ? { ...l, itemCount: l.itemCount + temp.length, openCount: l.openCount + temp.length } : l)));
      qc.setQueryData<ListWithItems>(detailKey, (d) => (d ? { ...d, items: [...d.items, ...temp] } : d));
      return { previousIndex, previousDetail };
    },
    onSuccess: (done, temp) => {
      const texts = temp.map((t) => t.text).join(', ');
      setAnnounce(done.some((d) => d === null) ? `Saved on this device: ${texts}. It will be added when you're back online.` : `Added ${texts}`);
    },
    onError: (err, temp, ctx) => {
      const texts = temp.map((t) => t.text);
      if (ctx?.previousIndex) qc.setQueryData(indexKey, ctx.previousIndex);
      if (ctx?.previousDetail) qc.setQueryData(detailKey, ctx.previousDetail);
      // Hand the words back so nothing typed is lost.
      setText((current) => current || texts.join(', '));
      if (!isHeld(err)) toastError(err);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['lists'] }),
  });

  if (lists.isPending) {
    return (
      <HomeCard title="Shopping">
        <div className="home-skel-card" role="status" aria-label="Loading">
          <Skeleton height={44} radius="var(--radius-md)" />
          <Skeleton width="60%" />
        </div>
      </HomeCard>
    );
  }
  // No lists module yet, or no shopping list in this household: nothing to add to.
  if (!list) return null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const texts = splitItems(text);
    if (!texts.length) return;
    setText('');
    const stamp = Date.now();
    add.mutate(texts.map((t, i) => ({ ...listItemStandIn(list.id, { text: t }, me?.id ?? null), createdAt: new Date(stamp + i).toISOString() })));
  };

  const open = (Array.isArray(detail.data?.items) ? detail.data.items : []).filter((i) => !i.done).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const hidden = Math.max(0, list.openCount - Math.min(open.length, CHIPS_SHOWN));
  const listUrl = `/lists/${encodeURIComponent(list.id)}`;

  return (
    <HomeCard
      title={
        <>
          <span aria-hidden>{list.icon}</span> {list.name}
        </>
      }
      meta={list.openCount === 0 ? 'All bought' : `${list.openCount} to get`}
      link={{ to: listUrl, label: 'Open list' }}
      className="home-shopping"
    >
      <form className="home-shopping__form" onSubmit={submit}>
        <TextInput
          id={SHOPPING_INPUT_ID}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Add to shopping…"
          aria-label={`Add to ${list.name}`}
          autoComplete="off"
          autoCapitalize="sentences"
          enterKeyHint="done"
          maxLength={200}
        />
        <IconButton label="Add" variant="accent" type="submit" disabled={!text.trim()}>
          <Plus size={22} aria-hidden />
        </IconButton>
      </form>

      {open.length > 0 && (
        <ul className="home-shopping__items" aria-label="On the list">
          {open.slice(0, CHIPS_SHOWN).map((item) => (
            <li key={item.id} className={clsx('home-shopping__item', isTempId(item.id) && 'is-new')}>
              {item.text}
              {item.quantity && <span className="home-shopping__qty"> × {item.quantity}</span>}
            </li>
          ))}
          {hidden > 0 && <li className="home-shopping__more">+{hidden} more</li>}
        </ul>
      )}
      {open.length === 0 && list.openCount === 0 && <p className="home-shopping__empty muted">Nothing on the list. Add things as you think of them — commas add several at once.</p>}

      <span className="sr-only" role="status" aria-live="polite">
        {announce}
      </span>
    </HomeCard>
  );
}
