import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import { Archive, ArchiveRestore, ArrowLeft, ChevronRight, ListX, MoreVertical, Pencil, Plus, ShoppingCart, Trash2, WifiOff } from 'lucide-react';
import type { ID, ListItem, ListWithItems } from '@hearth/shared';
import { ApiRequestError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { showUndoToast } from '../../lib/undoToast';
import { useMemberMap } from '../../lib/hooks';
import { outbox, useOutbox, waitingText } from '../../lib/outbox';
import { Button, Chip, EmptyState, IconButton, LoadingBlock, SegmentedControl, confirmDialog, toast } from '../../ui';
import { AddBar } from './AddBar';
import { addOrRevive, clearDone, deleteList, isTempId, listsKey, reorderItems, rowKey, toggleItem, updateList, useFrequentItems, useList } from './data';
import { ItemRow } from './ItemRow';
import { ItemSheet } from './ItemSheet';
import { ListFormModal } from './ListFormModal';
import { useReorder } from './useReorder';
import { allDoneCopy, compareItems, countLabel, emptyCopy, groupItems, isDueSoon, useLinger } from './util';

type TodoFilter = 'all' | 'mine' | 'soon';

const FILTERS: { value: TodoFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'mine', label: 'Mine' },
  { value: 'soon', label: 'Due soon' },
];

export function ListDetail({ listId, showBack }: { listId: ID; showBack: boolean }) {
  const q = useList(listId);

  if (q.error instanceof ApiRequestError && q.error.status === 404) {
    return (
      <EmptyState
        icon="🍂"
        title="That list has gone"
        body="Someone may have deleted it, or the link is out of date."
        action={
          <Link to="/lists" className="h-btn h-btn--secondary h-btn--md">
            <span>Back to lists</span>
          </Link>
        }
      />
    );
  }
  if (!q.data) {
    if (q.isError)
      return (
        <EmptyState
          icon="🌧️"
          title="Couldn't load this list"
          body={q.error instanceof Error ? q.error.message : 'Something went wrong.'}
          action={
            <Button onClick={() => q.refetch()} loading={q.isFetching}>
              Try again
            </Button>
          }
        />
      );
    return <LoadingBlock label="Fetching the list…" />;
  }
  return <ListView list={q.data} showBack={showBack} />;
}

