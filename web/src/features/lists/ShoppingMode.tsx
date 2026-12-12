import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { ChevronRight, Sun, X } from 'lucide-react';
import type { ID, ListItem, ListWithItems } from '@hearth/shared';
import { ApiRequestError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Button, Checkbox, EmptyState, IconButton, LoadingBlock, confirmDialog } from '../../ui';
import { clearDone, rowKey, toggleItem, useList } from './data';
import { OfflineBanner } from './ListDetail';
import { compareItems, groupItems, useLinger } from './util';

/**
 * Keeps the screen on while mounted, where the Wake Lock API exists. The lock is released by the
 * browser whenever the tab is hidden, so it is taken again each time the page becomes visible.
 */
function useWakeLock(): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!('wakeLock' in navigator)) return;
    let sentinel: WakeLockSentinel | null = null;
    let cancelled = false;
    const onRelease = () => setHeld(false);
    const acquire = async () => {
      if (cancelled || document.visibilityState !== 'visible' || (sentinel && !sentinel.released)) return;
      try {
        const s = await navigator.wakeLock.request('screen');
        if (cancelled) {
          void s.release().catch(() => undefined);
          return;
        }
        sentinel = s;
        s.addEventListener('release', onRelease);
        setHeld(true);
      } catch {
        /* low battery, or not allowed — the list still works, the screen just dims as usual */
      }
    };
    void acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', acquire);
      sentinel?.removeEventListener('release', onRelease);
      void sentinel?.release().catch(() => undefined);
    };
  }, []);
  return held;
}

export function ShoppingMode({ listId, onClose }: { listId: ID; onClose(): void }) {
  const q = useList(listId);
  const awake = useWakeLock();
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Leave Escape to a confirm dialog when one is open on top of us.
      if (e.key === 'Escape' && !document.querySelector('.h-modal')) onClose();
    };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    root.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  const gone = q.error instanceof ApiRequestError && q.error.status === 404;

  return createPortal(
    <div className="lists-shop" role="dialog" aria-modal="true" aria-label="Shopping mode" tabIndex={-1} ref={root} style={q.data ? ({ '--list-color': q.data.color } as CSSProperties) : undefined}>
      {q.data && !gone ? (
        <ShopView list={q.data} awake={awake} onClose={onClose} />
      ) : (
        <>
          <div className="lists-shop__head">
            <IconButton label="Leave shopping mode" variant="solid" onClick={onClose}>
              <X size={22} />
            </IconButton>
          </div>
          {gone || q.isError ? (
            <EmptyState level={2} icon="🍂" title={gone ? 'That list has gone' : "Couldn't load the list"} body={gone ? 'Someone may have deleted it.' : 'Check your connection and try again.'} action={<Button onClick={gone ? onClose : () => q.refetch()}>{gone ? 'Back to lists' : 'Try again'}</Button>} />
          ) : (
            <LoadingBlock label="Fetching the list…" />
          )}
        </>
      )}
    </div>,
    document.body,
  );
}

