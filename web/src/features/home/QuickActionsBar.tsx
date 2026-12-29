import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { CalendarPlus, Flame, ImagePlus, ListPlus } from 'lucide-react';
import { useAssistantStatus } from '../assistant/data';
import { useModuleEnabled } from '../../shell/areas';
import { quickActionsFor } from './quickActions';

/** DOM id of the shopping quick-add field further down the page (see ShoppingQuickAdd). */
export const SHOPPING_INPUT_ID = 'home-shopping-input';

/** Up to four things people open the app to do, one thumb-tap away; areas switched off leave theirs out. */
export function QuickActions() {
  const navigate = useNavigate();
  // "Ask Ember" only for people who can use it (a child only once a parent has said yes).
  const ember = useAssistantStatus().data?.available === true;
  // Children may not know who Ember is: say it is the app's helper.
  const child = useAuth().role === 'child';
  const enabled = useModuleEnabled();
  const shown = quickActionsFor(enabled, ember);
  const has = (id: ReturnType<typeof quickActionsFor>[number]) => shown.includes(id);

  // "Add to list" jumps straight to the inline shopping field when it is on the page; otherwise to Lists.
  const addToList = () => {
    const input = document.getElementById(SHOPPING_INPUT_ID) as HTMLInputElement | null;
    if (!input) return navigate('/lists');
    input.focus({ preventScroll: true });
    input.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };

  return (
    <nav className={`home-actions home-actions--${shown.length}`} aria-label="Quick actions">
      <Link to="/calendar?new=1" className="home-action home-action--event">
        <span className="home-action__icon">
          <CalendarPlus size={22} aria-hidden />
        </span>
        <span className="home-action__label">Add event</span>
      </Link>
      {has('list') && (
        <button type="button" className="home-action home-action--list" onClick={addToList}>
          <span className="home-action__icon">
            <ListPlus size={22} aria-hidden />
          </span>
          <span className="home-action__label">Add to list</span>
        </button>
      )}
      {has('ember') && (
        <Link to="/assistant" className="home-action home-action--ember">
          <span className="home-action__icon">
            <Flame size={22} aria-hidden />
          </span>
          <span className="home-action__label">{child ? 'Ask Ember, our helper' : 'Ask Ember'}</span>
        </Link>
      )}
      {has('photos') && (
        <Link to="/photos" className="home-action home-action--photos">
          <span className="home-action__icon">
            <ImagePlus size={22} aria-hidden />
          </span>
          <span className="home-action__label">Add photos</span>
        </Link>
      )}
    </nav>
  );
}
