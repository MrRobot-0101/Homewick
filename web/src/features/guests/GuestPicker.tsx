import { useId, useState, type KeyboardEvent } from 'react';
import { Plus, UserRound, X } from 'lucide-react';
import type { ID } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { toastError } from '../../ui';
import { useGuestMap, useGuestMutations, useGuests } from './data';
import { filterGuests, guestOnEnter, MAX_GUEST_NAME, newGuestName } from './filter';
import './guests.css';

/**
 * Guests for an event: chips for the ones coming, and a small box that finds saved guests as you type (that is local
 * data, so searching as you type is fine). Adults can add a new name; children can only pick people already saved.
 */
export function GuestPicker({ value, onChange }: { value: ID[]; onChange: (ids: ID[]) => void }) {
  const { isAdult } = useAuth();
  const guests = useGuests();
  const byId = useGuestMap();
  const { create } = useGuestMutations();
  const [text, setText] = useState('');
  const [focused, setFocused] = useState(false);
  /** The row of the list the arrow keys are on; -1 for none. */
  const [active, setActive] = useState(-1);
  const listId = useId();

  const matches = filterGuests(guests, text, value);
  const fresh = isAdult ? newGuestName(guests, text) : null;
  const open = focused && (matches.length > 0 || fresh !== null);
  const rows = matches.length + (fresh !== null ? 1 : 0);
  const at = open && active < rows ? active : -1;
  const intoView = (row: HTMLLIElement | null) => row?.scrollIntoView?.({ block: 'nearest' });

  const type = (next: string) => {
    setText(next);
    setActive(-1);
  };
  const pick = (id: ID) => {
    onChange([...value, id]);
    type('');
  };
  const add = (name: string) => {
    create.mutate(
      { name },
      {
        onSuccess: (g) => {
          onChange(value.includes(g.id) ? value : [...value, g.id]);
          type('');
        },
        onError: toastError,
      },
    );
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape' && text) {
      e.stopPropagation();
      type('');
    }
    if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      setActive(e.key === 'ArrowDown' ? (at + 1) % rows : (at <= 0 ? rows : at) - 1);
    }
    if (e.key !== 'Enter') return;
    // Enter must not save the whole event form.
    e.preventDefault();
    if (at >= 0) {
      if (at < matches.length) pick(matches[at]!.id);
      else if (fresh !== null && !create.isPending) add(fresh);
      return;
    }
    const next = guestOnEnter(guests, text, value, isAdult);
    if (!next) return;
    if ('pick' in next) pick(next.pick);
    else if (!create.isPending) add(next.add);
  };

  if (!isAdult && guests.length === 0 && value.length === 0) return null;

  return (
    <div className="guests">
      {value.length > 0 && (
        <ul className="guests__chips" aria-label="Guests coming">
          {value.map((id) => (
            <li key={id} className="guests__chip">
              <UserRound size={15} aria-hidden="true" />
              <span>{byId.get(id)?.name ?? 'Guest'}</span>
              <button type="button" className="guests__remove" aria-label={`Take ${byId.get(id)?.name ?? 'this guest'} off`} onClick={() => onChange(value.filter((x) => x !== id))}>
                <X size={14} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="guests__box">
        <input
          type="text"
          className="h-input"
          value={text}
          onChange={(e) => type(e.target.value)}
          onFocus={() => {
            setFocused(true);
            setActive(-1);
          }}
          onBlur={() => window.setTimeout(() => setFocused(false), 120)}
          onKeyDown={onKey}
          placeholder={isAdult ? 'Add a guest — type a name' : 'Pick a saved guest'}
          aria-label="Find or add a guest"
          aria-controls={listId}
          aria-expanded={open}
          aria-activedescendant={at >= 0 ? `${listId}-${at}` : undefined}
          role="combobox"
          aria-autocomplete="list"
          maxLength={MAX_GUEST_NAME}
          autoComplete="off"
          enterKeyHint="done"
        />
        {open && (
          <ul className="guests__list" id={listId} role="listbox">
            {matches.map((g, i) => (
              <li key={g.id} id={`${listId}-${i}`} ref={at === i ? intoView : undefined} role="option" aria-selected={at === i}>
                <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(g.id)}>
                  <UserRound size={16} aria-hidden="true" />
                  {g.name}
                </button>
              </li>
            ))}
            {fresh && (
              <li id={`${listId}-${matches.length}`} ref={at === matches.length ? intoView : undefined} role="option" aria-selected={at === matches.length}>
                <button type="button" className="guests__new" onMouseDown={(e) => e.preventDefault()} onClick={() => add(fresh)} disabled={create.isPending}>
                  <Plus size={16} aria-hidden="true" />
                  Add “{fresh}” as a guest
                </button>
              </li>
            )}
          </ul>
        )}
      </div>
    </div>
  );
}
