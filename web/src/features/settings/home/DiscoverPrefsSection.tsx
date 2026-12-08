import { useEffect, useMemo, useState, type CSSProperties, type FormEvent } from 'react';
import { Compass, Plus, Sparkles, X } from 'lucide-react';
import { useAuth } from '../../../lib/auth';
import { Button, LoadingBlock, TextInput, toast } from '../../../ui';
import { SettingsSection } from '../SettingsSection';
import { useOptimisticSettings, useSettingsQuery } from './data';
import { Callout, Panel, QueryError, ReadOnlyNote, SectionStack } from './parts';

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
  const { patch } = useOptimisticSettings();
  const settings = settingsQ.data;

  const interests = useMemo(() => settings?.interests ?? [], [settings?.interests]);
  const [draft, setDraft] = useState('');
  /** Slider position while it is being dragged; null once saved. */
  const [radiusDraft, setRadiusDraft] = useState<number | null>(null);

  const savedRadius = clampRadius(settings?.searchRadiusKm ?? 40);
  const radius = radiusDraft ?? savedRadius;

  // Save the distance a moment after the slider comes to rest, not on every step of the drag.
  useEffect(() => {
    if (radiusDraft === null) return;
    const t = window.setTimeout(() => {
      if (radiusDraft !== settings?.searchRadiusKm) patch({ searchRadiusKm: radiusDraft });
      setRadiusDraft(null);
    }, 500);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [radiusDraft]);

  const setInterests = (next: string[]) => patch({ interests: next });

  const add = (raw: string): boolean => {
    const additions: string[] = [];
    for (const part of raw.split(',')) {
      const value = part.trim().replace(/\s+/g, ' ').slice(0, MAX_LENGTH);
      if (value && !interests.some((i) => same(i, value)) && !additions.some((a) => same(a, value))) additions.push(value);
    }
    if (!additions.length) return false;
    if (interests.length + additions.length > MAX_INTERESTS) {
      toast(`That's plenty — ${MAX_INTERESTS} interests at most`, 'error');
      return false;
    }
    setInterests([...interests, ...additions]);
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

  const remove = (interest: string) => setInterests(interests.filter((i) => i !== interest));

  const suggestions = SUGGESTED.filter((s) => !interests.some((i) => same(i, s)));
  const units = settings?.units ?? 'metric';
  const fill = ((radius - RADIUS_MIN) / (RADIUS_MAX - RADIUS_MIN)) * 100;

  if (settingsQ.isPending) {
    return (
      <SectionStack>
        <SettingsSection title="Interests" description="What your family enjoys doing.">
          <Panel>
            <LoadingBlock label="Loading your preferences…" />
          </Panel>
        </SettingsSection>
      </SectionStack>
    );
  }
  if (settingsQ.isError || !settings) {
    return (
      <SectionStack>
        <SettingsSection title="Interests" description="What your family enjoys doing.">
          <QueryError error={settingsQ.error} onRetry={() => settingsQ.refetch()} what="your Discover preferences" />
        </SettingsSection>
      </SectionStack>
    );
  }

  return (
    <SectionStack>
      <SettingsSection title="Interests" description="What your family enjoys doing. Homewick leans on these when it suggests things to do.">
        {!isAdmin && <ReadOnlyNote>Only the person who looks after Homewick (an admin) can change these.</ReadOnlyNote>}

        <Panel flush className="hs-interests">
          {interests.length === 0 ? (
            <p className="muted hs-quiet">{isAdmin ? 'Nothing chosen yet — pick a few below, or add your own.' : 'No interests have been chosen yet.'}</p>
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

      <SettingsSection title="How far to look" description={`The distance from ${settings.locationName || 'home'} that Homewick searches for events and days out.`}>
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
                onChange={(e) => setRadiusDraft(Number(e.target.value))}
                aria-label="Search distance"
                aria-valuetext={distanceLabel(radius, units)}
              />
              <div className="hs-range__scale muted" aria-hidden="true">
                <span>{units === 'imperial' ? `${miles(RADIUS_MIN)} miles` : `${RADIUS_MIN} km`}</span>
                <span>{units === 'imperial' ? `${miles(RADIUS_MAX)} miles` : `${RADIUS_MAX} km`}</span>
              </div>
            </>
          ) : null}
          <p className="muted hs-radius__hint">{radius <= 15 ? 'Close to home: local events and short trips only.' : radius <= 60 ? 'A comfortable drive: nearby towns and day trips.' : 'Further afield: bigger days out and nights away.'}</p>
        </Panel>

        <Callout tone="neutral" icon={<Sparkles size={18} />} title="How Homewick uses these">
          When there's a free day, a sunny weekend or a school holiday coming, Homewick and Ember look for nearby events, deals and ideas within this distance, and put the ones that match your interests first. Change them whenever you like — suggestions refresh on their own.
        </Callout>
      </SettingsSection>
    </SectionStack>
  );
}
