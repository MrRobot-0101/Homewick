import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Plus } from 'lucide-react';
import clsx from 'clsx';
import type { ID, List, ListItem, ListWithItems } from '@homewick/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { isHeld, isTempId, outbox } from '../../lib/outbox';
import { IconButton, TextInput, toastError } from '../../ui';
import { listItemAddChange, listItemStandIn, useListItemToggle } from '../lists/data';
import { splitShoppingText } from '../lists/util';
import { HomeCard, Skeleton } from './parts';
import { SHOPPING_INPUT_ID } from './QuickActionsBar';
import { itemName, shoppingChips, tickAnnouncement, tickLabel } from './shopping';
import { pathId } from '../../lib/apiPath';

const CHIPS_SHOWN = 6;
/** How long a just-ticked item stays on the card (struck through, tap again to put it back) before it goes. */
const LINGER_MS = 5000;
const detailKeyOf = (listId: ID) => ['lists', 'home', 'detail', listId];


/** The shopping list at a glance: tap an item to tick it off, or add to it without leaving Today. */
export function ShoppingQuickAdd() {
  const { me } = useAuth();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [announce, setAnnounce] = useState('');

  const indexKey = ['lists', 'home', 'index'];
  const lists = useQuery({ queryKey: indexKey, queryFn: () => api.get<List[]>('/api/lists') });
  const list = Array.isArray(lists.data) ? lists.data.find((l) => l.type === 'shopping' && !l.archived) : undefined;

  const detailKey = detailKeyOf(list?.id ?? '');
  const detail = useQuery({
    queryKey: detailKey,
    queryFn: () => api.get<ListWithItems>(`/api/lists/${pathId(list!.id)}`),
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
      setAnnounce(done.some((d) => d === null) ? `Saved offline: ${texts}. It will be added when you're back online.` : `Added ${texts}`);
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

  // Ticking off: the same change the wall display and the Lists page send, kept on the phone with no signal.
  const toggle = useListItemToggle(detailKeyOf, me?.id ?? null);
  // Items ticked off a moment ago on this card: they stay, struck through, so a mistaken tap can be undone.
  const [lingering, setLingering] = useState<ReadonlySet<ID>>(() => new Set());
  const timers = useRef(new Map<ID, number>());
  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach((t) => window.clearTimeout(t));
  }, []);

  const forget = (id: ID) => {
    window.clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setLingering((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  /** The item goes from the card: if it had the keyboard focus, hand it to a neighbour rather than lose it. */
  const leave = (id: ID) => {
    const button = document.querySelector<HTMLButtonElement>(`[data-shopping-item="${CSS.escape(id)}"]`);
    if (button && button === document.activeElement) {
      const li = button.closest('li');
      const target = li?.nextElementSibling?.querySelector('button') ?? li?.previousElementSibling?.querySelector('button') ?? document.getElementById(SHOPPING_INPUT_ID);
      target?.focus();
    }
    forget(id);
  };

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
    const texts = splitShoppingText(text);
    if (!texts.length) return;
    setText('');
    const stamp = Date.now();
    add.mutate(texts.map((t, i) => ({ ...listItemStandIn(list.id, { text: t }, me?.id ?? null), createdAt: new Date(stamp + i).toISOString() })));
  };

  const loaded = Array.isArray(detail.data?.items);
  const chips = shoppingChips(loaded ? detail.data!.items : [], lingering, CHIPS_SHOWN);
  // Until the items have loaded, the overview's count stands in.
  const toGet = loaded ? chips.toGet : list.openCount;
  const hidden = loaded ? chips.hidden : list.openCount;
  const listUrl = `/lists/${encodeURIComponent(list.id)}`;

  const tick = (item: ListItem) => {
    const done = !item.done;
    // Either way the item stays put for a few seconds (putting it back must not make it blink off and on while
    // the change is on its way). Then it goes if it is ticked off, and stays if it is still to get.
    window.clearTimeout(timers.current.get(item.id));
    setLingering((prev) => (prev.has(item.id) ? prev : new Set(prev).add(item.id)));
    timers.current.set(
      item.id,
      window.setTimeout(() => {
        const now = qc.getQueryData<ListWithItems>(detailKeyOf(list.id))?.items.find((i) => i.id === item.id);
        if (now?.done) leave(item.id);
        else forget(item.id);
      }, LINGER_MS),
    );
    setAnnounce(tickAnnouncement(item, done));
    // mutateAsync, not mutate's callbacks: those only run for the latest tap, and every failed tap must be told.
    toggle.mutateAsync({ listId: list.id, itemId: item.id, done }).catch((err: unknown) => {
      setAnnounce(done ? `Couldn’t tick off ${item.text}` : `Couldn’t put back ${item.text}`);
      if (!isHeld(err)) toastError(err);
    });
  };

  return (
    <HomeCard
      title={
        <>
          <span aria-hidden>{list.icon}</span> {list.name}
        </>
      }
      meta={toGet === 0 ? 'All bought' : `${toGet} to get`}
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

      {chips.shown.length > 0 && (
        <ul className="home-shopping__items" aria-label="On the list">
          {chips.shown.map((item) => {
            const saving = isTempId(item.id);
            return (
              <li key={item.id} className={clsx('home-shopping__item', item.done && 'is-done', saving && 'is-new')}>
                <button
                  type="button"
                  className="home-shopping__tick"
                  data-shopping-item={item.id}
                  // Just added and not saved yet: it can be ticked off once it is.
                  disabled={saving}
                  aria-label={saving ? `${itemName(item)}, saving` : tickLabel(item)}
                  onClick={() => tick(item)}
                >
                  <span className="home-shopping__box" aria-hidden>
                    {item.done && <Check size={14} strokeWidth={3} />}
                  </span>
                  <span className="home-shopping__text">
                    {item.text}
                    {item.quantity && <span className="home-shopping__qty"> × {item.quantity}</span>}
                  </span>
                </button>
              </li>
            );
          })}
          {hidden > 0 && <li className="home-shopping__more">+{hidden} more</li>}
        </ul>
      )}
      {chips.shown.length === 0 && toGet === 0 && <p className="home-shopping__empty muted">Nothing on the list.</p>}

      <span className="sr-only" role="status" aria-live="polite">
        {announce}
      </span>
    </HomeCard>
  );
}
