/**
 * Every Discover experience runs through the one planner. A mode is not a separate feature: it changes the
 * request's constraints, the ranking, or the planner's behaviour, and nothing else. Hard limits the person set
 * (age, access, a dog, exclusions) are never relaxed by a mode, and a mode that would widen travel asks first.
 */
import type { PlanMode, PlanModeInfo, PlanQuestion, PlanRequest } from '@homewick/shared';

export const MODES: PlanModeInfo[] = [
  { mode: 'surprise-me', label: 'Surprise me', group: 'discovery', hint: 'Something you would not have picked', primary: true, adultsOnly: false },
  { mode: 'try-something-new', label: 'Try something new', group: 'discovery', hint: 'Places and kinds of thing you have not done', primary: false, adultsOnly: false },
  { mode: 'hidden-gems', label: 'Hidden gems', group: 'discovery', hint: 'Smaller, quieter local places over big attractions', primary: false, adultsOnly: false },
  { mode: 'worth-the-drive', label: 'Worth the drive', group: 'discovery', hint: 'Further afield, if you agree to a longer journey', primary: false, adultsOnly: false },
  { mode: 'new-to-the-area', label: 'New to the area', group: 'discovery', hint: 'A spread of local places to get to know', primary: false, adultsOnly: false },
  { mode: 'date-night', label: 'Date night', group: 'company', hint: 'An evening for two grown-ups', primary: false, adultsOnly: true },
  { mode: 'family-time', label: 'Family time', group: 'company', hint: 'Everyone in the household, suitable for the youngest', primary: true, adultsOnly: false },
  { mode: 'everyone-wins', label: 'Everyone wins', group: 'company', hint: 'Fair to everyone going; takes turns on whose interests lead', primary: false, adultsOnly: false },
  { mode: 'meet-halfway', label: 'Meet halfway', group: 'company', hint: 'Fair journeys from two areas', primary: false, adultsOnly: false },
  { mode: 'special-occasion', label: 'Special occasion', group: 'company', hint: 'A treat, kept private until you share it', primary: false, adultsOnly: true },
  { mode: 'bring-the-dog', label: 'Bring the dog', group: 'company', hint: 'Only places that welcome dogs', primary: false, adultsOnly: false },
  { mode: 'make-the-most-of-today', label: 'Make the most of today', group: 'time', hint: 'From now until your next plans', primary: true, adultsOnly: false },
  { mode: 'something-tonight', label: 'Something tonight', group: 'time', hint: 'This evening, home at a sensible time', primary: false, adultsOnly: false },
  { mode: 'got-an-hour', label: "We've got an hour", group: 'time', hint: 'Close by or at home, back within the hour', primary: false, adultsOnly: false },
  { mode: 'perfect-timing', label: 'Perfect timing', group: 'time', hint: 'Things with set times that fit your free time', primary: false, adultsOnly: false },
  { mode: 'magic-window', label: 'Magic window', group: 'time', hint: 'The next time you are all free for a few hours', primary: false, adultsOnly: false },
  { mode: 'on-a-budget', label: 'On a budget', group: 'money', hint: 'Cheaper choices first', primary: true, adultsOnly: false },
  { mode: 'free-days-out', label: 'Free days out', group: 'money', hint: 'No entry fees (travel still shown)', primary: false, adultsOnly: false },
  { mode: 'deal-hunter', label: 'Deal hunter', group: 'money', hint: 'Places with an offer that matches your party', primary: false, adultsOnly: false },
  { mode: 'last-chance', label: 'Last chance', group: 'money', hint: 'Things ending soon', primary: false, adultsOnly: false },
  { mode: 'rainy-day', label: 'Rainy day', group: 'weather', hint: 'Indoors only', primary: true, adultsOnly: false },
  { mode: 'plan-b', label: 'Plan B', group: 'weather', hint: 'An indoor backup for an outdoor plan', primary: false, adultsOnly: false },
  { mode: 'take-it-easy', label: 'Take it easy', group: 'weather', hint: 'Less walking, shorter visits, more breaks', primary: false, adultsOnly: false },
  { mode: 'stay-at-home', label: 'Stay at home', group: 'weather', hint: 'Games, making, cooking and films at home', primary: true, adultsOnly: false },
  { mode: 'road-trip', label: 'Road trip', group: 'further', hint: 'Several stops on a longer drive, if you agree', primary: false, adultsOnly: false },
  { mode: 'while-were-there', label: "While we're there", group: 'further', hint: 'Ideas around a trip you have planned', primary: false, adultsOnly: false },
  { mode: 'weekend-away', label: 'Weekend away', group: 'further', hint: 'Two days, handed over to Trips', primary: false, adultsOnly: false },
  { mode: 'mystery-day-out', label: 'Mystery day out', group: 'further', hint: 'One stop revealed at a time', primary: false, adultsOnly: false },
  { mode: 'big-day-out', label: 'A proper day out', group: 'further', hint: 'A well-known attraction, most of the day', primary: false, adultsOnly: false },
  { mode: 'been-there-before', label: 'Been there before', group: 'memories', hint: 'Places you said you would go back to', primary: false, adultsOnly: false },
  { mode: 'remember-when', label: 'Remember when', group: 'memories', hint: 'Your past outings and memories', primary: false, adultsOnly: false },
  { mode: 'our-year-together', label: 'Our year together', group: 'memories', hint: 'This year’s outings, for you only', primary: false, adultsOnly: false },
];

