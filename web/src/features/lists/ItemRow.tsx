import { memo } from 'react';
import clsx from 'clsx';
import { CalendarDays, GripVertical } from 'lucide-react';
import { labelInName, type ListItem, type Member } from '@homewick/shared';
import { Avatar, Checkbox } from '../../ui';
import type { ReorderHandlers } from './useReorder';
import { dueInfo } from './util';

interface Props {
  item: ListItem;
  color: string;
  assignee: Member | undefined;
  /** Still being saved for the first time — not yet tappable. */
  saving?: boolean;
  /** Playing its exit animation on the way to the ticked group. */
  leaving?: boolean;
  /** Just added: flash once so the eye can find which aisle it landed in. */
  fresh?: boolean;
  reorder?: ReorderHandlers;
  onToggle(item: ListItem, done: boolean): void;
  onOpen(item: ListItem): void;
}

export const ItemRow = memo(function ItemRow({ item, color, assignee, saving, leaving, fresh, reorder, onToggle, onOpen }: Props) {
  const due = item.dueDate ? dueInfo(item.dueDate, item.done) : null;
  return (
    <li className={clsx('lists-row', item.done && 'is-done', leaving && 'is-leaving', saving && 'is-saving', fresh && 'is-fresh')} data-reorder-id={reorder ? item.id : undefined} data-item-id={item.id}>
      <div className="lists-row__inner">
        <div className="lists-row__check">
          <Checkbox checked={item.done} onChange={(v) => onToggle(item, v)} color={color} label={<span className="sr-only">{item.done ? `Untick ${item.text}` : `Tick off ${item.text}`}</span>} />
        </div>
        {/* Named by what it shows, then what it does ("Bananas, 6, edit"); the spaces between parts are not drawn in these flex rows. */}
        <button type="button" className="lists-row__body" onClick={() => onOpen(item)} aria-label={labelInName([item.text, item.quantity, due?.label, item.notes], 'edit')}>
          <span className="lists-row__content">
            <span className="lists-row__main">
              <span className="lists-row__text">
                <span>{item.text}</span>
              </span>{' '}
              {item.quantity && <span className="lists-row__qty">{item.quantity}</span>}
            </span>{' '}
            {(due || item.notes) && (
              <span className="lists-row__meta">
                {due && (
                  <span className={clsx('lists-due', `lists-due--${due.tone}`)}>
                    <CalendarDays size={13} aria-hidden />
                    {due.label}
                  </span>
                )}{' '}
                {item.notes && <span className="lists-row__notes">{item.notes}</span>}
              </span>
            )}
          </span>
          {assignee && <Avatar member={assignee} size={28} />}
        </button>
        {reorder && (
          <button type="button" className="lists-row__handle" aria-label={`Move ${item.text}. Drag, or use the up and down arrow keys`} onPointerDown={reorder.onPointerDown} onKeyDown={reorder.onKeyDown}>
            <GripVertical size={18} aria-hidden />
          </button>
        )}
      </div>
    </li>
  );
});