function ListView({ list, showBack }: { list: ListWithItems; showBack: boolean }) {
  const navigate = useNavigate();
  const { me, isAdult } = useAuth();
  const meId = me?.id ?? null;
  const members = useMemberMap();
  const linger = useLinger();
  const [filter, setFilter] = useState<TodoFilter>('all');
  const [showDone, setShowDone] = useState(false);
  const [editingId, setEditingId] = useState<ID | null>(null);
  const [editingList, setEditingList] = useState(false);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const freshTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const listId = list.id;
  const isTodo = list.type === 'todo';
  const isShopping = list.type === 'shopping';
  const activeFilter: TodoFilter = isTodo ? filter : 'all';

  const sorted = useMemo(() => [...list.items].sort(compareItems), [list.items]);
  const { held, leaving } = linger;

  const groups = useMemo(() => {
    const open = sorted.filter((i) => {
      if (i.done && !held.has(i.id)) return false;
      if (activeFilter === 'mine') return i.assigneeId === meId;
      if (activeFilter === 'soon') return isDueSoon(i);
      return true;
    });
    return groupItems(open, list.type);
  }, [sorted, held, activeFilter, meId, list.type]);

  const done = useMemo(() => sorted.filter((i) => i.done && !held.has(i.id)).sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? '')), [sorted, held]);
  const doneCount = list.itemCount - list.openCount;
  const editing = editingId ? list.items.find((i) => i.id === editingId) : undefined;

  // The item being edited was removed by someone else: close the sheet rather than edit a ghost.
  useEffect(() => {
    if (editingId && !editing) {
      setEditingId(null);
      toast('That item was removed by someone else');
    }
  }, [editingId, editing]);

  useEffect(() => {
    const timers = freshTimers.current;
    return () => timers.forEach((t) => clearTimeout(t));
  }, []);

  const onAdded = useCallback((key: string) => {
    setFresh((s) => new Set(s).add(key));
    const t = setTimeout(() => {
      freshTimers.current.delete(t);
      setFresh((s) => {
        const next = new Set(s);
        next.delete(key);
        return next;
      });
    }, 2200);
    freshTimers.current.add(t);
  }, []);

  const { hold, release } = linger;
  const onToggle = useCallback(
    (item: ListItem, isDone: boolean) => {
      if (isDone) {
        hold(item.id);
        navigator.vibrate?.(8);
      } else {
        release(item.id);
      }
      void toggleItem(listId, item.id, isDone, meId);
    },
    [hold, release, listId, meId],
  );

  const onOpen = useCallback((item: ListItem) => setEditingId(item.id), []);

  /* Reorder: the rows of one group change places; every other item keeps its slot in the overall order. */
  const sortedRef = useRef(sorted);
  sortedRef.current = sorted;
  const onMove = useCallback(
    (_id: string, groupIds: string[], from: number, to: number) => {
      const moved = [...groupIds];
      moved.splice(to, 0, ...moved.splice(from, 1));
      const inGroup = new Set(groupIds);
      const all = sortedRef.current;
      const open = all.filter((i) => !i.done || inGroup.has(i.id));
      let n = 0;
      const next = open.map((i) => (inGroup.has(i.id) ? moved[n++] : i.id));
      const rest = all.filter((i) => i.done && !inGroup.has(i.id)).map((i) => i.id);
      void reorderItems(listId, [...next, ...rest]);
    },
    [listId],
  );
  const signature = useMemo(() => groups.map((g) => `${g.section}:${g.items.map(rowKey).join(',')}`).join('|'), [groups]);
  const reorder = useReorder(signature, onMove);

  const confirmClear = async () => {
    if (!done.length) return;
    const ok = await confirmDialog({
      title: done.length === 1 ? 'Clear the ticked item?' : `Clear ${done.length} ticked items?`,
      body: 'They come off the list for everyone.',
      confirmLabel: 'Clear ticked',
      danger: true,
    });
    if (ok) void clearDone(listId);
  };

  const confirmDelete = async () => {
    const ok = await confirmDialog({
      title: `Delete “${list.name}”?`,
      body: `${list.itemCount ? `The list and the ${list.itemCount === 1 ? 'thing' : `${list.itemCount} things`} on it come off for everyone.` : 'The list comes off for everyone.'} You can put it back from Recently deleted for a while.`,
      confirmLabel: 'Delete list',
      danger: true,
    });
    if (!ok) return;
    const trashId = await deleteList(listId);
    if (trashId === false) return;
    if (trashId) showUndoToast(`Deleted “${list.name}”`, trashId, [listsKey]);
    else toast(`Deleted “${list.name}”`);
    navigate('/lists', { replace: true });
  };

  const toggleArchive = async () => {
    const archiving = !list.archived;
    if (await updateList(listId, { archived: archiving })) toast(archiving ? 'List archived' : 'List is back with the others', 'success');
  };

  const menu: MenuItem[] = [
    ...(isShopping ? [{ label: 'Shopping mode', icon: <ShoppingCart size={18} />, onSelect: () => navigate(`/lists/${listId}/shop`) }] : []),
    { label: 'Edit list', icon: <Pencil size={18} />, onSelect: () => setEditingList(true) },
    { label: 'Clear ticked items', icon: <ListX size={18} />, onSelect: confirmClear, disabled: !done.length },
    list.archived ? { label: 'Unarchive', icon: <ArchiveRestore size={18} />, onSelect: toggleArchive } : { label: 'Archive', icon: <Archive size={18} />, onSelect: toggleArchive },
    // Only a grown-up can delete a whole list (the server says the same).
    ...(isAdult ? [{ label: 'Delete list', icon: <Trash2 size={18} />, onSelect: confirmDelete, danger: true }] : []),
  ];

  const openShown = groups.reduce((n, g) => n + g.items.length, 0);

  // With nothing left on the list, offer what it usually holds for one-tap re-adding.
  const frequent = useFrequentItems(listId, list.openCount === 0);
  const usual = list.openCount === 0 && activeFilter === 'all' ? (frequent.data ?? []).slice(0, 8) : [];
  const Heading = showBack ? 'h1' : 'h2';
  const progress = list.itemCount ? (doneCount / list.itemCount) * 100 : 0;

  let empty: { icon: string; title: string; body: string } | null = null;
  if (list.itemCount === 0) empty = emptyCopy(list.type);
  else if (openShown === 0) {
    if (activeFilter === 'mine') empty = { icon: '🙌', title: 'Nothing with your name on it', body: 'Either you are on top of things or nobody has noticed you yet.' };
    else if (activeFilter === 'soon') empty = { icon: '🌤️', title: 'Nothing due this week', body: 'A clear run. Lovely.' };
    else empty = allDoneCopy(list.type);
  }

  return (
    <div className="lists-detail" style={{ '--list-color': list.color } as CSSProperties}>
      <header className="lists-head">
        {showBack && (
          <Link to="/lists" className="h-iconbtn h-iconbtn--ghost h-iconbtn--md lists-head__back" aria-label="All lists" title="All lists">
            <ArrowLeft size={22} />
          </Link>
        )}
        <span className="lists-icon lists-icon--lg" aria-hidden>
          {list.icon}
        </span>
        <div className="lists-head__titles">
          <Heading className="lists-head__name">{list.name}</Heading>
          <span className="muted lists-head__count">{countLabel(list)}</span>
        </div>
        <div className="lists-head__actions">
          {isShopping && list.itemCount > 0 && (
            <Button icon={<ShoppingCart size={18} />} onClick={() => navigate(`/lists/${listId}/shop`)}>
              Shopping mode
            </Button>
          )}
          <Menu label="List options" items={menu} />
        </div>
      </header>

      <div className="lists-progress" role="progressbar" aria-label="Ticked off" aria-valuemin={0} aria-valuemax={list.itemCount} aria-valuenow={doneCount}>
        <span style={{ width: `${progress}%` }} />
      </div>

      {list.archived && (
        <div className="lists-note">
          <Archive size={18} aria-hidden />
          <span>This list is archived.</span>
          <Button size="sm" variant="ghost" onClick={toggleArchive}>
            Unarchive
          </Button>
        </div>
      )}

      <div className="lists-sticky">
        <AddBar list={list} meId={meId} onAdded={onAdded} />
      </div>

      {isTodo && list.itemCount > 0 && (
        <div className="lists-filter">
          <SegmentedControl<TodoFilter> size="sm" value={filter} onChange={setFilter} options={FILTERS} />
        </div>
      )}

      {empty && <EmptyState icon={empty.icon} title={empty.title} body={empty.body} />}

      {usual.length > 0 && (
        <div className="lists-usual">
          <span className="lists-usual__label">{isShopping ? 'The usual suspects' : 'Often on this list'}</span>
          <div className="lists-usual__chips">
            {usual.map((text) => (
              <Chip key={text} icon={<Plus size={14} aria-hidden />} onClick={() => onAdded(addOrRevive(list, text, meId))}>
                {text}
              </Chip>
            ))}
          </div>
        </div>
      )}

      {groups.map((g) => (
        <section key={g.section || '∅'} className="lists-group" aria-label={g.title ?? 'Items'}>
          {g.title && (
            <h3 className="lists-group__title">
              {g.title}
              <span className="lists-group__count">{g.items.filter((i) => !i.done).length}</span>
            </h3>
          )}
          <ul className="lists-rows h-card">
            {g.items.map((item) => {
              const key = rowKey(item);
              const saving = isTempId(item.id);
              return (
                <ItemRow
                  key={key}
                  item={item}
                  color={list.color}
                  assignee={item.assigneeId ? members.get(item.assigneeId) : undefined}
                  saving={saving}
                  leaving={leaving.has(item.id)}
                  fresh={fresh.has(key)}
                  reorder={saving ? undefined : reorder.handlers}
                  onToggle={onToggle}
                  onOpen={onOpen}
                />
              );
            })}
          </ul>
        </section>
      ))}

      {done.length > 0 && (
        <section className="lists-group lists-done" aria-label="Ticked off">
          <div className="lists-done__bar">
            <button type="button" className="lists-done__toggle" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
              <ChevronRight size={18} className={clsx('lists-done__chev', showDone && 'is-open')} aria-hidden />
              Ticked off ({done.length})
            </button>
            <Button variant="ghost" className="lists-done__clear" onClick={confirmClear}>
              Clear ticked
            </Button>
          </div>
          {showDone && (
            <ul className="lists-rows h-card">
              {done.map((item) => (
                <ItemRow key={rowKey(item)} item={item} color={list.color} assignee={item.assigneeId ? members.get(item.assigneeId) : undefined} onToggle={onToggle} onOpen={onOpen} />
              ))}
            </ul>
          )}
        </section>
      )}

      {editing && <ItemSheet key={editing.id} list={list} item={editing} meId={meId} onClose={() => setEditingId(null)} />}
      <ListFormModal open={editingList} onClose={() => setEditingList(false)} list={list} />
    </div>
  );
}

