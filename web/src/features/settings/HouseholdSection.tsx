import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MapPin, Search, X } from 'lucide-react';
import { PLACEHOLDERS, type GeocodeResult, type HouseholdSettings, type SettingsPatch } from '@hearth/shared';
import { SimulatedTag } from '../demo';
import { api, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useMembers, useUpdateSettings } from '../../lib/hooks';
import { Field, IconButton, LoadingBlock, SegmentedControl, Select, Spinner, TextInput, toast, toastError } from '../../ui';
import { SettingsSection } from './SettingsSection';
import { AdminOnlyNotice, ErrorNote, FormGroup, Panel, SaveRow, useDraft } from './components';

type Region = HouseholdSettings['bankHolidayRegion'];

const REGION_LABEL: Record<Region, string> = {
  'england-and-wales': 'England and Wales',
  scotland: 'Scotland',
  'northern-ireland': 'Northern Ireland',
};
const UNITS_LABEL: Record<HouseholdSettings['units'], string> = { metric: 'Metric (°C, km)', imperial: 'Imperial (°F, miles)' };
const TIME_LABEL: Record<HouseholdSettings['timeFormat'], string> = { '24h': '24-hour (18:30)', '12h': '12-hour (6:30 pm)' };
const WEEK_LABEL: Record<HouseholdSettings['weekStartsOn'], string> = { 1: 'Monday', 0: 'Sunday' };

const UK_POSTCODE = /^[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}$/i;

interface HouseholdDraft {
  householdName: string;
  locationName: string;
  latitude: number | null;
  longitude: number | null;
  postcode: string;
  timezone: string;
  units: HouseholdSettings['units'];
  timeFormat: HouseholdSettings['timeFormat'];
  weekStartsOn: HouseholdSettings['weekStartsOn'];
  bankHolidayRegion: Region;
}

const toDraft = (s: HouseholdSettings): HouseholdDraft => ({
  householdName: s.householdName,
  locationName: s.locationName,
  latitude: s.latitude,
  longitude: s.longitude,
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
  if (settings.isError || !settings.data) return <ErrorNote message={settings.error?.message} onRetry={() => settings.refetch()} />;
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

  function submit(e: FormEvent) {
    e.preventDefault();
    if (invalid) return;
    const patch: SettingsPatch = { ...d, householdName: d.householdName.trim(), postcode: d.postcode.trim().toUpperCase() };
    update.mutate(patch, {
      onSuccess: async (saved) => {
        draft.replace(toDraft(saved));
        toast('Household settings saved', 'success');
        // The household name is shown in the app's header, which reads it from the sign-in status.
        if (saved.householdName !== settings.householdName) await refresh();
      },
      onError: toastError,
    });
  }

  return (
    <form className="set-stack" onSubmit={submit} noValidate>
      <SettingsSection title="Name">
        <Panel>
          <Field label="Household name" hint="Shown at the top of the app and on the wall display." error={nameError}>
            <TextInput value={d.householdName} onChange={(e) => draft.set({ householdName: e.target.value })} maxLength={60} />
          </Field>
        </Panel>
      </SettingsSection>

      <SettingsSection title="Where home is" description="Used for the weather, how far away things are, and ideas for days out.">
        <Panel>
          <LocationPicker
            locationName={d.locationName}
            latitude={d.latitude}
            longitude={d.longitude}
            onPick={(place, query) =>
              draft.set({
                locationName: place.name,
                latitude: place.latitude,
                longitude: place.longitude,
                // Searching by postcode? Fill the postcode box in too, unless they've already typed one.
                ...(UK_POSTCODE.test(query.trim()) && !d.postcode.trim() ? { postcode: query.trim().toUpperCase() } : {}),
              })
            }
            onClear={() => draft.set({ locationName: '', latitude: null, longitude: null })}
          />
          <Field label="Postcode" hint="Optional. Handy for anything looked up by postcode, like council bin days." error={postcodeError}>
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
              ) : (
                'Reminders, bin days and "today" all follow this.'
              )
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
          <Field label="Bank holidays" hint="Which UK bank holidays appear on the calendar.">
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
          <span className="muted">{draft.dirty ? 'You have unsaved changes.' : 'These settings apply to the whole family.'}</span>
        </SaveRow>
      </div>
    </form>
  );
}

/* ───────── Location search ───────── */

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

function LocationPicker({
  locationName,
  latitude,
  longitude,
  onPick,
  onClear,
}: {
  locationName: string;
  latitude: number | null;
  longitude: number | null;
  onPick: (place: GeocodeResult, query: string) => void;
  onClear: () => void;
}) {
  const [query, setQuery] = useState('');
  const term = useDebounced(query.trim(), 350);
  const active = term.length >= 3 && term === query.trim();
  const search = useQuery({
    queryKey: ['geocode', term],
    queryFn: () => api.get<GeocodeResult[]>(`/api/geocode${qs({ q: term })}`),
    enabled: term.length >= 3,
    staleTime: 600_000,
    retry: false,
  });
  const position = coords(latitude, longitude);
  const waiting = query.trim().length >= 3 && (!active || search.isFetching);

  return (
    <div className="set-location">
      <div className="set-place">
        <span className="set-place__icon">
          <MapPin size={20} />
        </span>
        <div className="set-place__text">
          <strong>{locationName || 'No home location yet'}</strong>
          <span className="muted tabular">{position ?? (locationName ? 'No map position — search below to pin it down.' : 'Search below to set it.')}</span>
        </div>
        {(locationName || position) && (
          <IconButton label="Clear home location" onClick={onClear}>
            <X size={18} />
          </IconButton>
        )}
      </div>
      <Field label={locationName ? 'Change it' : 'Find your town'} hint="Type a town, village or postcode, then pick the right one.">
        <span className="set-search">
          <Search size={18} className="set-search__icon" aria-hidden />
          <TextInput type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={PLACEHOLDERS.townOrPostcode} autoComplete="off" enterKeyHint="search" onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()} />
          {waiting && (
            <span className="set-search__busy">
              <Spinner size={16} />
            </span>
          )}
        </span>
      </Field>
      {active && !search.isFetching && search.isError && <p className="set-search__note">Place search isn't available just now. Check the server's internet connection and try again.</p>}
      {active && !search.isFetching && search.data && search.data.length === 0 && <p className="set-search__note">No places found for "{term}". Try a nearby town or the full postcode.</p>}
      {active && search.data && search.data.length > 0 && (
        <ul className="set-results" aria-label="Places found">
          {search.data.slice(0, 6).map((r) => (
            <li key={`${r.latitude},${r.longitude},${r.name}`}>
              <button
                type="button"
                onClick={() => {
                  onPick(r, query);
                  setQuery('');
                }}
              >
                <MapPin size={16} aria-hidden />
                <span>{r.name}</span>
                {r.simulated && <SimulatedTag title="A made-up place: demo mode searches a few fictional places instead of going online." />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
