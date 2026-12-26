/**
 * Appliance cycles: "the washing machine is running", "finished at 14:32".
 *
 * The detector is a small pure state machine so its timing rules can be tested exactly.
 *
 * Watching a power sensor:
 *   idle ──(≥ startWatts)──▶ starting ──(held for startMinutes)──▶ running
 *   running ──(< stopWatts)──▶ pausing ──(held for stopMinutes)──▶ finished
 *   pausing ──(≥ stopWatts)──▶ running          (a pause between rinses is not the end)
 *   starting ──(< startWatts)──▶ idle            (a blip is not a cycle)
 * The start threshold sits above the stop threshold, so a machine idling between the two
 * neither starts a new cycle nor ends the current one.
 *
 * Watching a state sensor: a cycle starts on a word Homewick knows means "running" (or, when
 * the admin has ticked which of the sensor's own states mean running, on one of those) and
 * finishes when the sensor reaches a known idle or finished word (or, with ticked states, any
 * other state). A word Homewick does not recognise neither starts nor ends a cycle — Miele's
 * "on" or "programmed" and Home Connect's "error" must not produce a "finished" message.
 * "unavailable"/"unknown" are always ignored — a Wi-Fi drop is not the end of the wash.
 *
 * "Finished at …" is kept until the next cycle is under way, the door is opened, or twelve
 * hours pass.
 */
import type { SmartApplianceConfig, SmartApplianceState } from '@homewick/shared';

export type CyclePhase = 'idle' | 'starting' | 'running' | 'pausing' | 'finished';

export interface CycleState {
  phase: CyclePhase;
  /** When the current phase's clock started (ms): the candidate start, or the moment power dropped. */
  since: number;
  /** While 'starting' or 'pausing': when the power was last known (ms). */
  seenAt?: number;
  /** Start of the current/last cycle (ms). */
  startedAt: number | null;
  /** End of the last cycle (ms); cleared when a new one is under way, the door opens, or it gets old. */
  finishedAt: number | null;
  /** Identifies one cycle; part of the notification's dedupe key. */
  cycleId: string | null;
  nudged: boolean;
}

/** With no reading for this long (plug offline, a restart), nobody knows what the machine did meanwhile. */
export const READING_GAP_MS = 90_000;

export type CycleEvent = { type: 'started' | 'finished' | 'nudge'; cycleId: string; at: number };

export const initialCycle = (): CycleState => ({ phase: 'idle', since: 0, startedAt: null, finishedAt: null, cycleId: null, nudged: false });

const MIN = 60_000;
/** How long "finished at …" stays on the page. */
export const FINISHED_SHOWN_MS = 12 * 60 * MIN;

const IDLE_WORDS = new Set(['off', 'idle', 'standby', 'stand_by', 'none', 'power_off', 'stopped', 'stop', 'inactive', 'not_running', 'no_program', 'sleep']);
const FINISHED_WORDS = new Set(['end', 'ended', 'finish', 'finished', 'complete', 'completed', 'done', 'ready', 'cycle_complete', 'cycle_end', 'program_ended', 'run_completed', 'end_programmed']);
/** Words integrations use while a programme is actually running (Home Connect, Miele, LG, Samsung, SmartThings…). */
const RUNNING_WORDS = new Set([
  'running',
  'run',
  'in_use',
  'in_progress',
  'program_running',
  'washing',
  'wash',
  'main_wash',
  'pre_wash',
  'prewash',
  'rinse',
  'rinsing',
  'spin',
  'spinning',
  'drying',
  'dry',
  'cooling',
  'cool_down',
  'anti_crease',
  'steam',
  'steaming',
  'soak',
  'soaking',
  'cleaning',
  'heating',
  'busy',
]);
const IGNORED = new Set(['unavailable', 'unknown', '']);
/** Neither running nor done: a pause, a delayed start, a fault. These never end a cycle unless ticked as running. */
const NEUTRAL_WORDS = new Set(['pause', 'paused', 'delayed_start', 'delayedstart', 'programmed', 'waiting_to_start', 'action_required', 'actionrequired', 'error', 'failure', 'fault', 'aborting', 'service']);

/** "In use" → "in_use": how words are compared. */
export const stateKey = (state: string): string => state.trim().toLowerCase().replace(/[\s-]+/g, '_');

/**
 * How a state sensor's word reads: null = it tells us nothing (ignore it).
 * `running`: the sensor's own states the admin ticked as "running" (empty = Homewick's own list).
 * `binary`: an on/off sensor ("on" = running).
 */
export function readStateWord(state: string, opts: { running?: string[]; binary?: boolean } = {}): 'running' | 'idle' | 'finished' | null {
  const word = stateKey(state);
  if (IGNORED.has(word)) return null;
  if (opts.binary) return word === 'on' ? 'running' : word === 'off' ? 'idle' : null;
  if (opts.running?.length) {
    if (opts.running.some((r) => stateKey(r) === word)) return 'running';
    if (NEUTRAL_WORDS.has(word)) return null;
    return FINISHED_WORDS.has(word) ? 'finished' : 'idle';
  }
  if (FINISHED_WORDS.has(word)) return 'finished';
  if (IDLE_WORDS.has(word)) return 'idle';
  if (RUNNING_WORDS.has(word)) return 'running';
  return null;
}

export type CycleTiming = Pick<SmartApplianceConfig, 'mode' | 'startWatts' | 'startMinutes' | 'stopWatts' | 'stopMinutes' | 'nudgeMinutes' | 'doorId'> & {
  runningStates?: string[];
};