/**
 * Shown in shopping mode (which covers the app's own "waiting to send" strip) while changes are waiting
 * for the phone to find signal again. Screen readers hear about them from the app's status message.
 */
export function OfflineBanner({ large }: { large?: boolean }) {
  const { waiting, online } = useOutbox();
  if (!waiting) return null;
  return (
    <div className={clsx('lists-offline', large && 'lists-offline--large')}>
      <WifiOff size={large ? 20 : 16} aria-hidden />
      <span>{online ? `${waitingText(waiting)}.` : `You're offline. ${waitingText(waiting)}.`}</span>
      {online && (
        <button type="button" className="lists-offline__retry" onClick={() => void outbox.retry()}>
          Send now
        </button>
      )}
    </div>
  );
}

/* ───────── Popover menu ───────── */

interface MenuItem {
  label: string;
  icon: ReactNode;
  onSelect(): void;
  danger?: boolean;
  disabled?: boolean;
}

function Menu({ label, items }: { label: string; items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        root.current?.querySelector<HTMLElement>('button')?.focus();
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const buttons = Array.from(pop.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
      if (!buttons.length) return;
      e.preventDefault();
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[(at + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length].focus();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    pop.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="lists-menu" ref={root}>
      <IconButton label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <MoreVertical size={20} />
      </IconButton>
      {open && (
        <div className="lists-menu__pop" role="menu" ref={pop}>
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              disabled={it.disabled}
              className={clsx('lists-menu__item', it.danger && 'is-danger')}
              onClick={() => {
                setOpen(false);
                it.onSelect();
              }}
            >
              {it.icon}
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
