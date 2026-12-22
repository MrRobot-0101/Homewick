import { useEffect } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

/** Router state on a search result's link: the headings or labels to jump to (none: the page itself). */
export interface JumpState {
  jumpTo: readonly string[];
}

/** A page may still be loading its own answers on a slow connection; after this it is not coming. */
const WAIT_MS = 8_000;
/** How long the page is kept lined up while the parts above the setting are still filling in. */
const SETTLE_MS = 1_500;
const HIGHLIGHT_MS = 3_000;

/** The person has started doing something else: leave the page to them. */
const DOING = ['pointerdown', 'keydown', 'wheel', 'touchmove'] as const;

const LABELS = 'h2, h3, summary, .h-field__label, .loc-field__label, .h-switch__text label, .h-check__label, .set-linkrow strong';
const same = (a: string | null | undefined, b: string) => (a ?? '').replace(/\s+/g, ' ').trim() === b;

/** The block on the page that a heading or label belongs to, or null while it is not there. */
export function findSetting(page: ParentNode, names: readonly string[]): HTMLElement | null {
  for (const name of names) {
    const block =
      [...page.querySelectorAll<HTMLElement>('section[aria-label]')].find((el) => same(el.getAttribute('aria-label'), name)) ??
      [...page.querySelectorAll<HTMLElement>(LABELS)].find((el) => same(el.textContent, name))?.closest<HTMLElement>('.h-switch, .h-field, .loc-field, .h-check, .set-linkrow, .h-section-title, section');
    if (block) return block;
  }
  return null;
}

/** Focus without scrolling: the setting's own control, unless that would bring up a phone's keyboard; else the block, which reads its name out. */
function focusOn(block: HTMLElement) {
  const control = block.matches('.h-switch, .h-check, label.h-field') ? block.querySelector<HTMLElement>('[role="switch"], input, select, textarea') : block.matches('a, button') ? block : null;
  const typing = control?.matches('textarea, input:not([type="checkbox"]):not([type="time"])') && window.matchMedia('(pointer: coarse)').matches;
  if (control && !typing) {
    control.focus({ preventScroll: true });
    if (document.activeElement === control) return;
  }
  if (!block.hasAttribute('tabindex')) {
    block.tabIndex = -1;
    block.addEventListener('blur', () => block.removeAttribute('tabindex'), { once: true });
  }
  block.focus({ preventScroll: true });
}

/**
 * After a search result is followed: brings its setting into view, moves focus to it and marks it for a moment. Until
 * it is on the page (or if it never is) focus is on the page's title. Stops as soon as the person does anything else.
 */
export function useJumpToSetting() {
  const location = useLocation();
  // Going back or reloading keeps the state, but must not move the page again.
  const followed = useNavigationType() !== 'POP';
  const names = followed ? (location.state as JumpState | null)?.jumpTo : undefined;

  useEffect(() => {
    const page = document.querySelector<HTMLElement>('.set-pane');
    if (!names || !page) return;
    let block: HTMLElement | null = null;
    let settle: number | undefined;
    let fade: number | undefined;

    const show = () => {
      if (!block?.isConnected) {
        block = findSetting(page, names);
        if (!block) return;
        for (let d = block.closest('details'); d; d = d.parentElement?.closest('details') ?? null) d.open = true;
        block.dataset.found = '';
        focusOn(block);
        window.clearTimeout(settle);
        window.clearTimeout(fade);
        settle = window.setTimeout(stop, SETTLE_MS);
        fade = window.setTimeout(unmark, HIGHLIGHT_MS);
      }
      block.scrollIntoView({ block: block.offsetHeight > window.innerHeight * 0.6 ? 'start' : 'center' });
    };
    const unmark = () => {
      if (block) delete block.dataset.found;
    };
    const watch = new MutationObserver(show);
    const giveUp = window.setTimeout(stop, WAIT_MS);
    function stop() {
      watch.disconnect();
      window.clearTimeout(giveUp);
      window.clearTimeout(settle);
      for (const e of DOING) window.removeEventListener(e, stop, true);
    }

    // Enter chose the result and may still be down. Its repeats must not press the switch that gets the focus, nor count
    // as doing something else (so this listens before `stop` does).
    const heldEnter = (e: KeyboardEvent) => {
      if (e.key !== 'Enter') return;
      if (e.type === 'keydown' && e.repeat) {
        e.preventDefault();
        e.stopImmediatePropagation();
      } else released();
    };
    const released = () => {
      window.removeEventListener('keydown', heldEnter, true);
      window.removeEventListener('keyup', heldEnter, true);
    };
    window.addEventListener('keydown', heldEnter, true);
    window.addEventListener('keyup', heldEnter, true);

    for (const e of DOING) window.addEventListener(e, stop, { capture: true, passive: true });
    show();
    const title = page.querySelector<HTMLElement>('.set-page__titles h1');
    if (!block && title) focusOn(title);
    if (names.length) watch.observe(page, { childList: true, subtree: true });
    return () => {
      stop();
      released();
      window.clearTimeout(fade);
      unmark();
    };
    // Each click on a result is a new location, so choosing the same one twice jumps again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);
}
