import { useMemo, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MapPin, X } from 'lucide-react';
import { PLACEHOLDERS, type HouseholdSettings, type SettingsPatch } from '@homewick/shared';
import { api, isRefusal } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useMembers, useUpdateSettings } from '../../lib/hooks';
import { Button, Field, IconButton, LoadingBlock, SegmentedControl, Select, TextInput, toast, toastError } from '../../ui';
import { LocationPicker, type ConfirmedLocation } from '../weatherLocation/LocationPicker';
import { SettingsSection } from './SettingsSection';
import { changedFields } from './draft';
import { AdminOnlyNotice, ErrorNote, FormGroup, Panel, SaveRow, useDraft, useReportUnsaved } from './components';

type Region = HouseholdSettings['bankHolidayRegion'];

const REGION_LABEL: Record<Region, string> = {
  'england-and-wales': 'England and Wales',
  scotland: 'Scotland',
  'northern-ireland': 'Northern Ireland',
};
const UNITS_LABEL: Record<HouseholdSettings['units'], string> = { metric: 'Metric (°C, km)', imperial: 'Imperial (°F, miles)' };
const TIME_LABEL: Record<HouseholdSettings['timeFormat'], string> = { '24h': '24-hour (18:30)', '12h': '12-hour (6:30 pm)' };
const WEEK_LABEL: Record<HouseholdSettings['weekStartsOn'], string> = { 1: 'Monday', 0: 'Sunday' };

interface HouseholdDraft {
  householdName: string;
  postcode: string;
  timezone: string;
  units: HouseholdSettings['units'];
  timeFormat: HouseholdSettings['timeFormat'];
  weekStartsOn: HouseholdSettings['weekStartsOn'];
  bankHolidayRegion: Region;
}

const toDraft = (s: HouseholdSettings): HouseholdDraft => ({
  householdName: s.householdName,
  postcode: s.postcode,
  timezone: s.timezone,
  units: s.units,
  timeFormat: s.timeFormat,
  weekStartsOn: s.weekStartsOn,
  bankHolidayRegion: s.bankHolidayRegion,
});

