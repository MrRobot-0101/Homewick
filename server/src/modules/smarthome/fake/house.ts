/**
 * The house the fake Home Assistant pretends to be: a family home with lights, three
 * heating zones, hot water, a smart meter, solar and a battery, a washing machine watched by
 * a power plug, a dishwasher that reports its own state, door and window sensors, three
 * people — and the usual clutter (diagnostic sensors, config switches, blinds, a camera)
 * that Homewick is expected to leave out.
 */
import type { HaArea, HaDevice, HaEntityEntry, HaState } from '../ha.js';

export interface FakeHouse {
  areas: HaArea[];
  devices: HaDevice[];
  entries: HaEntityEntry[];
  states: HaState[];
}

interface Spec {
  id: string;
  state: string;
  name: string;
  /** Area set on the entity itself. */
  area?: string;
  /** Device the entity belongs to (area inherited from it unless `area` is given). */
  device?: string;
  category?: 'config' | 'diagnostic';
  disabled?: boolean;
  hidden?: boolean;
  /** Not in the entity registry at all (YAML-defined things often are not). */
  unregistered?: boolean;
  attrs?: Record<string, unknown>;
}

const AREAS: [string, string][] = [
  ['living_room', 'Living room'],
  ['kitchen', 'Kitchen'],
  ['hallway', 'Hallway'],
  ['main_bedroom', 'Main bedroom'],
  ['mayas_bedroom', "Maya's bedroom"],
  ['bathroom', 'Bathroom'],
  ['utility_room', 'Utility room'],
  ['garage', 'Garage'],
  ['garden', 'Garden'],
];

const DEVICES: [string, string, string | null][] = [
  ['dev_lr_ceiling', 'Living room ceiling light', 'living_room'],
  ['dev_lr_lamp', 'Reading lamp', 'living_room'],
  ['dev_lr_trv', 'Living room thermostat', 'living_room'],
  ['dev_lr_climate_sensor', 'Living room climate sensor', 'living_room'],
  ['dev_tv_plug', 'TV plug', 'living_room'],
  ['dev_kitchen_spots', 'Kitchen spotlights', 'kitchen'],
  ['dev_kitchen_cabinet', 'Under-cabinet lights', 'kitchen'],
  ['dev_kitchen_sensor', 'Kitchen climate sensor', 'kitchen'],
  ['dev_coffee', 'Coffee machine plug', 'kitchen'],
  ['dev_dishwasher', 'Dishwasher', 'kitchen'],
  ['dev_hall_light', 'Hallway light', 'hallway'],
  ['dev_front_door', 'Front door sensor', 'hallway'],
  ['dev_front_lock', 'Front door lock', 'hallway'],
  ['dev_hall_motion', 'Hallway motion sensor', 'hallway'],
  ['dev_bed_light', 'Bedroom light', 'main_bedroom'],
  ['dev_bed_trv', 'Bedroom radiator', 'main_bedroom'],
  ['dev_bed_window', 'Bedroom window sensor', 'main_bedroom'],
  ['dev_maya_light', "Maya's light", 'mayas_bedroom'],
  ['dev_maya_trv', "Maya's radiator", 'mayas_bedroom'],
  ['dev_bath_light', 'Bathroom light', 'bathroom'],
  ['dev_bath_sensor', 'Bathroom humidity sensor', 'bathroom'],
  ['dev_washer_plug', 'Washing machine plug', 'utility_room'],
  ['dev_washer_door', 'Washing machine door sensor', 'utility_room'],
  ['dev_dryer_plug', 'Tumble dryer plug', 'utility_room'],
  ['dev_back_door', 'Back door sensor', 'kitchen'],
  ['dev_kitchen_window', 'Kitchen window sensor', 'kitchen'],
  ['dev_garage_door', 'Garage door sensor', 'garage'],
  ['dev_garden_lights', 'Garden lights', 'garden'],
  ['dev_garden_sensor', 'Garden weather sensor', 'garden'],
  ['dev_meter', 'Smart meter', null],
  ['dev_inverter', 'Solar inverter', 'garage'],
  ['dev_home_battery', 'Home battery', 'garage'],
  ['dev_cylinder', 'Hot water cylinder', null],
  ['dev_router', 'Router', null],
  ['dev_car', 'Family car', null],
  ['dev_alex_phone', "Alex's phone", null],
];