const cycleIdAt = (at: number): string => new Date(at).toISOString();

function begin(state: CycleState, at: number): CycleEvent {
  state.phase = 'running';
  state.startedAt = at;
  state.finishedAt = null;
  state.cycleId = cycleIdAt(at);
  state.nudged = false;
  return { type: 'started', cycleId: state.cycleId, at };
}

function finish(state: CycleState, at: number): CycleEvent {
  state.phase = 'finished';
  state.finishedAt = at;
  return { type: 'finished', cycleId: state.cycleId ?? cycleIdAt(at), at };
}

/** Let time pass: complete a start or a stop that has been held long enough, nudge, and retire an old "finished". */
export function tickCycle(state: CycleState, cfg: CycleTiming, now: number): CycleEvent[] {
  const events: CycleEvent[] = [];
  if (cfg.mode === 'power') {
    if (state.phase === 'starting' && now - state.since >= cfg.startMinutes * MIN) events.push(begin(state, state.since));
    if (state.phase === 'pausing' && now - state.since >= cfg.stopMinutes * MIN) events.push(finish(state, state.since));
  }
  if (state.finishedAt !== null) {
    if (state.phase === 'finished' && cfg.doorId && cfg.nudgeMinutes && !state.nudged && state.cycleId && now - state.finishedAt >= cfg.nudgeMinutes * MIN) {
      state.nudged = true;
      events.push({ type: 'nudge', cycleId: state.cycleId, at: now });
    }
    if (now - state.finishedAt >= FINISHED_SHOWN_MS) {
      state.finishedAt = null;
      if (state.phase === 'finished') state.phase = 'idle';
    }
  }
  return events;
}

/** Note that the power is known now; only a start or a pause being timed needs to remember it. */
export function seenPower(state: CycleState, now: number): void {
  if (state.phase === 'starting' || state.phase === 'pausing') state.seenAt = now;
  else delete state.seenAt;
}

/** A new power reading (watts). Mutates `state`; returns what it caused. */
export function observePower(state: CycleState, cfg: CycleTiming, watts: number, now: number): CycleEvent[] {
  // After a gap the new level is looked at first: busy again means the pause was not the end, and
  // quiet again means the start was not one.
  if (state.seenAt !== undefined && now - state.seenAt > READING_GAP_MS) {
    if (state.phase === 'pausing' && watts >= cfg.stopWatts) state.phase = 'running';
    else if (state.phase === 'starting' && watts < cfg.startWatts) state.phase = state.finishedAt !== null ? 'finished' : 'idle';
  }
  // Time has passed at the previous level; settle that first.
  const events = tickCycle(state, cfg, now);
  switch (state.phase) {
    case 'idle':
    case 'finished':
      if (watts >= cfg.startWatts) {
        state.phase = 'starting';
        state.since = now;
      }
      break;
    case 'starting':
      if (watts < cfg.startWatts) state.phase = state.finishedAt !== null ? 'finished' : 'idle';
      break;
    case 'running':
      if (watts < cfg.stopWatts) {
        state.phase = 'pausing';
        state.since = now;
      }
      break;
    case 'pausing':
      if (watts >= cfg.stopWatts) state.phase = 'running';
      break;
  }
  // A zero-minute hold completes on the reading itself.
  events.push(...tickCycle(state, cfg, now));
  seenPower(state, now);
  return events;
}

/** A new word from a state sensor (`binary`: an on/off sensor). */
export function observeStateWord(state: CycleState, cfg: CycleTiming, word: string, now: number, binary = false): CycleEvent[] {
  const events = tickCycle(state, cfg, now);
  const reading = readStateWord(word, { running: cfg.runningStates, binary });
  if (reading === null) return events;
  const active = state.phase === 'running' || state.phase === 'pausing';
  if (reading === 'running' && !active) events.push(begin(state, now));
  if (reading !== 'running' && active) events.push(finish(state, now));
  return events;
}

/** The machine's door changed. Opening it after a cycle means it has been emptied. */
export function observeDoor(state: CycleState, open: boolean): void {
  if (!open || state.finishedAt === null) return;
  state.finishedAt = null;
  if (state.phase === 'finished') state.phase = 'idle';
}

/** What the family sees. */
export function shownState(state: CycleState): SmartApplianceState {
  if (state.phase === 'running' || state.phase === 'pausing') return 'running';
  return state.finishedAt !== null ? 'finished' : 'idle';
}

/** "Washing machine" → "washing machine", but "Bosch" stays "Bosch". */
function inSentence(name: string): string {
  return /^(washing|washer|tumble|dryer|drier|dishwasher|oven|kettle|machine)\b/i.test(name) ? name.charAt(0).toLowerCase() + name.slice(1) : name;
}

export function finishedMessage(a: Pick<SmartApplianceConfig, 'name' | 'icon' | 'doorId'>, time: string): { title: string; body: string } {
  return {
    title: `The ${inSentence(a.name)} has finished ${a.icon}`.trim(),
    body: `It finished at ${time}.`,
  };
}

export function nudgeMessage(a: Pick<SmartApplianceConfig, 'name' | 'icon'>, time: string): { title: string; body: string } {
  return {
    title: `The ${inSentence(a.name)} still needs emptying ${a.icon}`.trim(),
    body: `It finished at ${time} and the door has not been opened since.`,
  };
}
