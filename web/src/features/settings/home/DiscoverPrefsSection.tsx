import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { Compass, Plus, X } from 'lucide-react';
import { useAuth } from '../../../lib/auth';
import { Button, LoadingBlock, TextInput, toast } from '../../../ui';
import { SettingsSection } from '../SettingsSection';
import { useOptimisticSettings, useSettingsQuery } from './data';
import { Panel, QueryError, ReadOnlyNote, SectionStack } from './parts';
import { isRefusal } from '../../../lib/api';

const SUGGESTED = ['Musicals', 'Theatre', 'Live music', 'Comedy', 'Cinema', 'Walking', 'Cycling', 'Beaches', 'Castles & history', 'Museums', 'Gardens', 'Wildlife & zoos', 'Theme parks', 'Food & restaurants', 'Spa', 'Swimming', 'Football', 'Crafts', 'Festivals & markets'];

const RADIUS_MIN = 5;
const RADIUS_MAX = 150;
const RADIUS_STEP = 5;
const MAX_INTERESTS = 40;
const MAX_LENGTH = 40;
const KM_PER_MILE = 1.609344;

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const clampRadius = (km: number) => Math.min(RADIUS_MAX, Math.max(RADIUS_MIN, Math.round(km / RADIUS_STEP) * RADIUS_STEP));
const miles = (km: number) => Math.round(km / KM_PER_MILE);

function distanceLabel(km: number, units: 'metric' | 'imperial'): string {
  return units === 'imperial' ? `${miles(km)} miles (${km} km)` : `${km} km`;
}