export const MODE_KEYS = MODES.map((m) => m.mode) as [PlanMode, ...PlanMode[]];

/** Kinds of plan whose calendar entry and household challenge lines do not say what they are. */
const PRIVATE_KINDS: PlanMode[] = ['special-occasion', 'mystery-day-out'];
export const isPrivateKind = (modes: PlanMode[]): boolean => modes.some((m) => PRIVATE_KINDS.includes(m));

export interface ModeEffects {
  categoryBoost: Record<string, number>;
  novelty: PlanRequest['novelty'] | null;
  preferCheap: boolean;
  freeEntryOnly: boolean;
  preferTimed: boolean;
  preferEnding: boolean;
  preferDeals: boolean;
  hiddenGems: boolean;
  /** Minutes-weighting for travel: negative prefers near, positive prefers further. */
  distanceWeight: number;
  atHomeOnly: boolean;
  mystery: boolean;
  everyoneWins: boolean;
  beenThereOnly: boolean;
  privatePlan: boolean;
  adultsOnly: boolean;
  shorterVisits: boolean;
  /**
   * A proper day out (0.9.4): the main stop must be a notable or major attraction when there is one in reach, it gets
   * a full visit, and an option shorter than `minDayOutMinutes` from leaving to home is not offered.
   */
  dayOut: boolean;
  /** Time rules resolved against the calendar by the service. */
  time: 'today' | 'tonight' | 'hour' | 'magic' | null;
  /** Changes to the request, applied only where the person did not say otherwise. */
  request: Partial<Omit<PlanRequest, 'requirements'>> & { requirements?: Partial<PlanRequest['requirements']> };
  /** Asked, never applied (widening travel, say). */
  questions: PlanQuestion[];
  /** Hands over to another area after planning. */
  handoff: 'trips' | null;
  /** A memories view rather than a new plan. */
  memories: 'remember-when' | 'our-year-together' | null;
}

/** A day out is at least this long (four and a half hours), leaving home to getting back (0.9.4). */
export const MIN_DAY_OUT_MINUTES = 4 * 60 + 30;

