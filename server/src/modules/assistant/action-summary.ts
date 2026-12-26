/** User-facing descriptions, not a serialisation of tool arguments. */
import { fmtTime, longDate, oneLine, parseWhen, joinList } from './format.js';
import { localTime } from '../../core/util.js';

type Options = { tz: string; timeFormat: '12h' | '24h'; today: string; eventTitle?: string; recurring?: boolean };
const DAYS: Record<string, string> = { MO: 'Monday', TU: 'Tuesday', WE: 'Wednesday', TH: 'Thursday', FR: 'Friday', SA: 'Saturday', SU: 'Sunday' };

function weeklyDays(rule: unknown): string | null {
  if (typeof rule !== 'string') return null;
  const parts = new Map(rule.replace(/^RRULE:/i, '').toUpperCase().split(';').map((p) => {
    const [key, value] = p.split('=');
    return [key, value] as const;
  }));
  if (parts.get('FREQ') !== 'WEEKLY' || [...parts.keys()].some((k) => !['FREQ', 'BYDAY', 'INTERVAL', 'WKST'].includes(k))) return null;
  const days = (parts.get('BYDAY') ?? '').split(',');
  if (!days.length || days.some((d) => !DAYS[d])) return null;
  const interval = Number(parts.get('INTERVAL') ?? 1);
  if (!Number.isInteger(interval) || interval < 1) return null;
  return `${joinList(days.map((d) => DAYS[d] + 's'))}${interval === 1 ? ' every week' : ` every ${interval} weeks`}`;
}

const EVERY: Record<string, string> = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' };

/** A repeat rule in words. A rule with more to it than the words here can carry is shown as it is, so nothing is left out. */
function repeatWords(rule: string): string {
  const weekly = weeklyDays(rule);
  if (weekly) return weekly;
  const parts = new Map(rule.replace(/^RRULE:/i, '').toUpperCase().split(';').map((p) => p.split('=') as [string, string]));
  const unit = EVERY[parts.get('FREQ') ?? ''];
  const interval = Number(parts.get('INTERVAL') ?? 1);
  const day = Number(parts.get('BYMONTHDAY') ?? 0);
  const plain = [...parts.keys()].every((k) => ['FREQ', 'INTERVAL', 'BYMONTHDAY'].includes(k));
  if (!unit || !plain || !Number.isInteger(interval) || interval < 1 || !Number.isInteger(day) || day < 0 || (day && unit !== 'month')) return rule;
  return `every ${interval === 1 ? unit : `${interval} ${unit}s`}${day ? ` on day ${day}` : ''}`;
}