const dimmable = { supported_color_modes: ['brightness'], color_mode: 'brightness' };
const tunable = { supported_color_modes: ['color_temp'], color_mode: 'color_temp', min_color_temp_kelvin: 2200, max_color_temp_kelvin: 6500 };
const onOff = { supported_color_modes: ['onoff'], color_mode: 'onoff' };
const climate = (current: number, target: number, extra: Record<string, unknown> = {}) => ({
  hvac_modes: ['off', 'heat', 'auto'],
  min_temp: 5,
  max_temp: 30,
  target_temp_step: 0.5,
  current_temperature: current,
  temperature: target,
  hvac_action: current < target ? 'heating' : 'idle',
  ...extra,
});
const temp = { device_class: 'temperature', unit_of_measurement: '°C', state_class: 'measurement' };
const humidity = { device_class: 'humidity', unit_of_measurement: '%', state_class: 'measurement' };
const power = { device_class: 'power', unit_of_measurement: 'W', state_class: 'measurement' };
const energyDaily = { device_class: 'energy', unit_of_measurement: 'kWh', state_class: 'total_increasing' };

const SPECS: Spec[] = [
  // Lights
  { id: 'light.living_room_ceiling', state: 'on', name: 'Living room ceiling', device: 'dev_lr_ceiling', attrs: { ...tunable, brightness: 153, color_temp_kelvin: 2700 } },
  { id: 'light.reading_lamp', state: 'off', name: 'Reading lamp', device: 'dev_lr_lamp', attrs: { ...dimmable } },
  { id: 'light.kitchen_spotlights', state: 'on', name: 'Kitchen spotlights', device: 'dev_kitchen_spots', attrs: { ...dimmable, brightness: 255 } },
  { id: 'light.under_cabinet', state: 'off', name: 'Under-cabinet lights', device: 'dev_kitchen_cabinet', attrs: { ...onOff } },
  { id: 'light.hallway', state: 'off', name: 'Hallway light', device: 'dev_hall_light', attrs: { ...dimmable } },
  { id: 'light.main_bedroom', state: 'off', name: 'Bedroom light', device: 'dev_bed_light', attrs: { ...tunable } },
  { id: 'light.mayas_bedroom', state: 'on', name: "Maya's light", device: 'dev_maya_light', attrs: { ...dimmable, brightness: 77 } },
  { id: 'light.bathroom', state: 'off', name: 'Bathroom light', device: 'dev_bath_light', attrs: { ...onOff } },
  { id: 'light.garden', state: 'off', name: 'Garden lights', device: 'dev_garden_lights', attrs: { ...onOff } },
  // Switches: two plugs worth showing, plus the clutter a real install has
  { id: 'switch.tv_plug', state: 'on', name: 'TV plug', device: 'dev_tv_plug', attrs: { device_class: 'outlet' } },
  { id: 'switch.coffee_machine', state: 'off', name: 'Coffee machine', device: 'dev_coffee', attrs: { device_class: 'outlet' } },
  { id: 'switch.washing_machine_child_lock', state: 'off', name: 'Washing machine child lock', device: 'dev_washer_plug', category: 'config' },
  { id: 'switch.adguard_protection', state: 'on', name: 'AdGuard protection', device: 'dev_router' },
  // Heating
  { id: 'climate.living_room', state: 'heat', name: 'Living room', device: 'dev_lr_trv', attrs: climate(19.4, 20, { preset_modes: ['none', 'boost', 'away'], preset_mode: 'none' }) },
  { id: 'climate.main_bedroom', state: 'auto', name: 'Main bedroom', device: 'dev_bed_trv', attrs: climate(18.1, 17) },
  { id: 'climate.mayas_bedroom', state: 'off', name: "Maya's bedroom", device: 'dev_maya_trv', attrs: climate(17.6, 18, { hvac_action: 'off' }) },
  { id: 'water_heater.hot_water', state: 'eco', name: 'Hot water', device: 'dev_cylinder', attrs: { operation_list: ['off', 'eco', 'performance'], operation_mode: 'eco', current_temperature: 48, temperature: 55, min_temp: 40, max_temp: 65 } },
  // Room sensors
  { id: 'sensor.living_room_temperature', state: '19.4', name: 'Living room temperature', device: 'dev_lr_climate_sensor', attrs: temp },
  { id: 'sensor.living_room_humidity', state: '48', name: 'Living room humidity', device: 'dev_lr_climate_sensor', attrs: humidity },
  { id: 'sensor.kitchen_temperature', state: '20.8', name: 'Kitchen temperature', device: 'dev_kitchen_sensor', attrs: temp },
  { id: 'sensor.bathroom_humidity', state: '71', name: 'Bathroom humidity', device: 'dev_bath_sensor', attrs: humidity },
  { id: 'sensor.bathroom_temperature', state: '21.2', name: 'Bathroom temperature', device: 'dev_bath_sensor', attrs: temp },
  { id: 'sensor.garden_temperature', state: '6.3', name: 'Garden temperature', device: 'dev_garden_sensor', attrs: temp },
  { id: 'sensor.hallway_motion_battery', state: '87', name: 'Hallway motion battery', device: 'dev_hall_motion', category: 'diagnostic', attrs: { device_class: 'battery', unit_of_measurement: '%' } },
  { id: 'binary_sensor.hallway_motion', state: 'off', name: 'Hallway motion', device: 'dev_hall_motion', attrs: { device_class: 'motion' } },
  { id: 'sensor.router_cpu_temperature', state: '61', name: 'Router CPU temperature', device: 'dev_router', category: 'diagnostic', attrs: temp },
  // Energy
  { id: 'sensor.smart_meter_electricity_power', state: '412', name: 'Smart meter electricity power', device: 'dev_meter', attrs: power },
  { id: 'sensor.smart_meter_electricity_today', state: '6.42', name: 'Smart meter electricity today', device: 'dev_meter', attrs: energyDaily },
  { id: 'sensor.smart_meter_electricity_cost_today', state: '1.72', name: 'Smart meter electricity cost today', device: 'dev_meter', attrs: { device_class: 'monetary', unit_of_measurement: 'GBP', state_class: 'total' } },
  { id: 'sensor.electricity_meter_reading', state: '18234.6', name: 'Electricity meter reading', device: 'dev_meter', attrs: energyDaily },
  { id: 'sensor.smart_meter_gas_today', state: '2.31', name: 'Smart meter gas today', device: 'dev_meter', attrs: { device_class: 'gas', unit_of_measurement: 'm³', state_class: 'total_increasing' } },
  // Appliances
  { id: 'sensor.washing_machine_power', state: '0.6', name: 'Washing machine power', device: 'dev_washer_plug', attrs: power },
  { id: 'binary_sensor.washing_machine_door', state: 'off', name: 'Washing machine door', device: 'dev_washer_door', attrs: { device_class: 'door' } },
  { id: 'sensor.tumble_dryer_power', state: '0', name: 'Tumble dryer power', device: 'dev_dryer_plug', attrs: power },
  { id: 'sensor.dishwasher_status', state: 'off', name: 'Dishwasher status', device: 'dev_dishwasher', attrs: { device_class: 'enum', options: ['off', 'running', 'drying', 'finished'] } },
  // Doors, windows, locks
  { id: 'binary_sensor.front_door', state: 'off', name: 'Front door', device: 'dev_front_door', attrs: { device_class: 'door' } },
  { id: 'binary_sensor.back_door', state: 'off', name: 'Back door', device: 'dev_back_door', attrs: { device_class: 'door' } },
  { id: 'binary_sensor.kitchen_window', state: 'on', name: 'Kitchen window', device: 'dev_kitchen_window', attrs: { device_class: 'window' } },
  { id: 'binary_sensor.main_bedroom_window', state: 'off', name: 'Bedroom window', device: 'dev_bed_window', attrs: { device_class: 'window' } },
  { id: 'binary_sensor.garage_door', state: 'off', name: 'Garage door', device: 'dev_garage_door', attrs: { device_class: 'garage_door' } },
  { id: 'lock.front_door', state: 'locked', name: 'Front door lock', device: 'dev_front_lock' },
  { id: 'alarm_control_panel.house_alarm', state: 'disarmed', name: 'House alarm', unregistered: true },
  { id: 'cover.living_room_blinds', state: 'open', name: 'Living room blinds', area: 'living_room', attrs: { device_class: 'blind', current_position: 100 } },
  { id: 'camera.driveway', state: 'idle', name: 'Driveway camera', area: 'garage' },
  // People
  { id: 'person.alex', state: 'home', name: 'Alex', unregistered: true, attrs: { id: 'alex', source: 'device_tracker.alex_phone' } },
  { id: 'person.sam', state: 'not_home', name: 'Sam', unregistered: true, attrs: { id: 'sam' } },
  { id: 'person.maya', state: 'School', name: 'Maya', unregistered: true, attrs: { id: 'maya' } },
  { id: 'device_tracker.alex_phone', state: 'home', name: "Alex's phone", device: 'dev_alex_phone', attrs: { source_type: 'gps' } },
  { id: 'sensor.alex_phone_battery', state: '64', name: "Alex's phone battery", device: 'dev_alex_phone', attrs: { device_class: 'battery', unit_of_measurement: '%' } },
  // Solar and battery
  { id: 'sensor.solar_power', state: '1850', name: 'Solar power', device: 'dev_inverter', attrs: power },
  { id: 'sensor.solar_energy_today', state: '7.9', name: 'Solar energy today', device: 'dev_inverter', attrs: energyDaily },
  { id: 'sensor.home_battery_level', state: '63', name: 'Home battery level', device: 'dev_home_battery', attrs: { device_class: 'battery', unit_of_measurement: '%', state_class: 'measurement' } },
  { id: 'sensor.home_battery_power', state: '900', name: 'Home battery power', device: 'dev_home_battery', attrs: power },
  { id: 'sensor.grid_power', state: '-538', name: 'Grid power', device: 'dev_inverter', attrs: power },
  // Scenes (Home Assistant lists what each one changes in `entity_id`) and scripts (which never say)
  { id: 'scene.movie_night', state: '2026-12-01T19:30:00+00:00', name: 'Movie night', area: 'living_room', attrs: { id: '1701', entity_id: ['light.living_room_ceiling', 'light.reading_lamp'] } },
  { id: 'scene.good_morning', state: 'unknown', name: 'Good morning', unregistered: true, attrs: { entity_id: ['light.kitchen_spotlights', 'light.hallway', 'light.main_bedroom'] } },
  { id: 'scene.all_cosy', state: 'unknown', name: 'All cosy', unregistered: true, attrs: { entity_id: ['light.living_room_ceiling', 'light.reading_lamp', 'light.under_cabinet'] } },
  // A scene that does far more than lights: it must never be proposed, nor reach a child or a display.
  {
    id: 'scene.leaving_home',
    state: 'unknown',
    name: 'Leaving home',
    unregistered: true,
    attrs: { entity_id: ['light.hallway', 'lock.front_door', 'alarm_control_panel.house_alarm', 'cover.garage_door'] },
  },
  { id: 'script.goodnight_routine', state: 'off', name: 'Goodnight routine', unregistered: true },
  { id: 'script.water_the_garden', state: 'off', name: 'Water the garden', area: 'garden' },
  // A car (the vehicles module reads this through app.services.smarthome.state)
  { id: 'sensor.family_car_battery', state: '72', name: 'Family car battery', device: 'dev_car', attrs: { device_class: 'battery', unit_of_measurement: '%' } },
  // Things no family dashboard wants
  { id: 'sun.sun', state: 'above_horizon', name: 'Sun', unregistered: true },
  { id: 'zone.home', state: '1', name: 'Home', unregistered: true },
  { id: 'update.home_assistant_core_update', state: 'off', name: 'Home Assistant Core Update', category: 'config' },
  { id: 'automation.porch_light_at_dusk', state: 'on', name: 'Porch light at dusk', unregistered: true },
  { id: 'light.old_shed', state: 'unavailable', name: 'Old shed light', area: 'garden', disabled: true, attrs: { ...onOff } },
];

/** A fresh copy of the house; `at` stamps every state. */
export function createFakeHouse(at: Date = new Date()): FakeHouse {
  const stamp = at.toISOString();
  return {
    areas: AREAS.map(([area_id, name]) => ({ area_id, name })),
    devices: DEVICES.map(([id, name, area_id]) => ({ id, name, name_by_user: null, area_id })),
    entries: SPECS.filter((s) => !s.unregistered).map((s) => ({
      entity_id: s.id,
      area_id: s.area ?? null,
      device_id: s.device ?? null,
      disabled_by: s.disabled ? 'user' : null,
      hidden_by: s.hidden ? 'user' : null,
      entity_category: s.category ?? null,
      name: null,
      original_name: s.name,
    })),
    // Disabled entities have no state in a real Home Assistant.
    states: SPECS.filter((s) => !s.disabled).map((s) => ({
      entity_id: s.id,
      state: s.state,
      attributes: { friendly_name: s.name, ...structuredClone(s.attrs ?? {}) },
      last_changed: stamp,
      last_updated: stamp,
    })),
  };
}
