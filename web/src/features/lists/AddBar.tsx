import { useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import clsx from 'clsx';
import { CornerDownLeft, Plus, RotateCcw } from 'lucide-react';
import type { ID, ListItem, ListWithItems } from '@homewick/shared';
import { toast } from '../../ui';
import { addOrRevive, useSuggestions } from './data';
import { ADD_PLACEHOLDER, nearDuplicate, splitShoppingText, useDebounced } from './util';

interface Props {
  list: ListWithItems;
  meId: ID | null;
  /** Called with the row key of the item that was just added (or brought back). */
  onAdded(key: string): void;
}

const norm = (s: string) => s.trim().toLowerCase();

/**
 * The fast add bar: type, press Enter, keep typing. Suggestions come from what the family has
 * put on this list before. The text is local state, so realtime refreshes never touch it.
 */
export function AddBar({ list, meId, onAdded }: Props) {
  const [text, setText] = useState('');
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const listboxId = useId();

  const typed = text.trim();
  const q = useDebounced(typed, 160);
  const suggestions = useSuggestions(list.id, q);

  const { open: openTexts, done: doneTexts } = useMemo(() => {
    const open = new Set<string>();
    const done = new Set<string>();
    for (const i of list.items) (i.done ? done : open).add(norm(i.text));
    return { open, done };
  }, [list.items]);

  const options = useMemo(() => {
    if (!typed || !q) return [];
    const seen = new Set<string>();
    const needle = norm(typed);
    return (suggestions.data ?? [])
      .filter((s) => {
        const key = norm(s);
        if (!key || seen.has(key) || openTexts.has(key)) return false;
        // Results for the previous keystroke are shown until the new ones arrive; keep only those that still fit.
        if ((suggestions.isPlaceholderData || q !== typed) && !key.includes(needle)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 6);
  }, [typed, q, suggestions.data, suggestions.isPlaceholderData, openTexts]);

  const showOptions = focused && !dismissed && options.length > 0;
  const activeIndex = showOptions && active < options.length ? active : -1;
  const shopping = list.type === 'shopping';
  // "milk" while "Semi-skimmed milk" is already there: say so, so it isn't bought twice.
  const similar = shopping && typed && !typed.includes(',') ? nearDuplicate(typed, list.items.filter((i) => !i.done).map((i) => i.text)) : null;

  /** Told when "6 eggs" topped up the Eggs already on the list rather than adding a second line. */
  const merged = (item: ListItem) => toast(`Added to ${item.text}${item.quantity ? ` (now ${item.quantity})` : ''}`);

  /** `chosen`: a suggestion, which is one thing as it stands, commas and all. */
  const submit = (value: string, chosen = false) => {
    const raw = value.trim();
    if (!raw) return;
    // On a shopping list, typing "milk, 6 eggs, bread" is three things, as the hint in the box shows.
    const parts = shopping && !chosen ? splitShoppingText(raw) : [raw];
    for (const part of parts) onAdded(addOrRevive(list, part, meId, merged));
    setText('');
    setActive(-1);
    setDismissed(false);
    inputRef.current?.focus();
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (activeIndex >= 0) submit(options[activeIndex], true);
    else submit(text);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && options.length) {
      e.preventDefault();
      setDismissed(false);
      setActive((a) => (a + 1 >= options.length ? -1 : a + 1));
    } else if (e.key === 'ArrowUp' && options.length) {
      e.preventDefault();
      setDismissed(false);
      setActive((a) => (a < 0 ? options.length - 1 : a - 1));
    } else if (e.key === 'Escape' && (showOptions || text)) {
      e.preventDefault();
      if (showOptions) setDismissed(true);
      else setText('');
      setActive(-1);
    }
  };

  return (
    <div className="lists-add">
      <form className={clsx('lists-add__bar', focused && 'is-focused')} onSubmit={onSubmit}>
        <Plus size={20} className="lists-add__plus" aria-hidden />
        <input
          ref={inputRef}
          className="lists-add__input"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setActive(-1);
            setDismissed(false);
          }}
          onKeyDown={onKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder={ADD_PLACEHOLDER[list.type]}
          maxLength={200}
          autoComplete="off"
          autoCorrect="on"
          autoCapitalize="sentences"
          enterKeyHint="enter"
          role="combobox"
          aria-label={`Add to ${list.name}`}
          aria-expanded={showOptions}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={activeIndex >= 0 ? `${listboxId}-${activeIndex}` : undefined}
        />
        {typed && (
          <button type="submit" className="lists-add__go" aria-label="Add" onPointerDown={(e) => e.preventDefault()}>
            <CornerDownLeft size={18} />
          </button>
        )}
      </form>

      {similar && !showOptions && (
        <p className="lists-add__similar" role="status">
          Already on the list: <strong>{similar}</strong>
        </p>
      )}

      {showOptions && (
        <ul className="lists-add__options" id={listboxId} role="listbox" aria-label="Suggestions">
          {options.map((s, i) => {
            const back = list.type === 'shopping' && doneTexts.has(norm(s));
            return (
              <li key={s} id={`${listboxId}-${i}`} role="option" aria-selected={i === activeIndex} className={clsx('lists-add__option', i === activeIndex && 'is-active')} onPointerDown={(e) => e.preventDefault()} onClick={() => submit(s, true)}>
                <span className="lists-add__option-text">
                  <Highlight text={s} match={typed} />
                </span>
                {back && (
                  <span className="lists-add__option-hint">
                    <RotateCcw size={13} /> ticked off
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function Highlight({ text, match }: { text: string; match: string }) {
  const at = match ? text.toLowerCase().indexOf(match.toLowerCase()) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <strong>{text.slice(at, at + match.length)}</strong>
      {text.slice(at + match.length)}
    </>
  );
}
