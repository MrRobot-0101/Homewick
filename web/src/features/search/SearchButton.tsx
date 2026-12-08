import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { IconButton } from '../../ui';

/**
 * The search button for the shell's header: opens /search. Also answers "/" (and Ctrl/⌘+K) on a keyboard,
 * unless someone is typing in a box (`shortcuts={false}` for a second copy on the same screen). Shows nothing on a
 * wall display, which has no search.
 */
export function SearchButton({ shortcuts = true }: { shortcuts?: boolean } = {}) {
  const { isDisplay } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (isDisplay || !shortcuts) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
      const shortcut = (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) || (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey));
      if (!shortcut) return;
      e.preventDefault();
      navigate('/search');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isDisplay, shortcuts, navigate]);

  if (isDisplay) return null;
  return (
    <IconButton label="Search" onClick={() => navigate('/search')}>
      <Search size={20} />
    </IconButton>
  );
}

export default SearchButton;
