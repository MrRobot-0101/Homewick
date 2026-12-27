import { useMemo, useRef, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, Search, X } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { useSettings } from '../../lib/hooks';
import { useLicence } from '../../lib/licence';
import { useModuleEnabled } from '../../shell/areas';
import { useOffers } from './integrations';
import { useAssistantStatus } from '../assistant/data';
import { IconButton, TextInput } from '../../ui';
import type { JumpState } from './jumpToSetting';
import { searchSettings, type FoundSetting } from './search';

/**
 * The search box above the Settings menu, with the settings that match under it while there is something in it (the menu
 * makes way for them). The words stay in the box after a result is opened, so Back on a phone comes back to the results.
 */
export function SettingsSearch({ text, onText }: { text: string; onText: (text: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const { isAdmin, isAdult } = useAuth();
  const enabled = useModuleEnabled();
  const cloud = useSettings()?.integrationStatus?.providedByCloud;
  const offered = useOffers();
  // Off for this person: their Ember page has nothing to set.
  const ember = useAssistantStatus().data?.available !== false;
  const licence = useLicence();
  const { isLoading: licenceLoading } = licence;
  const features = licence.data?.features;

  const found = useMemo(
    // As elsewhere: a licence that can't be asked about (offline, nothing kept) counts as having everything, and the server decides.
    () => searchSettings(text, { isAdmin, isAdult, enabled, cloud, ember, offered, entitled: (f) => !licenceLoading && (features?.[f] ?? 'full') === 'full' }),
    [text, isAdmin, isAdult, enabled, cloud, ember, offered, licenceLoading, features],
  );
  const searching = text.trim() !== '';

  const clear = () => {
    onText('');
    input.current?.focus();
  };

  // Tab works as for any list of links; the arrow keys, Enter in the box and Escape are the quick way.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || !searching) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      clear();
      return;
    }
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    const stops = [input.current, ...(box.current?.querySelectorAll<HTMLElement>('.set-found__hit') ?? [])];
    const at = stops.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    e.preventDefault();
    stops[Math.min(Math.max(at + step, 0), stops.length - 1)]?.focus();
  };

  return (
    <div className="set-finder" ref={box} onKeyDown={onKeyDown}>
      <form
        className="set-finder__box"
        role="search"
        aria-label="Settings"
        onSubmit={(e) => {
          e.preventDefault();
          box.current?.querySelector<HTMLElement>('.set-found__hit')?.click();
        }}
      >
        <Search size={18} className="set-finder__icon" aria-hidden />
        <TextInput
          ref={input}
          type="search"
          inputMode="search"
          enterKeyHint="go"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-label="Find a setting"
          placeholder="Find a setting"
          value={text}
          maxLength={60}
          onChange={(e) => onText(e.target.value)}
        />
        {text && (
          <IconButton label="Clear the search" size="sm" onClick={clear}>
            <X size={18} />
          </IconButton>
        )}
      </form>
      <p className="sr-only" role="status">
        {!searching ? '' : found.length === 0 ? 'No settings found' : found.length === 1 ? '1 setting found' : `${found.length} settings found`}
      </p>
      {!searching ? null : found.length > 0 ? (
        <ul className="set-menu__list set-found" aria-label="Settings found">
          {found.map((f) => (
            <Hit key={f.key} found={f} />
          ))}
        </ul>
      ) : (
        <div className="set-found__none">
          <p>
            <strong>Nothing found for “{text.trim()}”.</strong> Try another word.
          </p>
          {!isAdmin && <p className="muted">{isAdult ? 'Some settings are only for a family admin, so they are not listed here.' : 'Some settings are only for grown-ups. Ask one if you need help.'}</p>}
        </div>
      )}
    </div>
  );
}

function Hit({ found: { section, setting, to, at } }: { found: FoundSetting }) {
  const state: JumpState = { jumpTo: at };
  return (
    <li>
      <Link to={to} state={state} className="set-menu__item set-found__hit">
        <span className="set-menu__icon">
          <section.icon size={20} />
        </span>
        <span className="set-menu__text">
          <span className="set-menu__title set-found__title">{setting ?? section.title}</span>
          <span className="set-menu__desc">
            {setting && <span className="sr-only">in </span>}
            {setting ? section.title : section.description}
          </span>
        </span>
        <ChevronRight size={18} className="set-menu__chev" aria-hidden />
      </Link>
    </li>
  );
}
