import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

/** “What Ember knows about me”: boxes keep what is typed, and are read when saved. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
/** The newest props drawn for each labelled box and button. */
const drawn = vi.hoisted(() => new Map<string, Record<string, any>>());
const saved = vi.hoisted(() => ({ taste: [] as any[], prefs: [] as any[] }));
/** What the server has told the page, and what to call once a save is answered. */
const server = vi.hoisted(() => ({ taste: {} as any, succeed: undefined as undefined | (() => void) }));

/** What each tick box is called, as drawn. */
const ticks = vi.hoisted(() => [] as unknown[]);

vi.mock('../../ui', async () => {
  const { Children, cloneElement, isValidElement } = await import('react');
  return {
    Field: (p: { label: string; hint?: string; error?: string; children: ReactNode }) =>
      Children.map(p.children, (c) => (isValidElement(c) ? cloneElement(c, { field: p.label, hint: p.hint, error: p.error } as object) : c)),
    TextInput: (p: { field: string }) => (drawn.set(p.field, p), null),
    Button: (p: { children: string }) => (drawn.set(p.children, p), null),
    Checkbox: (p: { label: unknown }) => (ticks.push(p.label), null),
    Select: (p: { field: string }) => (drawn.set(p.field, p), null),
    Switch: () => null,
    LoadingBlock: () => null,
    confirmDialog: async () => false,
    toast: () => undefined,
  };
});
vi.mock('../discover/plan/plan.css', () => ({}));
vi.mock('../discover/plan/data', () => {
  const explicit = { interests: [], foodLikes: [], foodDislikes: [], usualSpendMinor: null, transport: null, maxTravelMinutes: null, crowds: null, energy: null, walkingKm: null, accessNeeds: [], pets: null, preferredCompany: [], memberships: [], routines: [], seasonal: [] };
  const taste = { data: { explicit, onboarded: true, inferred: [], forgotten: [], learning: false, householdLearning: false, retention: '' }, isPending: false };
  server.taste = taste;
  const prefs = { q: { data: { enabled: true, frequency: 'weekly', quietStart: '21:00', quietEnd: '08:00', notify: false } }, save: { mutate: () => undefined, mutateAsync: async (p: unknown) => void saved.prefs.push(p) } };
  return {
    useTaste: () => server.taste,
    useTasteChange: () => ({ save: { mutate: (b: unknown, o?: { onSuccess?: () => void }) => ((server.succeed = o?.onSuccess), void saved.taste.push(b)), isPending: false }, act: { mutate: () => undefined } }),
    useProactiveSettings: () => prefs,
  };
});

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { EmberKnowsSection } from './EmberKnowsSection';

let first: unknown;
beforeEach(() => (first ??= server.taste));
afterEach(() => {
  server.taste = first;
  drawn.clear();
  ticks.length = 0;
  saved.taste.length = 0;
  saved.prefs.length = 0;
});

const show = () => act(async () => createRoot(page.container()).render(<EmberKnowsSection />));
/** Type a box one key at a time, as a person does: each key adds to what the box shows. */
async function type(label: string, text: string) {
  for (const key of text) await act(async () => drawn.get(label)!.onChange({ target: { value: drawn.get(label)!.value + key } }));
}
const press = () => act(async () => drawn.get('Save')!.onClick());