/** Every IANA timezone the browser knows, always including the one in use. */
function timezoneOptions(current: string): string[] {
  let zones: string[] = [];
  try {
    zones = Intl.supportedValuesOf('timeZone');
  } catch {
    zones = ['Europe/London', 'Europe/Dublin', 'Europe/Paris', 'Europe/Berlin', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Australia/Sydney', 'Pacific/Auckland'];
  }
  const all = new Set(zones);
  all.add('UTC');
  if (current) all.add(current);
  return [...all].sort((a, b) => a.localeCompare(b));
}

const zoneLabel = (zone: string) => zone.replace(/_/g, ' ').replace(/\//g, ' / ');

function coords(lat: number | null, lon: number | null): string | null {
  if (lat === null || lon === null) return null;
  return `${Math.abs(lat).toFixed(3)}° ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(3)}° ${lon >= 0 ? 'E' : 'W'}`;
}

/** Shared query for the settings document, with loading and error states. */
export function useSettingsQuery() {
  return useQuery({ queryKey: ['settings'], queryFn: () => api.get<HouseholdSettings>('/api/settings'), staleTime: 5 * 60_000 });
}

/** Household-wide basics. Admins edit; everyone else sees what is set. */
export function HouseholdSection() {
  const { isAdmin } = useAuth();
  const settings = useSettingsQuery();
  if (settings.isLoading) return <LoadingBlock />;
  if (!settings.data || isRefusal(settings.error)) return <ErrorNote message={settings.error?.message} onRetry={() => settings.refetch()} />;
  return isAdmin ? <HouseholdForm settings={settings.data} /> : <HouseholdSummary settings={settings.data} />;
}

function HouseholdSummary({ settings }: { settings: HouseholdSettings }) {
  const admins = useMembers().filter((m) => m.role === 'admin').map((m) => m.name);
  const rows: [string, string][] = [
    ['Household name', settings.householdName],
    ['Home', settings.locationName || 'Not set'],
    ['Postcode', settings.postcode || 'Not set'],
    ['Timezone', zoneLabel(settings.timezone)],
    ['Units', UNITS_LABEL[settings.units]],
    ['Time format', TIME_LABEL[settings.timeFormat]],
    ['Week starts on', WEEK_LABEL[settings.weekStartsOn]],
    ['Bank holidays', REGION_LABEL[settings.bankHolidayRegion]],
  ];
  return (
    <>
      <AdminOnlyNotice admins={admins} what="change the household settings" />
      <SettingsSection title="How this household is set up">
        <Panel>
          <dl className="set-facts">
            {rows.map(([label, value]) => (
              <div key={label} className="set-facts__row">
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </Panel>
      </SettingsSection>
    </>
  );
}

function HouseholdForm({ settings }: { settings: HouseholdSettings }) {
  const update = useUpdateSettings();
  const { refresh } = useAuth();
  const source = useMemo(() => toDraft(settings), [settings]);
  const draft = useDraft(source);
  const d = draft.value;
  const zones = useMemo(() => timezoneOptions(d.timezone), [d.timezone]);
  const deviceZone = useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return '';
    }
  }, []);

  const nameError = d.householdName.trim() ? null : 'Give your household a name.';
  const postcodeError = d.postcode.trim().length > 12 ? "That's too long for a postcode." : null;
  const invalid = Boolean(nameError || postcodeError);

  async function save(): Promise<boolean> {
    if (invalid) return false;
    // Only what was changed here, so a page left open does not put back what someone else has since changed.
    const patch: SettingsPatch = changedFields(source, d);
    if (patch.householdName !== undefined) patch.householdName = patch.householdName.trim();
    if (patch.postcode !== undefined) patch.postcode = patch.postcode.trim().toUpperCase();
    try {
      const saved = await update.mutateAsync(patch);
      draft.replace(toDraft(saved));
      toast('Household settings saved', 'success');
      // The household name is shown in the app's header, which reads it from the sign-in status.
      if (saved.householdName !== settings.householdName) await refresh();
      return true;
    } catch (err) {
      toastError(err);
      return false;
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void save();
  }

  // Finish setting up's "Done, next" saves these instead of leaving them behind.
  useReportUnsaved(draft.dirty, save);

  return (
    <form className="set-stack" onSubmit={submit} noValidate>
      <SettingsSection title="Name">
        <Panel>
          <Field label="Household name" error={nameError}>
            <TextInput value={d.householdName} onChange={(e) => draft.set({ householdName: e.target.value })} maxLength={60} />
          </Field>
        </Panel>
      </SettingsSection>

      <SettingsSection title="Where home is" description="Used for the weather, and to measure distances.">
        <Panel>
          <WeatherLocation settings={settings} onPostcodeSaved={(postcode) => draft.set({ postcode })} />
          <Field label="Postcode" hint="Optional. Saved when you press Save changes." error={postcodeError}>
            <TextInput className="set-short" value={d.postcode} onChange={(e) => draft.set({ postcode: e.target.value })} maxLength={12} autoComplete="postal-code" autoCapitalize="characters" placeholder={PLACEHOLDERS.postcode} />
          </Field>
        </Panel>
      </SettingsSection>

      <SettingsSection title="Time and units">
        <Panel>
          <Field
            label="Timezone"
            hint={
              deviceZone && deviceZone !== d.timezone ? (
                <>
                  This device is on {zoneLabel(deviceZone)}.{' '}
                  <button type="button" className="set-linkbtn" onClick={() => draft.set({ timezone: deviceZone })}>
                    Use that
                  </button>
                </>
              ) : undefined
            }
          >
            <Select value={d.timezone} onChange={(e) => draft.set({ timezone: e.target.value })}>
              {zones.map((z) => (
                <option key={z} value={z}>
                  {zoneLabel(z)}
                </option>
              ))}
            </Select>
          </Field>
          <FormGroup label="Units">
            <SegmentedControl
              value={d.units}
              onChange={(units) => draft.set({ units })}
              options={[
                { value: 'metric', label: '°C and km' },
                { value: 'imperial', label: '°F and miles' },
              ]}
            />
          </FormGroup>
          <FormGroup label="Time format">
            <SegmentedControl
              value={d.timeFormat}
              onChange={(timeFormat) => draft.set({ timeFormat })}
              options={[
                { value: '24h', label: '18:30' },
                { value: '12h', label: '6:30 pm' },
              ]}
            />
          </FormGroup>
          <FormGroup label="Week starts on">
            <SegmentedControl
              value={String(d.weekStartsOn) as '0' | '1'}
              onChange={(v) => draft.set({ weekStartsOn: v === '0' ? 0 : 1 })}
              options={[
                { value: '1', label: 'Monday' },
                { value: '0', label: 'Sunday' },
              ]}
            />
          </FormGroup>
          <Field label="Bank holidays">
            <Select value={d.bankHolidayRegion} onChange={(e) => draft.set({ bankHolidayRegion: e.target.value as Region })}>
              {(Object.keys(REGION_LABEL) as Region[]).map((r) => (
                <option key={r} value={r}>
                  {REGION_LABEL[r]}
                </option>
              ))}
            </Select>
          </Field>
        </Panel>
      </SettingsSection>

      <div className="set-savebar">
        <SaveRow dirty={draft.dirty} saving={update.isPending} disabled={invalid} onDiscard={draft.reset} label="Save changes">
          <span className="muted">{draft.dirty ? 'You have unsaved changes.' : 'For the whole family.'}</span>
        </SaveRow>
      </div>
    </form>
  );
}

/* ───────── Weather location ───────── */

/**
 * Where the weather is for. Saves on its own (name and both coordinates together, through the usual settings
 * route), not with the form's Save button, so a failed change leaves the previous location exactly as it was.
 */
function WeatherLocation({ settings, onPostcodeSaved }: { settings: HouseholdSettings; onPostcodeSaved: (postcode: string) => void }) {
  const update = useUpdateSettings();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const position = coords(settings.latitude, settings.longitude);
  const hasLocation = settings.latitude !== null && settings.longitude !== null;
  // For a household that never had a position: start from what it already told us, without sending any of it anywhere.
  const prefill = settings.postcode.trim() || settings.locationName.trim();

  async function confirm(loc: ConfirmedLocation): Promise<void> {
    // One request: the label and both numbers together, plus the postcode only if the person asked for it.
    const saved = await update.mutateAsync({ locationName: loc.locationName, latitude: loc.latitude, longitude: loc.longitude, ...(loc.postcode ? { postcode: loc.postcode } : {}) });
    // Today, the wall display and the other tabs ask for the forecast again (other devices hear it from the server).
    // The form below keeps its own copy of the postcode: bring it along, or a later Save changes would put the old one back.
    if (loc.postcode) onPostcodeSaved(saved.postcode);
    await qc.invalidateQueries({ queryKey: ['weather'] });
    toast(`Weather is now for ${saved.locationName}`, 'success');
    setOpen(false);
  }

  return (
    <div className="set-location">
      <div className="set-place">
        <span className="set-place__icon">
          <MapPin size={20} />
        </span>
        <div className="set-place__text">
          <strong>{settings.locationName || (hasLocation ? 'Weather location' : 'No weather location yet')}</strong>
          <span className="muted tabular">{position ?? (settings.locationName ? 'No map position yet, so no weather.' : 'Without one, there is no weather.')}</span>
        </div>
        {hasLocation && (
          <IconButton label="Clear the weather location" onClick={() => void clear()}>
            <X size={18} />
          </IconButton>
        )}
      </div>
      {!open ? (
        <div>
          <Button onClick={() => setOpen(true)}>{hasLocation ? 'Change weather location' : 'Set weather location'}</Button>
        </div>
      ) : (
        <LocationPicker savedPostcode={settings.postcode} initialQuery={hasLocation ? '' : prefill} activeName={hasLocation ? settings.locationName : ''} onConfirm={confirm} />
      )}
      {open && (
        <div>
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
        </div>
      )}
    </div>
  );

  async function clear() {
    try {
      await update.mutateAsync({ locationName: '', latitude: null, longitude: null });
      await qc.invalidateQueries({ queryKey: ['weather'] });
      toast('Weather location cleared', 'success');
    } catch (err) {
      toastError(err);
    }
  }
}