function ShopView({ list, awake, onClose }: { list: ListWithItems; awake: boolean; onClose(): void }) {
  const meId = useAuth().me?.id ?? null;
  const { held, leaving, hold, release } = useLinger(900, 240);
  const [showDone, setShowDone] = useState(false);
  const listId = list.id;

  const sorted = useMemo(() => [...list.items].sort(compareItems), [list.items]);
  const groups = useMemo(() => groupItems(sorted.filter((i) => !i.done || held.has(i.id)), 'shopping'), [sorted, held]);
  const done = useMemo(() => sorted.filter((i) => i.done && !held.has(i.id)).sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? '')), [sorted, held]);
  const total = list.itemCount;
  const got = total - list.openCount;

  const onToggle = useCallback(
    (item: ListItem, isDone: boolean) => {
      if (isDone) {
        hold(item.id);
        navigator.vibrate?.(10);
      } else {
        release(item.id);
      }
      void toggleItem(listId, item.id, isDone, meId);
    },
    [hold, release, listId, meId],
  );

  const finish = async () => {
    const ok = await confirmDialog({
      title: 'Clear the trolley?',
      body: `The ${got === 1 ? 'ticked item comes' : `${got} ticked items come`} off the list, ready for next time.`,
      confirmLabel: 'Clear and finish',
      cancelLabel: 'Not yet',
    });
    if (!ok) return;
    void clearDone(listId);
    onClose();
  };

  return (
    <>
      <div className="lists-shop__head">
        <IconButton label="Leave shopping mode" variant="solid" onClick={onClose}>
          <X size={22} />
        </IconButton>
        <div className="lists-shop__titles">
          <h1>
            <span aria-hidden>{list.icon}</span> {list.name}
          </h1>
          <span className="muted tabular">{total ? `${got} of ${total} in the trolley` : 'Nothing on the list'}</span>
        </div>
        {awake && (
          <span className="lists-shop__awake" title="The screen will stay on while you shop">
            <Sun size={15} aria-hidden />
            Screen stays on
          </span>
        )}
      </div>
      <div className="lists-progress lists-progress--thick" role="progressbar" aria-label="In the trolley" aria-valuemin={0} aria-valuemax={total} aria-valuenow={got}>
        <span style={{ width: `${total ? (got / total) * 100 : 0}%` }} />
      </div>
      <OfflineBanner large />

      <div className="lists-shop__body">
        {total === 0 && <EmptyState level={2} icon="🧺" title="Nothing to buy" body="Enjoy it while it lasts." action={<Button onClick={onClose}>Back to the list</Button>} />}

        {total > 0 && groups.length === 0 && (
          <EmptyState
            level={2}
            icon="🛍️"
            title="That's the lot"
            body="Everything is in the trolley. Straight to the tills."
            action={
              <Button variant="primary" size="lg" onClick={finish}>
                Clear and finish
              </Button>
            }
          />
        )}

        {groups.map((g) => (
          <div role="group" key={g.section || '∅'} className="lists-shop__group" aria-label={g.title ?? 'Items'}>
            {g.title && <h2 className="lists-shop__aisle">{g.title}</h2>}
            <ul className="lists-shop__rows">
              {g.items.map((item) => (
                <ShopRow key={rowKey(item)} item={item} color={list.color} leaving={leaving.has(item.id)} onToggle={onToggle} />
              ))}
            </ul>
          </div>
        ))}

        {done.length > 0 && (
          <div role="group" className="lists-shop__group lists-shop__group--done" aria-label="In the trolley">
            <button type="button" className="lists-done__toggle lists-shop__donetoggle" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
              <ChevronRight size={20} className={clsx('lists-done__chev', showDone && 'is-open')} aria-hidden />
              In the trolley ({done.length})
            </button>
            {showDone && (
              <ul className="lists-shop__rows">
                {done.map((item) => (
                  <ShopRow key={rowKey(item)} item={item} color={list.color} onToggle={onToggle} />
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </>
  );
}

function ShopRow({ item, color, leaving, onToggle }: { item: ListItem; color: string; leaving?: boolean; onToggle(item: ListItem, done: boolean): void }) {
  return (
    <li className={clsx('lists-shop__row', item.done && 'is-done', leaving && 'is-leaving')}>
      <div className="lists-shop__rowinner">
        <Checkbox
          checked={item.done}
          onChange={(v) => onToggle(item, v)}
          color={color}
          label={
            <span className="lists-shop__label">
              <span className="lists-shop__main">
                <span className="lists-row__text">
                  <span>{item.text}</span>
                </span>
                {item.quantity && <span className="lists-row__qty">{item.quantity}</span>}
              </span>
              {item.notes && <span className="lists-shop__notes">{item.notes}</span>}
            </span>
          }
        />
      </div>
    </li>
  );
}
