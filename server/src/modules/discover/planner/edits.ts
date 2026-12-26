/**
 * Changing one thing about a plan. Every edit rebuilds the timeline (travel, opening hours, the return home and
 * the totals) from the stops that stay, keeping their ids, and only accepts the result if it still satisfies
 * everything the household asked for. When nothing valid fits, the plan is left exactly as it was and the
 * message says which constraint got in the way. Locked stops are never replaced.
 */
import type { PlanEditKind, PlanOption, PlanRequest } from '@homewick/shared';
import { pounds } from './costs.js';
import { buildTimeline, excludedBecause, mealRank, scorePlace, type EngineInput } from './engine.js';
import { isMealPlace, WALKING, type PlannerPlace } from './model.js';
import { estimateLeg } from './travel.js';

export interface EditOutcome {
  option: PlanOption | null;
  request: PlanRequest;
  message: string;
}

type Role = 'main' | 'meal' | 'extra';
export interface Current {
  places: PlannerPlace[];
  roles: Role[];
  ids: string[];
  locked: boolean[];
}

export function current(option: PlanOption, byId: Map<string, PlannerPlace>): Current | null {
  const stops = option.stops.filter((s) => s.kind !== 'home' && s.placeId);
  const places = stops.map((s) => byId.get(s.placeId!));
  if (places.some((p) => !p)) return null; // a stop's source has gone: handled by the recheck, not by an edit
  let mainSeen = false;
  const roles = stops.map((s) => {
    if (s.kind === 'meal') return 'meal' as const;
    if (!mainSeen) { mainSeen = true; return 'main' as const; }
    return 'extra' as const;
  });
  return { places: places as PlannerPlace[], roles, ids: stops.map((s) => s.id), locked: stops.map((s) => s.locked) };
}

function rebuild(c: Current, input: EngineInput, seed: string): PlanOption | null {
  const tl = buildTimeline(c.places.map((place, i) => ({ place, role: c.roles[i]! })), input, seed, c.ids);
  if (!tl.ok) return null;
  tl.option.stops.forEach((s) => { const i = c.ids.indexOf(s.id); if (i >= 0) s.locked = c.locked[i]!; });
  return tl.option;
}

const total = (o: PlanOption) => o.money.confirmedMinor + o.money.estimatedMinor;

/** Replacement candidates for a slot, best first. */
export function alternativesFor(c: Current, index: number, input: EngineInput, extra: (p: PlannerPlace) => boolean = () => true): PlannerPlace[] {
  const role = c.roles[index]!;
  const used = new Set(c.places.map((p) => p.id));
  const anchor = c.places[index === 0 ? 1 : index - 1] ?? c.places[index]!;
  const near = (p: PlannerPlace) => {
    if (index === 0) return true;
    if (anchor.latitude === null || p.latitude === null) return false;
    return estimateLeg({ latitude: anchor.latitude, longitude: anchor.longitude! }, { latitude: p.latitude, longitude: p.longitude! }, input.request.transport).minutes <= 25;
  };
  return input.places
    .filter((p) => !used.has(p.id) && (role === 'meal' ? isMealPlace(p) : !isMealPlace(p) && !p.event?.placeId) && excludedBecause(p, input, role) === null && near(p) && extra(p))
    .sort((a, b) => (role === 'meal' ? mealRank(a, input, legFrom(anchor, a, input)) - mealRank(b, input, legFrom(anchor, b, input)) : scorePlace(b, input) - scorePlace(a, input)) || a.id.localeCompare(b.id));
}

function legFrom(a: PlannerPlace, b: PlannerPlace, input: EngineInput) {
  return estimateLeg({ latitude: a.latitude ?? 0, longitude: a.longitude ?? 0 }, { latitude: b.latitude ?? 0, longitude: b.longitude ?? 0 }, input.request.transport);
}

