/**
 * "Where is this screen?": what a wall display may read follows from the answer and from the panels it shows
 * (`areasForPlace` in the shared package; the server applies it). Used when pairing a screen and in its set-up.
 */
import { DoorOpen, Lock, SlidersHorizontal, UtensilsCrossed, type LucideIcon } from 'lucide-react';
import { DISPLAY_PLACES, type DisplayPlace, type ModuleKey } from '@homewick/shared';
import { DISPLAY_AREAS } from '../../shell/areas';

export const PLACE_NAMES: Record<DisplayPlace, string> = { hallway: 'Hallway', kitchen: 'Kitchen or living room', private: 'Private room' };
const PLACES: Record<DisplayPlace, { icon: LucideIcon; about: string }> = {
  hallway: { icon: DoorOpen, about: 'Visitors pass it. Lists, and whatever its panels show.' },
  kitchen: { icon: UtensilsCrossed, about: 'Adds chores, meals, occasions, pets and photos.' },
  private: { icon: Lock, about: 'Everything a display may show, such as trips and the emergency page.' },
};

/** What a display can see, in words. `areas` null = every area that is switched on. */
export function seenOnDisplay(areas: readonly ModuleKey[] | null, enabled: (m: ModuleKey) => boolean): string {
  const shown = DISPLAY_AREAS.filter((a) => enabled(a.module) && (!areas || areas.includes(a.module)));
  // Of "Our home", a display is only ever given the page for emergencies (and moving day, once it is shared).
  return ['Calendar', ...shown.map((a) => (a.module === 'house' ? `${a.label} (emergency page)` : a.label)), 'weather and bins'].join(', ');
}

/** The choices, one selected. `onOwn` adds "Choose the areas myself". */
export function PlaceChoice({ value, onChange, onOwn }: { value: DisplayPlace | 'own'; onChange: (place: DisplayPlace) => void; onOwn?: () => void }) {
  const row = (id: DisplayPlace | 'own', Icon: LucideIcon, title: string, about: string | null, choose: () => void) => (
    <button key={id} type="button" role="radio" aria-checked={value === id} className="set-choice" onClick={choose}>
      <span className="set-choice__icon">
        <Icon size={22} />
      </span>
      <span className="set-choice__text">
        <strong>{title}</strong>
        {about && <span className="muted">{about}</span>}
      </span>
    </button>
  );
  return (
    <div className="set-choices" role="radiogroup" aria-label="Where is this screen?">
      {DISPLAY_PLACES.map((p) => row(p, PLACES[p].icon, PLACE_NAMES[p], PLACES[p].about, () => onChange(p)))}
      {onOwn && row('own', SlidersHorizontal, 'Choose the areas myself', null, onOwn)}
    </div>
  );
}