export function describeAction(tool: string, input: unknown, options: Options): string {
  const a = (input ?? {}) as Record<string, unknown>;
  // Whole, never cut short: the person is agreeing to exactly these words. The tool's schema has already limited their length.
  const full = (v: unknown) => typeof v === 'string' ? oneLine(v, Number.POSITIVE_INFINITY) : '';
  const str = (k: string) => full(a[k]);
  const num = (k: string) => typeof a[k] === 'number' ? a[k] as number : undefined;
  const money = (k: string) => num(k) === undefined ? '' : `£${num(k)!.toFixed(2)}`;
  const when = (value: string, timeOnly = false): string => {
    const parsed = value && parseWhen(options.tz, value);
    if (!parsed) return '';
    if (parsed.allDay) return longDate(parsed.date);
    const time = fmtTime(localTime(options.tz, parsed.instant), options.timeFormat);
    return timeOnly ? time : `${longDate(parsed.date)} at ${time}`;
  };
  const bits: string[] = [];
  const add = (s: string) => { if (s) bits.push(s); };
  const event = options.eventTitle ? `“${oneLine(options.eventTitle, 200)}”` : 'the calendar event';
  const whole = (a.scope === 'all' || a.scope === undefined) && (options.recurring || a.repeat != null);
  const scope = a.scope === 'one' ? ` (only the occurrence${when(str('occurrenceStart')) ? ' on ' + when(str('occurrenceStart')) : ''})`
    : a.scope === 'following' ? ` (this and future occurrences${when(str('occurrenceStart')) ? ', from ' + when(str('occurrenceStart')) : ''})`
    : whole ? ' (whole series)' : '';
  const day = (v: unknown) => when(full(v)) || full(v);
  let headline: string;
  switch (tool) {
    case 'add_list_items': {
      headline = `Add to ${str('list') || 'the list'}`;
      for (const raw of Array.isArray(a.items) ? a.items : []) {
        const i = (raw ?? {}) as Record<string, unknown>;
        add([
          `${full(i.text)}${full(i.quantity) ? ` (${full(i.quantity)})` : ''}`,
          full(i.notes) ? `notes: ${full(i.notes)}` : '',
          full(i.dueDate) ? `due ${day(i.dueDate)}` : '',
          full(i.assignee) ? `for ${full(i.assignee)}` : '',
        ].filter(Boolean).join(', '));
      }
      break;
    }
    case 'create_event': {
      headline = `Add “${str('title')}” to the calendar`;
      add(str('start') && `Start: ${day(a.start)}`);
      add(str('end') && `End: ${day(a.end)}`);
      add(str('repeat') && `Repeats: ${repeatWords(str('repeat'))}`);
      add(str('location') && `Location: ${str('location')}`);
      add(str('description') && `Notes: ${str('description')}`);
      if (Array.isArray(a.members) && a.members.length) add(`For ${joinList(a.members.map(String))}`);
      add(str('category') && `Category: ${str('category')}`);
      if (Array.isArray(a.reminders) && a.reminders.length) add(`Reminders: ${joinList(a.reminders.map((n) => n === 0 ? 'at the start' : `${n} minutes before`))}`);
      break;
    }
    case 'add_meal_request': headline = `Ask for a meal: ${str('meal')}`; add(str('note') && `Notes: ${str('note')}`); break;
    case 'add_to_trip': {
      headline = `Add to ${str('trip') || 'the trip'}: ${str('name')}`;
      add(a.kind === 'idea' ? 'An idea for something to do' : `To pack${str('for') ? ` for ${str('for')}` : ' (family list)'}`);
      add(num('quantity') !== undefined ? `How many: ${num('quantity')}` : '');
      add(str('notes') && `Notes: ${str('notes')}`);
      add(str('link') && `Link: ${str('link')}`);
      add(money('roughCost') && `Rough cost: ${money('roughCost')}`);
      break;
    }
    case 'add_gift_idea': {
      headline = `Save a present idea for ${str('for') || 'someone'}: ${str('name')}`;
      add(str('occasion') && `For ${str('occasion')}`);
      add(money('price'));
      add(str('shop') && `Shop: ${str('shop')}`);
      add(str('link') && `Link: ${str('link')}`);
      add(str('notes') && `Notes: ${str('notes')}`);
      if (Array.isArray(a.hideFrom) && a.hideFrom.length) add(`Hidden from ${joinList(a.hideFrom.map(String))}`);
      add(a.hideFromChildren === true ? 'Hidden from the children' : '');
      break;
    }
    case 'complete_chore': headline = `Mark the chore “${str('chore')}” as done`; add(str('member') && `Credited to ${str('member')}`); add(str('date') && day(a.date)); break;
    case 'mark_home_job_done': headline = `Mark “${str('job')}” as done`; add(str('date') && day(a.date)); add(money('cost')); add(str('who') && `By ${str('who')}`); add(str('notes') && `Notes: ${str('notes')}`); break;
    case 'update_event': {
      headline = `Update ${event}${scope}`;
      const days = weeklyDays(a.repeat);
      const start = when(str('start'), Boolean(whole && days));
      if (days) add(`Repeat on ${days}${start ? ' at ' + start : ''}`);
      else {
        if (start) add(`Start: ${whole && options.recurring ? when(str('start'), true) : start}`);
        if (a.repeat !== undefined) add(a.repeat === null || a.repeat === '' ? 'Make this a one-off event' : `Change how it repeats: ${repeatWords(str('repeat'))}`);
      }
      if (str('end')) add(`End: ${when(str('end'), Boolean(whole && options.recurring)) || 'change the end time'}`);
      if (a.title !== undefined) add(`Rename to “${str('title')}”`);
      if (a.location !== undefined) add(str('location') ? `Location: ${str('location')}` : 'Remove the location');
      if (a.description !== undefined) add(str('description') ? `Notes: ${str('description')}` : 'Remove the notes');
      if (Array.isArray(a.members)) add(a.members.length ? `For ${joinList(a.members.map(String))}` : 'For everyone');
      if (a.category !== undefined) add(str('category') ? `Category: ${str('category')}` : 'Remove the category');
      if (Array.isArray(a.reminders)) add(a.reminders.length ? `Reminders: ${joinList(a.reminders.map((n) => n === 0 ? 'at the start' : `${n} minutes before`))}` : 'Remove reminders');
      break;
    }
    case 'delete_event': headline = `Remove ${event}${scope} from the calendar`; break;
    case 'plan_meals': {
      headline = a.replace === true ? 'Update the meal plan, replacing existing meals where requested' : 'Fill the gaps in the meal plan';
      if (Array.isArray(a.meals)) for (const meal of a.meals) {
        if (!meal || typeof meal !== 'object') continue;
        const m = meal as Record<string, unknown>;
        add(`${when(String(m.date ?? ''))}: ${String(m.slot ?? 'dinner')} — ${String(m.recipe ?? m.title ?? 'choose a meal')}${m.cook ? ', cooked by ' + String(m.cook) : ''}${Array.isArray(m.eaters) ? ', for ' + joinList(m.eaters.map(String)) : ''}${full(m.note) ? ', notes: ' + full(m.note) : ''}`);
      } else add(`Week of ${when(str('weekStart')) || 'this week'}`);
      break;
    }
    case 'mark_renewed': headline = `Mark ${str('renewal') || 'the renewal'} as renewed`; add(str('provider') && `With ${str('provider')}`); add(money('price')); add(str('nextRenewalDate') && `Next renewal: ${when(str('nextRenewalDate'))}`); break;
    case 'update_vehicle': headline = `Update ${str('vehicle') || 'the vehicle'}`; if (num('batteryPercent') !== undefined) add(`Battery: ${num('batteryPercent')}%`); if (str('charging')) add(str('charging').replace(/-/g, ' ')); if (num('miles') !== undefined) add(`${num('miles')} miles`); if (str('done')) add(`Record ${str('done') === 'mot' ? 'MOT' : str('done')} as completed on ${when(str('doneOn') || options.today)}`); if (!str('done') && str('doneOn') && num('miles') !== undefined) add(`Read on ${when(str('doneOn'))}`); add(money('cost')); add(str('nextDate') && `Next due: ${when(str('nextDate'))}`); add(str('garage') && `At ${str('garage')}`); add(str('work') && `Work: ${str('work')}`); break;
    case 'log_spending': headline = `Log ${money('amount')} spent on ${str('category') || 'the budget'}`; add(when(str('date') || options.today)); add(str('by') && `By ${str('by')}`); add(str('note')); break;
    case 'control_lights': headline = a.allOff === true ? `Turn off all lights ${str('room') ? 'in ' + str('room') : 'in the house'}` : `${a.on === false ? 'Turn off' : num('brightness') !== undefined ? 'Set' : 'Turn on'} ${str('light') || 'the lights'}${str('room') ? ' in ' + str('room') : ''}${num('brightness') !== undefined ? ' to ' + num('brightness') + '%' : ''}`; break;
    case 'run_scene': headline = `Run the “${str('scene')}” scene`; break;
    case 'set_heating': headline = `Adjust ${str('zone') || 'the heating and hot water'}`; if (num('target') !== undefined) add(`Target temperature: ${num('target')} degrees (home units)`); if (typeof a.boost === 'boolean') add(a.boost ? 'Boost for an hour' : 'Stop boosting'); if (typeof a.on === 'boolean') add(a.on ? 'Heating on' : 'Heating off'); if (typeof a.hotWater === 'boolean') add(a.hotWater ? 'Hot water on' : 'Hot water off'); break;
    case 'remember': headline = `Remember this ${a.for === 'household' ? 'for the household' : 'just for you'}`; add(str('note')); break;
    case 'mark_pet_care': headline = `Tick off ${a.what === 'medicine' ? 'a medicine' : a.what === 'walked' ? 'a walk' : 'a meal'} for ${str('pet') || 'the pet'}`; add(str('which')); add(a.what === 'medicine' && /^\d{2}:\d{2}$/.test(str('time')) ? `The ${fmtTime(str('time'), options.timeFormat)} dose` : ''); add(str('member') && `Credited to ${str('member')}`); add(num('minutes') !== undefined ? `${num('minutes')} minutes` : ''); break;
    case 'log_meter_reading': headline = `Record a ${str('meter') || 'meter'} reading of ${num('value') ?? '?'}`; add(str('date') && when(str('date'))); add(str('time') && `At ${/^\d{2}:\d{2}$/.test(str('time')) ? fmtTime(str('time'), options.timeFormat) : str('time')}`); add(str('kind') && str('kind') !== 'reading' ? `This is a ${str('kind').replace(/-/g, ' ')}` : ''); add(str('source') && `From: ${str('source').replace(/-/g, ' ')}`); add(str('newSerial') && `New meter number: ${str('newSerial')}`); add(str('note') && `Notes: ${str('note')}`); break;
    case 'add_renewal': {
      headline = `Add ${str('title') || 'a renewal'} to renewals and bills`;
      add(str('kind') && `Type: ${str('kind').replace(/-/g, ' ')}`);
      add(money('price') && `${money('price')}${str('pricePeriod') ? ` a ${str('pricePeriod')}` : ''}`);
      add(str('renewalDate') && `Due: ${when(str('renewalDate'))}`);
      add(str('provider') && `With ${str('provider')}`);
      const months = num('repeatMonths');
      add(a.repeatMonths === null ? 'Does not repeat' : months !== undefined ? `Repeats every ${months === 1 ? 'month' : `${months} months`}` : '');
      add(typeof a.autoRenews === 'boolean' ? (a.autoRenews ? 'Renews by itself' : 'Does not renew by itself') : '');
      add(str('notes') && `Notes: ${str('notes')}`);
      if (Array.isArray(a.members) && a.members.length) add(`Looked after by ${joinList(a.members.map(String))}`);
      break;
    }
    case 'create_place_reminder': {
      headline = `Remind ${str('member') || 'you'} when ${a.trigger === 'leave' ? 'leaving' : 'arriving at'} ${str('place') || 'a saved place'}`;
      add(str('text'));
      add(str('list') && `Opens the list: ${str('list')}`);
      add(a.repeat === true ? 'Every time' : '');
      break;
    }
    case 'forget': headline = 'Forget a note Ember has saved'; add(str('note') || str('id')); break;
    default: headline = 'Confirm the requested change';
  }
  return [headline, ...bits].join('. ');
}