describe('What Ember knows about me', () => {
  it('keeps commas, spaces and decimal points while they are typed, and reads them on Save', async () => {
    await show();
    await type('Food you love (commas)', 'pizza, pasta');
    await type('Memberships, names only (commas)', 'National Trust');
    await type('Usual spend for an outing (£)', '9.50');
    await type('Comfortable walking (km)', '2.5');
    expect(drawn.get('Food you love (commas)')!.value).toBe('pizza, pasta');
    expect(drawn.get('Usual spend for an outing (£)')!.value).toBe('9.50');
    await press();
    expect(saved.taste.at(-1).explicit).toMatchObject({ foodLikes: ['pizza', 'pasta'], memberships: ['National Trust'], usualSpendMinor: 950, walkingKm: 2.5 });
  });

  it('marks the answers plans do not use yet, and only those', async () => {
    await show();
    const marked = [...drawn].filter(([, p]) => /not used in plans yet/i.test(p.hint ?? '')).map(([label]) => label);
    expect(marked.sort()).toEqual(
      ['Comfortable walking (km)', 'Energy', 'Food you love (commas)', 'Memberships, names only (commas)', 'Usual spend for an outing (£)', 'Weekly routines (commas)'],
    );
    expect(drawn.get('Energy')!.hint).toBe('Moderate and Active: not used in plans yet.');
    // A tick box's mark is part of its own label.
    const words = (node: any): string => (Array.isArray(node) ? node.map(words).join('') : typeof node === 'string' ? node : words(node?.props?.children ?? []));
    const boxes = [...new Set(ticks.map(words))];
    expect(boxes.filter((b) => b.endsWith(' Not used in plans yet')).map((b) => b.replace(' Not used in plans yet', ''))).toEqual(['seating', 'quiet space', 'accessible toilet', 'Often bring a dog']);
    expect(boxes).toEqual(expect.arrayContaining(['step free', 'short walks', 'spring', 'winter']));
    // All four seasons are unused: said once, for the group.
    expect(page.allPropsOf<{ id?: string }>('p').some((p) => p.id === 'ek-seasons-unused')).toBe(true);
  });

  it('saves only what was changed here, and follows the server for the rest', async () => {
    await show();
    // Another device adds a food to avoid while this page is open.
    const from = server.taste;
    server.taste = { ...from, data: { ...from.data, explicit: { ...from.data.explicit, foodDislikes: ['nuts'] } } };
    await type('Food you love (commas)', 'soup');
    expect(drawn.get('Food to avoid (commas)')!.value).toBe('nuts');
    await press();
    expect(saved.taste.at(-1).explicit).toEqual({ foodLikes: ['soup'] });

    // Once saved, the box follows the server again.
    server.taste = { ...from, data: { ...from.data, explicit: { ...from.data.explicit, foodLikes: ['stew'] } } };
    await act(async () => server.succeed!());
    expect(drawn.get('Food you love (commas)')!.value).toBe('stew');
  });

  it('does not leave interests looking chosen after Skip', async () => {
    server.taste = { ...server.taste, data: { ...server.taste.data, onboarded: false } };
    await show();
    // The newest button drawn is the last interest, "Sport".
    const chip = () => page.propsOf<{ 'aria-pressed': boolean; onClick: () => void }>('button');
    await act(async () => chip().onClick());
    expect(chip()['aria-pressed']).toBe(true);
    await act(async () => drawn.get('Skip')!.onClick());
    expect(chip()['aria-pressed']).toBe(false);
    await press();
    expect(saved.taste.at(-1).explicit).toEqual({});
  });

  it('says when it cannot be read, and offers to try again', async () => {
    const refetch = vi.fn();
    server.taste = { data: undefined, isPending: false, isError: true, error: new Error('Can’t reach Homewick'), refetch };
    await show();
    await act(async () => drawn.get('Try again')!.onClick());
    expect(refetch).toHaveBeenCalled();
  });

  it('says what is wrong with a number, and saves nothing until it is put right', async () => {
    await show();
    await type('Comfortable walking (km)', '5 miles');
    await press();
    expect(saved.taste).toEqual([]);
    expect(drawn.get('Comfortable walking (km)')!.error).toMatch(/distance/);
  });

  it('saves quiet hours once the box is left, not on each key', async () => {
    await show();
    for (const value of ['02:00', '20:00', '20:30']) await act(async () => drawn.get('Quiet from')!.onChange({ target: { value } }));
    expect(saved.prefs).toEqual([]);
    expect(drawn.get('Quiet from')!.value).toBe('20:30');
    await act(async () => drawn.get('Quiet from')!.onBlur());
    expect(saved.prefs).toEqual([{ quietStart: '20:30' }]);

    await act(async () => drawn.get('Quiet until')!.onChange({ target: { value: '' } }));
    await act(async () => drawn.get('Quiet until')!.onBlur());
    expect(saved.prefs).toHaveLength(1);
    expect(drawn.get('Quiet until')!.value).toBe('08:00');
  });
});
