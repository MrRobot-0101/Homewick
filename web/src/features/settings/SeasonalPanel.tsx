/**
 * Settings → Wall display → Seasonal appearance: artwork behind the panels at certain times of year.
 * Off until a household chooses it. The dates come from `seasons.ts`, which the display itself uses.
 */
import { useRef } from 'react';
import { Link } from 'react-router-dom';
import { defaultSeasonal, isSeasonMode, isSeasonTheme, nextSeasonDates, SEASON_INFO, SEASON_THEMES, seasonToShow, type DisplaySettings, type HouseholdSettings, type SeasonalAppearance, type SeasonGroup, type SeasonMode, type SeasonPlace, type SeasonTheme } from '@homewick/shared';
import { Checkbox, Field, Select, Switch } from '../../ui';
import { dayAt, useClock } from '../display/time';
import { AutosaveStatus, FormGroup, Panel } from './components';
import { SettingsSection } from './SettingsSection';

const GROUPS: { group: SeasonGroup; label: string; hint?: string }[] = [
  { group: 'season', label: 'Seasons' },
  { group: 'occasion', label: 'Occasions', hint: 'These show in place of the season.' },
  { group: 'day', label: 'Single days', hint: 'A few decorations along the top edge, for the day.' },
];
const of = (group: SeasonGroup) => SEASON_THEMES.filter((t) => SEASON_INFO[t].group === group);

const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const words = (date: string) => day.format(new Date(`${date}T00:00:00Z`));

/** "1 December to 5 January", or null where the occasion is not kept. */
export function seasonDatesInWords(theme: SeasonTheme, today: string, place: SeasonPlace): string | null {
  const d = nextSeasonDates(theme, today, place);
  if (!d) return null;
  return d.from === d.to ? words(d.from) : `${words(d.from)} to ${words(d.to)}`;
}

/** Off, automatic, or one theme all the time. Used for the household and for one display. */
export function SeasonModeSelect({ value, onChange }: { value: SeasonMode; onChange: (mode: SeasonMode) => void }) {
  return (
    <Select value={value} onChange={(e) => isSeasonMode(e.target.value) && onChange(e.target.value)}>
      <option value="off">Off</option>
      <option value="automatic">Automatic, by date</option>
      {GROUPS.map(({ group, label }) => (
        <optgroup key={group} label={`${label}, kept up all the time`}>
          {of(group).map((t) => (
            <option key={t} value={t}>
              {SEASON_INFO[t].name}
            </option>
          ))}
        </optgroup>
      ))}
    </Select>
  );
}

export function SeasonMovementSwitch({ checked, onChange }: { checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <Switch
      checked={checked}
      onChange={onChange}
      label="Gentle movement"
      description="Every few minutes a little snow, or a few petals or leaves, drift down behind the panels. Never at night, and never on a device set to reduce motion. Leave it off for a Raspberry Pi or an older tablet."
    />
  );
}

interface SeasonalPanelProps {
  settings: HouseholdSettings;
  save: (display: Partial<DisplaySettings>) => void;
  state: 'idle' | 'saving' | 'saved';
  /** A display with its own set-up goes by date, so the list below matters even where the household's choice does not. */
  displayByDate: boolean;
}

export function SeasonalPanel({ settings, save, state, displayByDate }: SeasonalPanelProps) {
  // Several boxes ticked quickly are several saves. Until the last is back, the answer to an earlier one is out of date.
  const latest = useRef<SeasonalAppearance | null>(null);
  const seasonal = (state === 'saving' && latest.current) || settings.display.seasonal || defaultSeasonal();
  const today = useClock((m) => dayAt(m, settings.timezone));
  const place: SeasonPlace = { region: settings.bankHolidayRegion, country: settings.country };
  const set = (patch: Partial<SeasonalAppearance>) => {
    latest.current = { ...seasonal, ...patch };
    save({ seasonal: latest.current });
  };
  const toggle = (theme: SeasonTheme, on: boolean) => set({ themes: SEASON_THEMES.filter((t) => (t === theme ? on : seasonal.themes.includes(t))) });
  const showing = seasonToShow(seasonal, today, place);
  const byDate = seasonal.mode === 'automatic';
  const previews = isSeasonTheme(seasonal.mode) ? [seasonal.mode] : seasonal.themes.filter((t) => nextSeasonDates(t, today, place));

  return (
    <SettingsSection title="Seasonal appearance" actions={<AutosaveStatus state={state} />}>
      <Panel>
        <div className="set-form">
          <Field label="Seasonal artwork" hint="Behind the panels, never over them. The panels, the layout and the photos stay as they are.">
            <SeasonModeSelect value={seasonal.mode} onChange={(mode) => set({ mode })} />
          </Field>
          {!byDate && displayByDate && <p className="dash-row__note">A display with its own set-up goes by date. It shows the ones ticked here.</p>}
          {(byDate || displayByDate) &&
            GROUPS.map(({ group, label, hint }) => (
              <FormGroup key={group} label={label} hint={hint}>
                <ul className="set-checks set-checks--seasons">
                  {of(group).map((t) => {
                    const dates = seasonDatesInWords(t, today, place);
                    // Bonfire Night outside Great Britain: nothing to switch on by date.
                    if (!dates) return null;
                    return (
                      <li key={t}>
                        <Checkbox
                          checked={seasonal.themes.includes(t)}
                          onChange={(on) => toggle(t, on)}
                          label={
                            <span className="set-checks__label">
                              <span>{SEASON_INFO[t].name}</span>
                              <span className="muted">{dates}</span>
                            </span>
                          }
                        />
                      </li>
                    );
                  })}
                </ul>
              </FormGroup>
            ))}
          {seasonal.mode !== 'off' && (
            <>
              <SeasonMovementSwitch checked={seasonal.movement} onChange={(movement) => set({ movement })} />
              <p className="dash-row__note">
                {showing ? `Showing now: ${SEASON_INFO[showing].name}.` : 'Nothing is in season today, so displays have their ordinary look.'}
                {previews.length > 0 && ' See one in the preview: '}
                {previews.map((t, i) => (
                  <span key={t}>
                    {i > 0 && ', '}
                    <Link to={`/display?season=${t}`}>{SEASON_INFO[t].name}</Link>
                  </span>
                ))}
              </p>
            </>
          )}
        </div>
      </Panel>
    </SettingsSection>
  );
}