/** Try each alternative in turn; the first that rebuilds into a valid plan wins. */
function replaceAt(c: Current, index: number, input: EngineInput, seed: string, extra?: (p: PlannerPlace) => boolean, better?: (o: PlanOption) => boolean): PlanOption | null {
  for (const alt of alternativesFor(c, index, input, extra).slice(0, 12)) {
    const next: Current = { ...c, places: c.places.map((p, i) => (i === index ? alt : p)), ids: [...c.ids], locked: [...c.locked] };
    const o = rebuild(next, input, seed);
    if (o && (!better || better(o))) return o;
  }
  return null;
}

/** Make every unlocked stop satisfy the (changed) request, replacing those that no longer do. */
export function conform(c: Current, input: EngineInput, seed: string, what: string): { option: PlanOption | null; message: string } {
  let working = { ...c, places: [...c.places] };
  const replaced: string[] = [];
  for (let i = 0; i < working.places.length; i++) {
    const why = excludedBecause(working.places[i]!, input, working.roles[i]!);
    if (why === null) continue;
    if (working.locked[i]) return { option: null, message: `${working.places[i]!.name} is locked and is ${why}, so the plan is unchanged. Unlock it to let Ember find another.` };
    const o = replaceAt(working, i, input, seed);
    if (!o) {
      // An extra stop can simply go.
      if (working.roles[i] === 'extra') {
        working = { places: working.places.filter((_, k) => k !== i), roles: working.roles.filter((_, k) => k !== i), ids: working.ids.filter((_, k) => k !== i), locked: working.locked.filter((_, k) => k !== i) };
        i--;
        continue;
      }
      return { option: null, message: `Nothing else nearby fits ${what} in place of ${working.places[i]!.name}, so the plan is unchanged.` };
    }
    const newPlace = o.stops.find((s) => s.id === working.ids[i])?.placeId;
    replaced.push(`${working.places[i]!.name} → ${o.stops.find((s) => s.id === working.ids[i])?.title ?? 'another stop'}`);
    working = { ...working, places: working.places.map((p, k) => (k === i ? input.places.find((x) => x.id === newPlace) ?? p : p)) };
  }
  const option = rebuild(working, input, seed);
  if (!option) return { option: null, message: `The plan no longer fits ${what}, so it is unchanged.` };
  return { option, message: replaced.length ? `Changed for ${what}: ${replaced.join('; ')}.` : `Every stop already suits ${what}.` };
}

