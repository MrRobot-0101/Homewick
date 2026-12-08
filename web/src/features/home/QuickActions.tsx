import { Link, useNavigate } from 'react-router-dom';
import { CalendarPlus, Flame, ImagePlus, ListPlus } from 'lucide-react';

/** DOM id of the shopping quick-add field further down the page (see ShoppingQuickAdd). */
export const SHOPPING_INPUT_ID = 'home-shopping-input';

/** The four things people open the app to do, one thumb-tap away. */
export function QuickActions() {
  const navigate = useNavigate();

  // "Add to list" jumps straight to the inline shopping field when it is on the page; otherwise to Lists.
  const addToList = () => {
    const input = document.getElementById(SHOPPING_INPUT_ID) as HTMLInputElement | null;
    if (!input) return navigate('/lists');
    input.focus({ preventScroll: true });
    input.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };

  return (
    <nav className="home-actions" aria-label="Quick actions">
      <Link to="/calendar?new=1" className="home-action home-action--event">
        <span className="home-action__icon">
          <CalendarPlus size={22} aria-hidden />
        </span>
        <span className="home-action__label">Add event</span>
      </Link>
      <button type="button" className="home-action home-action--list" onClick={addToList}>
        <span className="home-action__icon">
          <ListPlus size={22} aria-hidden />
        </span>
        <span className="home-action__label">Add to list</span>
      </button>
      <Link to="/assistant" className="home-action home-action--ember">
        <span className="home-action__icon">
          <Flame size={22} aria-hidden />
        </span>
        <span className="home-action__label">Ask Ember</span>
      </Link>
      <Link to="/photos" className="home-action home-action--photos">
        <span className="home-action__icon">
          <ImagePlus size={22} aria-hidden />
        </span>
        <span className="home-action__label">Add photos</span>
      </Link>
    </nav>
  );
}
