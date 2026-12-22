import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CLOSE_AFTER_MS, openEvent, setOpenEvent } from './openEvent';

let page: EventTarget;
let dialog: object | null;
const send = (type: string, key?: string) => page.dispatchEvent(Object.assign(new Event(type), { key }));

beforeEach(() => {
  vi.useFakeTimers();
  page = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
  dialog = null;
  vi.stubGlobal('window', page);
  vi.stubGlobal('document', { querySelector: () => dialog });
});
afterEach(() => {
  setOpenEvent(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('closes by itself, counting from the last touch', () => {
  setOpenEvent('today|a');
  vi.advanceTimersByTime(CLOSE_AFTER_MS - 1);
  expect(openEvent()).toBe('today|a');
  send('pointerdown');
  vi.advanceTimersByTime(CLOSE_AFTER_MS - 1);
  expect(openEvent()).toBe('today|a');
  vi.advanceTimersByTime(1);
  expect(openEvent()).toBeNull();
});

it('gives an event opened later its own full time', () => {
  setOpenEvent('today|a');
  vi.advanceTimersByTime(CLOSE_AFTER_MS - 1);
  setOpenEvent('upcoming|2026-06-17');
  vi.advanceTimersByTime(CLOSE_AFTER_MS - 1);
  expect(openEvent()).toBe('upcoming|2026-06-17');
});

it('closes on Escape, but not while a dialog is up', () => {
  setOpenEvent('today|a');
  dialog = {};
  send('keydown', 'Escape');
  expect(openEvent()).toBe('today|a');
  dialog = null;
  send('keydown', 'Escape');
  expect(openEvent()).toBeNull();
});