export function modeEffects(modes: PlanMode[], request: PlanRequest): ModeEffects {
  const e: ModeEffects = {
    categoryBoost: {}, novelty: null, preferCheap: false, freeEntryOnly: false, preferTimed: false, preferEnding: false, preferDeals: false,
    hiddenGems: false, distanceWeight: -0.15, atHomeOnly: false, mystery: false, everyoneWins: false, beenThereOnly: false, privatePlan: false,
    adultsOnly: false, shorterVisits: false, dayOut: false, time: null, request: {}, questions: [], handoff: null, memories: null,
  };
  const boost = (cats: string[], by: number) => { for (const c of cats) e.categoryBoost[c] = (e.categoryBoost[c] ?? 0) + by; };
  const req = (r: Partial<PlanRequest['requirements']>) => { e.request.requirements = { ...(e.request.requirements ?? {}), ...r }; };
  const widen = (minutes: number, why: string) => {
    const current = request.maxTravelMinutes ?? 45;
    if (current < minutes) {
      e.questions.push({ key: 'travel', question: `${why} Allow up to ${minutes} minutes each way?`, options: [{ label: `Yes, up to ${minutes} minutes`, patch: { maxTravelMinutes: minutes } }, { label: `Keep ${current} minutes`, patch: { maxTravelMinutes: current } }] });
    }
  };

  for (const m of modes) {
    switch (m) {
      case 'surprise-me': e.novelty = 'new'; boost(['workshop', 'stargazing', 'heritage', 'community'], 4); break;
      case 'try-something-new': e.novelty = 'new'; break;
      case 'hidden-gems': e.hiddenGems = true; boost(['woodland', 'heritage', 'community', 'market', 'scenic'], 5); break;
      case 'worth-the-drive': e.distanceWeight = 0.05; widen(90, 'The best of these are further away.'); break;
      case 'new-to-the-area': e.novelty = 'new'; boost(['market', 'park', 'community', 'heritage', 'cafe'], 4); break;
      case 'date-night': e.adultsOnly = true; e.request.window = { start: '18:00', end: '23:00' }; req({ meal: true }); boost(['food', 'theatre', 'cinema', 'scenic', 'stargazing'], 6); break;
      case 'family-time': boost(['animals', 'playground', 'farm', 'park', 'beach', 'swimming'], 5); break;
      case 'everyone-wins': e.everyoneWins = true; break;
      case 'meet-halfway': if (!request.meetArea) e.questions.push({ key: 'origin', question: 'Where is the other person starting from? Add a town or area.', options: [] }); break;
      case 'special-occasion': e.privatePlan = true; e.adultsOnly = true; req({ meal: true }); boost(['food', 'scenic', 'theatre', 'gallery'], 5); break;
      case 'bring-the-dog': req({ dog: true }); boost(['walk', 'beach', 'woodland'], 3); break;
      case 'make-the-most-of-today': e.time = 'today'; break;
      case 'something-tonight': e.time = 'tonight'; break;
      case 'got-an-hour': e.time = 'hour'; e.shorterVisits = true; e.request.maxTravelMinutes = 15; req({ meal: false }); break;
      case 'perfect-timing': e.preferTimed = true; break;
      case 'magic-window': e.time = 'magic'; break;
      case 'on-a-budget': e.preferCheap = true; break;
      case 'free-days-out': e.preferCheap = true; e.freeEntryOnly = true; break;
      case 'deal-hunter': e.preferDeals = true; break;
      case 'last-chance': e.preferEnding = true; break;
      case 'rainy-day': req({ indoorOnly: true }); break;
      case 'plan-b': req({ indoorOnly: true }); break;
      case 'take-it-easy': req({ lessWalking: true }); e.shorterVisits = true; boost(['cafe', 'gallery', 'museum', 'accessible-route', 'scenic'], 3); break;
      case 'stay-at-home': e.atHomeOnly = true; break;
      case 'road-trip': e.distanceWeight = 0.03; widen(120, 'A road trip goes further.'); boost(['scenic', 'heritage'], 4); break;
      case 'while-were-there': if (!request.origin.tripId) e.questions.push({ key: 'origin', question: 'Which trip? Pick a trip to plan around its base.', options: [] }); break;
      case 'weekend-away': e.handoff = 'trips'; break;
      case 'mystery-day-out': e.mystery = true; e.novelty = e.novelty ?? 'new'; break;
      case 'big-day-out': e.dayOut = true; break;
      case 'been-there-before': e.beenThereOnly = true; e.novelty = 'familiar'; break;
      case 'remember-when': e.memories = 'remember-when'; break;
      case 'our-year-together': e.memories = 'our-year-together'; break;
    }
  }
  return e;
}