/** Settings → Discover: the interests and distance that steer suggestions. */
export function DiscoverPrefsSection() {
  const { isAdmin } = useAuth();
  const settingsQ = useSettingsQuery();
  // One save at a time, so they reach the server in the order they were made.
  const { patch } = useOptimisticSettings('discover-prefs');
  const settings = settingsQ.data;

  // Several taps quickly are several saves. Until the last is back, the answer to an earlier one is out of date.
  const latest = useRef<string[] | null>(null);
  const saving = useRef(0);
  /** The list to build on: what was last chosen, even before the screen has caught up with it. */
  const chosen = () => latest.current ?? settings?.interests ?? [];
  const interests = chosen();
  const [draft, setDraft] = useState('');
  /** Slider position while it is being dragged; null once saved. */
  const [radiusDraft, setRadiusDraft] = useState<number | null>(null);

  const savedRadius = clampRadius(settings?.searchRadiusKm ?? 40);
  const radius = radiusDraft ?? savedRadius;

  /** The distance not yet saved, and the way to save it: also used when the page is left before the pause is over. */
  const waiting = useRef<number | null>(null);
  const saveRadius = useRef(() => undefined as void);
  saveRadius.current = () => {
    const km = waiting.current;
    waiting.current = null;
    if (km !== null && km !== settings?.searchRadiusKm) patch({ searchRadiusKm: km });
  };
  useEffect(() => () => saveRadius.current(), []);

  // Save the distance a moment after the slider comes to rest, not on every step of the drag.
  useEffect(() => {
    if (radiusDraft === null) return;
    const t = window.setTimeout(() => {
      saveRadius.current();
      setRadiusDraft(null);
    }, 500);
    return () => window.clearTimeout(t);
  }, [radiusDraft]);

  const setInterests = (next: string[]) => {
    latest.current = next;
    saving.current += 1;
    patch(
      { interests: next },
      {
        onSuccess: () => {
          if (--saving.current === 0) latest.current = null;
        },
        onError: () => {
          saving.current -= 1;
          latest.current = null;
        },
      },
    );
  };

  const add = (raw: string): boolean => {
    const base = chosen();
    const additions: string[] = [];
    for (const part of raw.split(',')) {
      const value = part.trim().replace(/\s+/g, ' ').slice(0, MAX_LENGTH);
      if (value && !base.some((i) => same(i, value)) && !additions.some((a) => same(a, value))) additions.push(value);
    }
    if (!additions.length) return false;
    if (base.length + additions.length > MAX_INTERESTS) {
      toast(`That's plenty — ${MAX_INTERESTS} interests at most`, 'error');
      return false;
    }
    setInterests([...base, ...additions]);
    return true;
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) return;
    if (add(draft)) setDraft('');
    else if (interests.some((i) => draft.split(',').some((p) => same(i, p)))) {
      toast("That one's already on the list", 'info');
      setDraft('');
    }
  };

  const remove = (interest: string) => setInterests(chosen().filter((i) => i !== interest));

  const suggestions = SUGGESTED.filter((s) => !interests.some((i) => same(i, s)));
  const units = settings?.units ?? 'metric';
  const fill = ((radius - RADIUS_MIN) / (RADIUS_MAX - RADIUS_MIN)) * 100;

  if (settingsQ.isPending) {
    return (
      <SectionStack>
        <SettingsSection title="Interests">
          <Panel>
            <LoadingBlock label="Loading your preferences…" />
          </Panel>
        </SettingsSection>
      </SectionStack>
    );
  }
  if (!settings || isRefusal(settingsQ.error)) {
    return (
      <SectionStack>
        <SettingsSection title="Interests">
          <QueryError error={settingsQ.error} onRetry={() => settingsQ.refetch()} what="your Discover preferences" />
        </SettingsSection>
      </SectionStack>
    );
  }

  return (
    <SectionStack>
      <SettingsSection title="Interests">
        {!isAdmin && <ReadOnlyNote>Only an admin can change these.</ReadOnlyNote>}

        <Panel flush className="hs-interests">
          {interests.length === 0 ? (
            <p className="muted hs-quiet">{isAdmin ? 'Pick a few below, or add your own.' : 'None chosen yet.'}</p>
          ) : (
            <ul className="hs-tags" aria-label="Chosen interests">
              {interests.map((interest) => (
                <li key={interest}>
                  {isAdmin ? (
                    <button type="button" className="hs-tag hs-tag--on" onClick={() => remove(interest)} aria-label={`Remove ${interest}`} title={`Remove ${interest}`}>
                      {interest}
                      <X size={15} aria-hidden="true" />
                    </button>
                  ) : (
                    <span className="hs-tag hs-tag--on hs-tag--static">{interest}</span>
                  )}
                </li>
              ))}
            </ul>
          )}

          {isAdmin && (
            <>
              <form className="hs-addrow" onSubmit={submit}>
                <TextInput value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Add your own…" maxLength={120} aria-label="Add an interest" enterKeyHint="done" />
                <Button type="submit" icon={<Plus size={18} />} disabled={!draft.trim()}>
                  Add
                </Button>
              </form>

              {suggestions.length > 0 && (
                <div className="hs-group">
                  <span className="hs-group__label">Ideas</span>
                  <ul className="hs-tags" aria-label="Suggested interests">
                    {suggestions.map((s) => (
                      <li key={s}>
                        <button type="button" className="hs-tag" onClick={() => add(s)} aria-label={`Add ${s}`}>
                          <Plus size={15} aria-hidden="true" />
                          {s}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </Panel>
      </SettingsSection>

      <SettingsSection title="How far to look" description={`From ${settings.locationName || 'home'}.`}>
        <Panel flush className="hs-radius">
          <div className="hs-radius__value">
            <Compass size={22} aria-hidden="true" />
            <strong className="tabular">{units === 'imperial' ? `${miles(radius)} miles` : `${radius} km`}</strong>
            {units === 'imperial' && <span className="muted tabular">{radius} km</span>}
          </div>
          {isAdmin ? (
            <>
              <input
                className="hs-range"
                type="range"
                min={RADIUS_MIN}
                max={RADIUS_MAX}
                step={RADIUS_STEP}
                value={radius}
                style={{ '--fill': `${fill}%` } as CSSProperties}
                onChange={(e) => {
                  waiting.current = Number(e.target.value);
                  setRadiusDraft(waiting.current);
                }}
                aria-label="Search distance"
                aria-valuetext={distanceLabel(radius, units)}
              />
              <div className="hs-range__scale muted" aria-hidden="true">
                <span>{units === 'imperial' ? `${miles(RADIUS_MIN)} miles` : `${RADIUS_MIN} km`}</span>
                <span>{units === 'imperial' ? `${miles(RADIUS_MAX)} miles` : `${RADIUS_MAX} km`}</span>
              </div>
            </>
          ) : null}
        </Panel>

      </SettingsSection>
    </SectionStack>
  );
}
