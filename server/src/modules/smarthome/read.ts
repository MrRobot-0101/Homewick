/**
 * Turning Home Assistant's raw states into the friendly shapes of the contract.
 * Pure functions; nothing here leaves a Home Assistant identifier in its result.
 */
import type { IsoDateTime, SmartHeatingMode, SmartHeatingZone, SmartHotWater, SmartLight, SmartOpening, SmartOpeningKind } from '@homewick/shared';
import { domainOf } from './discover.js';
import { numberOf, roundTo, toKwh, toPounds, toWatts } from './energy.js';
import type { HaState } from './ha.js';
import type { Boost } from './runtime.js';
import type { Thing } from './store.js';

export const isAvailable = (s: HaState | null | undefined): s is HaState => Boolean(s) && s!.state !== 'unavailable' && s!.state !== 'unknown';

const numAttr = (s: HaState, key: string): number | null => {
  const v = s.attributes[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
};
const listAttr = (s: HaState, key: string): string[] => {
  const v = s.attributes[key];
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
};

const sinceOf = (s: HaState | null): IsoDateTime | null => {
  if (!s) return null;
  const t = Date.parse(s.last_changed);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

/* ───────────── Lights and switches ───────────── */

export function readLight(thing: Thing, s: HaState | null): SmartLight {
  const available = isAvailable(s);
  const on = available && s.state === 'on';
  const base = { id: thing.id, name: thing.name, roomId: thing.roomId, on, available };
  // A plug with a lamp on it is shown as a (plain on/off) light.
  if (thing.kind !== 'light' || !s) return { ...base, kind: thing.kind === 'light' || thing.lamp ? 'light' : 'switch', dimmable: false, brightness: null, colourTemp: null };
  const modes = listAttr(s, 'supported_color_modes');
  const dimmable = modes.some((m) => m !== 'onoff');
  const raw = numAttr(s, 'brightness');
  const min = numAttr(s, 'min_color_temp_kelvin');
  const max = numAttr(s, 'max_color_temp_kelvin');
  return {
    ...base,
    kind: 'light',
    dimmable,
    brightness: on && dimmable && raw !== null ? Math.min(100, Math.max(1, Math.round((raw / 255) * 100))) : null,
    colourTemp: modes.includes('color_temp') && min !== null && max !== null && max > min ? { kelvin: on ? numAttr(s, 'color_temp_kelvin') : null, min, max } : null,
  };
}

/* ───────────── Heating ───────────── */

const modeOf = (hvac: string): SmartHeatingMode => (hvac === 'off' ? 'off' : hvac === 'auto' || hvac === 'heat_cool' ? 'auto' : 'heat');

/** Which of Home Assistant's own modes stands for each friendly mode on this device; null = not offered. */
export function hvacModeFor(s: HaState, mode: SmartHeatingMode): string | null {
  const offered = listAttr(s, 'hvac_modes');
  if (mode === 'off') return offered.includes('off') ? 'off' : null;
  if (mode === 'heat') return offered.includes('heat') ? 'heat' : null;
  return offered.includes('auto') ? 'auto' : offered.includes('heat_cool') ? 'heat_cool' : null;
}

export function readHeating(thing: Thing, s: HaState | null, unit: string, boost: Boost | undefined): SmartHeatingZone {
  const available = isAvailable(s);
  const min = (s && numAttr(s, 'min_temp')) ?? (unit === '°F' ? 45 : 5);
  const max = (s && numAttr(s, 'max_temp')) ?? (unit === '°F' ? 95 : 30);
  const deviceStep = s ? numAttr(s, 'target_temp_step') : null;
  const mode = available ? modeOf(s.state) : 'off';
  const action = s && typeof s.attributes.hvac_action === 'string' ? s.attributes.hvac_action : null;
  const presets = s ? listAttr(s, 'preset_modes') : [];
  const boosting = available && s.attributes.preset_mode === 'boost';
  return {
    id: thing.id,
    name: thing.name,
    roomId: thing.roomId,
    available,
    current: s ? numAttr(s, 'current_temperature') : null,
    target: available ? numAttr(s, 'temperature') : null,
    min,
    max,
    step: deviceStep !== null && deviceStep >= 1 ? 1 : 0.5,
    unit,
    on: available && mode !== 'off',
    heatingNow: !available || action === null ? null : action === 'heating' || action === 'preheating',
    mode,
    modes: s ? (['off', 'heat', 'auto'] as const).filter((m) => hvacModeFor(s, m) !== null) : [],
    boost: { available: presets.includes('boost'), active: boosting, until: boosting && boost ? new Date(boost.until).toISOString() : null },
  };
}

export function readHotWater(thing: Thing, s: HaState | null, unit: string): SmartHotWater {
  const available = isAvailable(s);
  return {
    id: thing.id,
    name: thing.name,
    roomId: thing.roomId,
    available,
    on: available && s.state !== 'off',
    current: s ? numAttr(s, 'current_temperature') : null,
    target: s ? numAttr(s, 'temperature') : null,
    unit,
  };
}

/* ───────────── Doors, windows, locks ───────────── */

export function readOpening(thing: Thing, s: HaState | null): SmartOpening {
  const kind = thing.kind as SmartOpeningKind;
  const base = { id: thing.id, name: thing.name, roomId: thing.roomId, kind, since: sinceOf(s) };
  if (!isAvailable(s)) return { ...base, available: false, open: false, stateText: 'No signal' };
  const domain = domainOf(thing.entityId);
  let open = false;
  let stateText = 'Closed';
  if (kind === 'alarm') {
    const st = s.state;
    open = st === 'triggered';
    stateText = st === 'disarmed' ? 'Not set' : st === 'triggered' ? 'Going off' : st === 'arming' ? 'Setting' : st === 'pending' ? 'About to go off' : st.startsWith('armed') ? 'Set' : 'Not set';
  } else if (kind === 'lock') {
    if (domain === 'binary_sensor') open = s.state === 'on';
    else open = s.state !== 'locked';
    stateText = s.state === 'jammed' ? 'Jammed' : open ? 'Unlocked' : 'Locked';
  } else {
    open = domain === 'cover' ? s.state !== 'closed' : s.state === 'on';
    stateText = open ? 'Open' : 'Closed';
  }
  return { ...base, available: true, open, stateText };
}

/* ───────────── People ───────────── */

export function readPerson(s: HaState | null): { home: boolean | null; place: string | null; since: IsoDateTime | null } {
  if (!isAvailable(s)) return { home: null, place: null, since: null };
  if (s.state === 'home') return { home: true, place: null, since: sinceOf(s) };
  return { home: false, place: s.state === 'not_home' ? null : s.state.slice(0, 40), since: sinceOf(s) };
}

/* ───────────── A short reading for the set-up screens ───────────── */

export const formatWatts = (w: number): string => (Math.abs(w) >= 1000 ? `${roundTo(w / 1000, Math.abs(w) >= 10_000 ? 1 : 2)} kW` : `${Math.round(w)} W`);

const sentence = (word: string): string => {
  const text = word.replace(/_/g, ' ').trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
};

export function readingText(thing: Thing, s: HaState | null, unit: string): string {
  if (!s) return 'Not found';
  // A scene that has never been used reports "unknown": that is normal, not a fault.
  if (thing.kind === 'scene' || thing.kind === 'script') return s.state === 'unavailable' ? 'No signal' : '';
  if (!isAvailable(s)) return 'No signal';
  const n = numberOf(s);
  switch (thing.kind) {
    case 'light':
    case 'switch':
      return s.state === 'on' ? 'On' : 'Off';
    case 'heating': {
      const z = readHeating(thing, s, unit, undefined);
      return z.current !== null ? `${z.current}° now${z.on && z.target !== null ? `, set to ${z.target}°` : z.on ? '' : ', off'}` : z.on ? 'On' : 'Off';
    }
    case 'hot_water':
      return s.state === 'off' ? 'Off' : 'On';
    case 'temperature':
      return n !== null ? `${roundTo(n, 1)}°` : '';
    case 'humidity':
    case 'battery':
      return n !== null ? `${Math.round(n)}%` : '';
    case 'power': {
      const w = toWatts(s);
      return w !== null ? formatWatts(w) : '';
    }
    case 'energy':
    case 'gas': {
      const kwh = toKwh(s);
      return kwh !== null ? `${roundTo(kwh, kwh >= 100 ? 0 : 1).toLocaleString('en-GB')} kWh` : '';
    }
    case 'cost': {
      const pounds = toPounds(s);
      return pounds !== null ? `£${pounds.toFixed(2)}` : '';
    }
    case 'door':
    case 'window':
    case 'garage':
    case 'lock':
    case 'alarm':
      return readOpening(thing, s).stateText;
    case 'person': {
      const p = readPerson(s);
      return p.home ? 'Home' : p.place ? `Away (${p.place})` : p.home === false ? 'Away' : '';
    }
    case 'status':
      return sentence(s.state === 'on' ? 'Running' : s.state).slice(0, 30);
  }
}
