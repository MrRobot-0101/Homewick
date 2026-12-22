/**
 * A large number pad for typing a PIN on a wall display, where the screen may have no keyboard of its own. It fills the
 * PIN box beside it, which shows dots, and a real keyboard goes on working. It says how many digits are in, never which.
 */
import type { KeyboardEvent, MouseEvent } from 'react';
import { Delete } from 'lucide-react';
import { PIN_RULES } from '@homewick/shared';

/** A finger can be used here. A screen worked only with a mouse, or not at all, keeps the plain box. */
export const hasTouch = (): boolean => typeof window !== 'undefined' && window.matchMedia('(any-pointer: coarse)').matches;

export const addDigit = (pin: string, digit: string): string => (pin + digit).slice(0, PIN_RULES.max);

/** Leave the keyboard where it was: in the PIN box. */
const keepFocus = (e: MouseEvent) => e.preventDefault();

/** `change` takes a function of the PIN so far, so two quick taps never lose a digit. */
export function PinPad({ entered, change }: { entered: number; change: (next: (pin: string) => string) => void }) {
  // Someone who has moved onto the pad with Tab can still type the digits.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (/^\d$/.test(e.key)) change((pin) => addDigit(pin, e.key));
    else if (e.key === 'Backspace') change((pin) => pin.slice(0, -1));
    else return;
    e.preventDefault();
  };
  return (
    <div className="pinpad" role="group" aria-label="Number pad" onKeyDown={onKeyDown} onMouseDown={keepFocus}>
      {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
        <button key={d} type="button" className="pinpad__key" onClick={() => change((pin) => addDigit(pin, d))}>
          {d}
        </button>
      ))}
      <button type="button" className="pinpad__key pinpad__key--word" onClick={() => change(() => '')}>
        Clear
      </button>
      <button type="button" className="pinpad__key" onClick={() => change((pin) => addDigit(pin, '0'))}>
        0
      </button>
      <button type="button" className="pinpad__key pinpad__key--word" aria-label="Delete the last digit" onClick={() => change((pin) => pin.slice(0, -1))}>
        <Delete size={28} aria-hidden />
      </button>
      <span className="sr-only" role="status">
        {entered === 0 ? '' : entered === 1 ? '1 digit entered' : `${entered} digits entered`}
      </span>
    </div>
  );
}