export function applyEdit(kind: PlanEditKind, option: PlanOption, input: EngineInput, seed: string, byId: Map<string, PlannerPlace>, target?: { stopId?: string; placeId?: string }): EditOutcome {
  const c = current(option, byId);
  const unchanged = (message: string): EditOutcome => ({ option: null, request: input.request, message });
  if (!c) return unchanged('Some details of this plan have changed at the source. Recheck the plan first.');
  const idx = target?.stopId ? c.ids.indexOf(target.stopId) : -1;

  switch (kind) {
    case 'swap-lunch': {
      const i = c.roles.indexOf('meal');
      if (i < 0) return unchanged('There is no meal stop in this plan to swap.');
      if (c.locked[i]) return unchanged(`${c.places[i]!.name} is locked. Unlock it to swap.`);
      const before = total(option);
      const o = replaceAt(c, i, input, seed);
      if (!o) return unchanged(`No other place to eat nearby fits the time and budget, so lunch stays at ${c.places[i]!.name}.`);
      const after = total(o);
      const diff = after - before;
      return { option: o, request: input.request, message: `Swapped to ${o.stops.find((s) => s.id === c.ids[i])!.title}.${diff < 0 ? ` Saves about ${pounds(-diff)}.` : diff > 0 ? ` About ${pounds(diff)} more.` : ''}` };
    }
    case 'swap-stop': {
      if (idx < 0) return unchanged('That stop is not in this plan.');
      if (c.locked[idx]) return unchanged(`${c.places[idx]!.name} is locked. Unlock it to swap.`);
      if (target?.placeId) {
        const p = byId.get(target.placeId);
        if (!p) return unchanged('That place is not available.');
        const why = excludedBecause(p, input, c.roles[idx]!);
        if (why) return unchanged(`${p.name} cannot go in: ${why}.`);
        const o = rebuild({ ...c, places: c.places.map((x, i) => (i === idx ? p : x)) }, input, seed);
        return o ? { option: o, request: input.request, message: `Swapped to ${p.name}.` } : unchanged(`${p.name} does not fit the times or the budget, so the plan is unchanged.`);
      }
      const o = replaceAt(c, idx, input, seed);
      return o ? { option: o, request: input.request, message: `Swapped to ${o.stops.find((s) => s.id === c.ids[idx])!.title}.` } : unchanged('Nothing else nearby fits here, so the plan is unchanged.');
    }
    case 'remove-stop': {
      if (idx < 0) return unchanged('That stop is not in this plan.');
      if (c.locked[idx]) return unchanged(`${c.places[idx]!.name} is locked.`);
      if (c.roles[idx] === 'main' && c.places.length === 1) return unchanged('This is the only stop. Pick another plan instead.');
      const next: Current = { places: c.places.filter((_, i) => i !== idx), roles: c.roles.filter((_, i) => i !== idx), ids: c.ids.filter((_, i) => i !== idx), locked: c.locked.filter((_, i) => i !== idx) };
      if (!next.roles.includes('main')) next.roles[next.roles.findIndex((r) => r !== 'meal')] = 'main';
      const o = next.roles.includes('main') ? rebuild(next, input, seed) : null;
      return o ? { option: o, request: input.request, message: `Removed ${c.places[idx]!.name}.` } : unchanged('Without that stop the plan does not work, so it is unchanged.');
    }
    case 'less-walking': {
      const request = { ...input.request, requirements: { ...input.request.requirements, lessWalking: true } };
      const r = conform(c, { ...input, request }, seed, 'less walking');
      return { option: r.option, request: r.option ? request : input.request, message: r.message };
    }
    case 'bring-the-dog': {
      const request = { ...input.request, requirements: { ...input.request.requirements, dog: true } };
      const r = conform(c, { ...input, request }, seed, 'the dog');
      return { option: r.option, request: r.option ? request : input.request, message: r.message };
    }
    case 'rain': {
      const request = { ...input.request, requirements: { ...input.request.requirements, indoorOnly: true } };
      const r = conform(c, { ...input, request }, seed, 'a rainy day');
      if (!r.option) return { option: null, request: input.request, message: `${r.message} Try the rainy-day alternative${option.rainyAlternative ? ` (${option.rainyAlternative.title})` : ''} instead.` };
      return { option: r.option, request, message: r.message.replace('Changed for a rainy day', 'Plan B, indoors') };
    }
    case 'cheaper': {
      const before = total(option);
      // Try the most expensive unlocked stops first.
      const order = c.places.map((p, i) => ({ i, cost: option.money.lines.filter((l) => l.stopId === c.ids[i]).reduce((a, l) => a + (l.amountMinor ?? 0), 0) }))
        .filter((x) => !c.locked[x.i] && x.cost > 0)
        .sort((a, b) => b.cost - a.cost);
      for (const { i } of order) {
        const o = replaceAt(c, i, input, seed, undefined, (cand) => total(cand) < before && cand.money.unknown.length <= option.money.unknown.length);
        if (o) return { option: o, request: input.request, message: `Swapped ${c.places[i]!.name} for ${o.stops.find((s) => s.id === c.ids[i])!.title}. Saves about ${pounds(before - total(o))}.` };
        if (c.roles[i] === 'extra') {
          const next: Current = { places: c.places.filter((_, k) => k !== i), roles: c.roles.filter((_, k) => k !== i), ids: c.ids.filter((_, k) => k !== i), locked: c.locked.filter((_, k) => k !== i) };
          const o2 = rebuild(next, input, seed);
          if (o2 && total(o2) < before) return { option: o2, request: input.request, message: `Dropped ${c.places[i]!.name}. Saves about ${pounds(before - total(o2))}.` };
        }
      }
      return unchanged(before === 0 ? 'This plan is already free to get in.' : 'Nothing cheaper fits the same time and place, so the plan is unchanged.');
    }
    default:
      return unchanged('That change is not available here.');
  }
}

/** Walking-heavy stops, for the less-walking chip's label. */
export const walks = (o: PlanOption) => o.stops.some((s) => s.category && WALKING.has(s.category));
