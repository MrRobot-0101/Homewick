import { useEffect, useRef, useState } from 'react';
import { Check, PartyPopper } from 'lucide-react';
import clsx from 'clsx';
import type { ID, ListItem, ListWithItems } from '@homewick/shared';
import { useSettings } from '../../../lib/hooks';
import { useListItemToggle } from '../data';
import { FitList } from '../fit';
import { showNotice } from '../kiosk';
import { Quiet } from './Panel';

/** How long a just-ticked item stays on screen (struck through, tappable to undo) before it slips away. */
const LINGER_MS = 5000;

/** Names this long would be squeezed by a quantity beside them. */
export const longName = (text: string): boolean => text.length > 14;

function ListBlock({ list }: { list: ListWithItems }) {
  const toggle = useListItemToggle();
  const lookOnly = useSettings()?.display.lookOnly === true;
  const [recent, setRecent] = useState<ReadonlySet<ID>>(() => new Set());
  const timers = useRef(new Map<ID, number>());

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach((t) => window.clearTimeout(t));
  }, []);

  const forget = (id: ID) => {
    window.clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setRecent((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  const onTap = (item: ListItem) => {
    if (item.done) {
      forget(item.id);
      toggle.mutate({ listId: list.id, itemId: item.id, done: false }, { onError: () => showNotice('Couldn’t undo that — try again in a moment') });
      return;
    }
    setRecent((prev) => new Set(prev).add(item.id));
    window.clearTimeout(timers.current.get(item.id));
    timers.current.set(
      item.id,
      window.setTimeout(() => forget(item.id), LINGER_MS),
    );
    toggle.mutate(
      { listId: list.id, itemId: item.id, done: true },
      {
        onError: () => {
          forget(item.id);
          showNotice('Couldn’t tick that off — try again in a moment');
        },
      },
    );
  };

  const remaining = list.items.filter((i) => !i.done).length;
  const shown = list.items.filter((i) => !i.done || recent.has(i.id));
  const noun = list.type === 'shopping' ? 'to get' : 'to do';

  return (
    <div className="wd-list">
      <header className="wd-panel__head">
        <h2 className="wd-panel__title">
          {list.icon && (
            <span className="wd-list__icon" aria-hidden>
              {list.icon}
            </span>
          )}
          {list.name}
        </h2>
        <span className="wd-panel__meta">{remaining === 0 ? 'All done' : `${remaining} ${noun}`}</span>
      </header>
      {shown.length === 0 ? (
        <Quiet icon={<PartyPopper aria-hidden />}>{list.type === 'shopping' ? 'Nothing to buy' : 'Everything ticked off'}</Quiet>
      ) : (
        <FitList
          className="wd-list__items"
          items={shown}
          getKey={(i) => i.id}
          more={(n) => <span className="wd-more">+{n} more</span>}
        >
          {(item) => {
            const content = (
              <>
                <span className="wd-item__tick">{item.done && <Check aria-hidden strokeWidth={3} />}</span>
                {item.quantity && longName(item.text) ? (
                  // A long name gets the whole width and the quantity moves under it, so similar products stay tellable apart.
                  <span className="wd-item__body">
                    <span className="wd-item__text">{item.text}</span>
                    <span className="wd-item__qty wd-item__qty--under">{item.quantity}</span>
                  </span>
                ) : (
                  <>
                    <span className="wd-item__text">{item.text}</span>
                    {item.quantity && <span className="wd-item__qty">{item.quantity}</span>}
                  </>
                )}
              </>
            );
            return lookOnly ? (
              <span className={clsx('wd-item', 'is-static', item.done && 'is-done')}>{content}</span>
            ) : (
              <button type="button" className={clsx('wd-item', item.done && 'is-done')} aria-pressed={item.done} onClick={() => onTap(item)}>
                {content}
              </button>
            );
          }}
        </FitList>
      )}
    </div>
  );
}

/** The pinned lists (usually the shopping list): what's still open, tappable to tick off. */
export function ListsPanel({ lists, wide }: { lists: ListWithItems[]; wide: boolean }) {
  return (
    <section className={clsx('wd-panel', 'wd-panel--lists', lists.length > 1 && 'wd-panel--lists-multi', wide && 'is-wide')}>
      {lists.map((list) => (
        <ListBlock key={list.id} list={list} />
      ))}
    </section>
  );
}
