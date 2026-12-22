import { describe, expect, it } from 'vitest';
import { visibleChange, type ChangeContext } from './changes.js';
import type { HaState } from './ha.js';
import type { Thing } from './store.js';

const AT = '2026-12-07T10:00:00.000Z';
const LATER = '2026-12-07T10:05:00.000Z';
const state = (value: string, attributes: Record<string, unknown> = {}, last_changed = AT): HaState => ({ entity_id: 'x.y', state: value, attributes, last_changed, last_updated: last_changed });
const thing = (kind: Thing['kind'], entityId: string, extra: Partial<Thing> = {}) => ({ id: 't', kind, entityId, name: 'Thing', roomId: null, memberId: null, lamp: false, ...extra }) as Thing;
const ctx: ChangeContext = { unit: '°C', isStale: () => false, personShown: () => true };

describe('what a new state changes on the screens', () => {
  const w = { unit_of_measurement: 'W' };
  const dim = { supported_color_modes: ['hs'], brightness: 128, rgb_color: [1, 2, 3] };
  const zone = { current_temperature: 19, temperature: 20, hvac_modes: ['off', 'heat'], hvac_action: 'idle' };
  const cases: [string, Thing, HaState | null, HaState | null, 'now' | 'reading' | null][] = [
    ['a light switched on', thing('light', 'light.a'), state('off', dim), state('on', dim), 'now'],
    ['a light dimmed', thing('light', 'light.a'), state('on', dim), state('on', { ...dim, brightness: 40 }), 'now'],
    ['a light that lost its signal', thing('light', 'light.a'), state('off', dim), state('unavailable'), 'now'],
    ['only the exact colour of a light', thing('light', 'light.a'), state('on', dim), state('on', { ...dim, rgb_color: [9, 9, 9] }), null],
    ['a door opened', thing('door', 'binary_sensor.a'), state('off'), state('on', {}, LATER), 'now'],
    ['a door sensor’s battery', thing('door', 'binary_sensor.a'), state('off', { battery: 90 }), state('off', { battery: 89 }), null],
    ['a lock unlocked', thing('lock', 'lock.a'), state('locked'), state('unlocked', {}, LATER), 'now'],
    ['an alarm set', thing('alarm', 'alarm_control_panel.a'), state('disarmed'), state('armed_away', {}, LATER), 'now'],
    ['the heating turned up', thing('heating', 'climate.a'), state('heat', zone), state('heat', { ...zone, temperature: 21 }), 'now'],
    ['a heated room warming', thing('heating', 'climate.a'), state('heat', zone), state('heat', { ...zone, current_temperature: 19.5 }), 'reading'],
    ['hot water warming', thing('hot_water', 'water_heater.a'), state('eco', { current_temperature: 40 }), state('eco', { current_temperature: 41 }), 'reading'],
    ['a room a tenth warmer', thing('temperature', 'sensor.a'), state('19.4'), state('19.5'), 'reading'],
    ['a room a hundredth warmer', thing('temperature', 'sensor.a'), state('19.41'), state('19.42'), null],
    ['a meter reading', thing('power', 'sensor.a'), state('400', w), state('412', w), 'reading'],
    ['less than a watt', thing('power', 'sensor.a'), state('400.1', w), state('400.2', w), null],
    ['a running total', thing('energy', 'sensor.a'), state('10.001', { unit_of_measurement: 'kWh' }), state('10.002', { unit_of_measurement: 'kWh' }), 'reading'],
    ['a battery level', thing('battery', 'sensor.a'), state('80'), state('81'), 'reading'],
    ['a sensor that lost its signal', thing('temperature', 'sensor.a'), state('19.4'), state('unavailable'), 'reading'],
    ['somebody coming home', thing('person', 'person.a'), state('not_home'), state('home', {}, LATER), 'now'],
    ['a phone’s coordinates', thing('person', 'person.a'), state('not_home', { latitude: 1 }), state('not_home', { latitude: 2 }), null],
    ['a scene being used', thing('scene', 'scene.a'), state('2026-12-07T09:00:00Z', { entity_id: ['light.a'] }), state('2026-12-07T10:00:00Z', { entity_id: ['light.a'] }), null],
    ['a scene that now changes a lock too', thing('scene', 'scene.a'), state('unknown', { entity_id: ['light.a'] }), state('unknown', { entity_id: ['light.a', 'lock.a'] }), 'now'],
    ['a thing that has gone', thing('light', 'light.a'), state('on', dim), null, 'now'],
  ];
  it.each(cases)('%s', (_what, t, prev, next, expected) => {
    expect(visibleChange(t, prev, next, ctx)).toBe(expected);
  });

  it('says nothing about someone who has not chosen to be shown', () => {
    expect(visibleChange(thing('person', 'person.a'), state('not_home'), state('home', {}, LATER), { ...ctx, personShown: () => false })).toBeNull();
  });

  it('notices an old reading becoming fresh again, though the number is the same', () => {
    const isStale = (s: HaState | null) => s?.last_updated === AT;
    expect(visibleChange(thing('temperature', 'sensor.a'), state('19.4'), state('19.4', {}, LATER), { ...ctx, isStale })).toBe('reading');
  });
});
