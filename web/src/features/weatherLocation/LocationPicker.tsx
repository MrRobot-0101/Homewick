import { useId, useReducer, useRef, useState } from 'react';
import { CircleAlert, LocateFixed, MapPin, Search } from 'lucide-react';
import { PLACEHOLDERS, type GeocodeOutcome, type GeocodeResult } from '@homewick/shared';
import { SimulatedTag } from '../demo';
import { api, qs } from '../../lib/api';
import { Button, Checkbox, Field, TextInput } from '../../ui';
import { PositionError, currentPosition, geolocationAvailable } from '../location/device';
import { canSearch, checkManual, describePosition, explain, initialPicker, nextSearchId, outcomeFromError, pickerReducer, postcodeOffer, roundForWeather } from './pickerLogic';
import './weatherLocation.css';

/** What the person confirmed: saved together, so a name never travels without its own position. */
export interface ConfirmedLocation {
  locationName: string;
  latitude: number;
  longitude: number;
  /** Set only when the person chose to update the household postcode too. */
  postcode?: string;
}

interface Props {
  /** The postcode the household has saved now (for the "update it?" offer). */
  savedPostcode: string;
  /** Words to start the search box with. Nothing is searched until the person presses Search. */
  initialQuery?: string;
  /** Called when the person confirms. Reject to say it did not work: the picker keeps the choice and offers a retry. */
  onConfirm: (location: ConfirmedLocation) => Promise<void> | void;
  /** What stays in use if saving fails ("Bristol"), for the message. Empty when nothing is set. */
  activeName?: string;
  confirmLabel?: string;
  /** Setup only: carry on without a weather location. */
  onSkip?: () => void;
  /** Start with the by-hand form open. */
  manualOpen?: boolean;
}

/**
 * Choose where the weather is for: a town, a postcode or the first half of one. One picker for the first-run
 * setup and for Settings → Household. Searches only when asked, sends only the words typed (never a street),
 * shows what was found for the person to confirm, and offers latitude and longitude by hand if searching cannot help.
 */
export function LocationPicker({ savedPostcode, initialQuery = '', onConfirm, activeName = '', confirmLabel, onSkip, manualOpen = false }: Props) {
  const [state, dispatch] = useReducer(pickerReducer, initialQuery, initialPicker);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [updatePostcode, setUpdatePostcode] = useState(false);
  const [manual, setManual] = useState(manualOpen);
  const latest = useRef(0);
  const inputId = useId();

  const text = state.text.trim();
  const offer = state.chosen ? postcodeOffer(state.searchedFor ?? state.chosenText, savedPostcode) : null;

  async function search() {
    if (!canSearch(text) || state.searching) return;
    const id = nextSearchId(state);
    latest.current = id;
    setSaveError(null);
    dispatch({ type: 'start', text });
    let outcome: GeocodeOutcome;
    try {
      outcome = await api.get<GeocodeOutcome>(`/api/geocode/lookup${qs({ q: text })}`);
    } catch (err) {
      outcome = outcomeFromError(err);
    }
    // The reducer ignores this if a newer search, or an edit, has happened since.
    dispatch({ type: 'reply', id, outcome });
  }

  async function confirm(place: GeocodeResult) {
    setSaving(true);
    setSaveError(null);
    try {
      await onConfirm({ locationName: place.name, latitude: place.latitude, longitude: place.longitude, ...(offer && updatePostcode ? { postcode: offer } : {}) });
      dispatch({ type: 'reset' });
      setUpdatePostcode(false);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setSaving(false);
    }
  }

  const outcome = state.outcome;
  const problem = outcome && outcome.status !== 'ok' ? explain(outcome.status, outcome.message) : null;
  const results = outcome?.status === 'ok' && !state.chosen ? outcome.results.slice(0, 6) : [];
  const byPostcode = outcome?.kind === 'postcode';

  return (
    <div className="wl">
      <div className="wl__search">
        <Field label="Town or postcode" hint="Just the town or postcode, like SW1A 1AA or SW1A. No street or house number is needed, and nothing is sent until you press Search.">
          <span className="wl__row">
            <TextInput
              id={inputId}
              type="search"
              value={state.text}
              onChange={(e) => {
                setSaveError(null);
                dispatch({ type: 'type', text: e.target.value });
              }}
              placeholder={PLACEHOLDERS.townOrPostcode}
              autoComplete="off"
              autoCapitalize="characters"
              enterKeyHint="search"
              onKeyDown={(e) => {
                // This sits inside other forms (setup, Settings): Enter searches, and does not submit them.
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void search();
                }
              }}
              maxLength={100}
            />
            <Button icon={<Search size={16} aria-hidden />} loading={state.searching} disabled={!canSearch(text)} onClick={() => void search()}>
              Search
            </Button>
          </span>
        </Field>
      </div>

      {problem && (
        <div className="wl__note" role="status">
          <CircleAlert size={18} aria-hidden />
          <div>
            <p>{problem.title}</p>
            {(problem.retry || problem.manual) && (
              <p className="wl__actions">
                {problem.retry && (
                  <button type="button" className="wl__link" onClick={() => void search()}>
                    Try again
                  </button>
                )}
                {problem.manual && !manual && (
                  <button type="button" className="wl__link" onClick={() => setManual(true)}>
                    Enter the position by hand
                  </button>
                )}
              </p>
            )}
          </div>
        </div>
      )}

      {results.length > 0 && (
        <ul className="wl__results" aria-label="Places found">
          {results.map((r) => (
            <li key={`${r.latitude},${r.longitude},${r.name}`}>
              <button type="button" onClick={() => dispatch({ type: 'choose', place: r })}>
                <MapPin size={16} aria-hidden />
                <span>{r.name}</span>
                {r.simulated && <SimulatedTag title="A made-up place for the demo." />}
              </button>
            </li>
          ))}
        </ul>
      )}

      {state.chosen && (
        <div className="wl__confirm" role="group" aria-label="Confirm the weather location">
          <div className="wl__confirm-place">
            <MapPin size={20} aria-hidden />
            <div>
              <strong>{state.chosen.name}</strong>
              <span className="muted">The weather will be for this {byPostcode ? 'postcode' : 'area'}. Is that right?</span>
            </div>
          </div>
          {offer && (
            <Checkbox checked={updatePostcode} onChange={setUpdatePostcode} label={`Also save ${offer} as our household postcode${savedPostcode ? ` (now ${savedPostcode})` : ''}`} />
          )}
          {saveError && (
            <p className="wl__error" role="alert">
              {saveError} {activeName ? `Still using ${activeName} for the weather.` : 'No weather location is set yet.'} You can try again.
            </p>
          )}
          <div className="wl__buttons">
            <Button variant="primary" loading={saving} onClick={() => void confirm(state.chosen!)}>
              {confirmLabel ?? (byPostcode ? 'Use this postcode for weather' : 'Use this area for weather')}
            </Button>
            <Button variant="ghost" disabled={saving} onClick={() => dispatch({ type: 'reset' })}>
              Search again
            </Button>
          </div>
        </div>
      )}

      {!manual ? (
        <button type="button" className="wl__link wl__toggle" onClick={() => setManual(true)}>
          Or enter latitude and longitude
        </button>
      ) : (
        <ManualPosition activeName={activeName} onConfirm={onConfirm} onClose={() => setManual(false)} />
      )}

      {onSkip && (
        <div className="wl__skip">
          <Button variant="ghost" onClick={onSkip}>
            Skip for now
          </Button>
          <span className="muted">You can set it later in Settings → Household. Until then there is no weather.</span>
        </div>
      )}
    </div>
  );
}

function ManualPosition({ activeName, onConfirm, onClose }: { activeName: string; onConfirm: Props['onConfirm']; onClose: () => void }) {
  const [label, setLabel] = useState('');
  const [latitude, setLatitude] = useState('');
  const [longitude, setLongitude] = useState('');
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [device, setDevice] = useState<{ latitude: number; longitude: number } | null>(null);
  const [deviceNote, setDeviceNote] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  const check = checkManual({ label, latitude, longitude });
  const shown = tried ? check.errors : {};

  async function save() {
    setTried(true);
    if (!check.ok || check.latitude === null || check.longitude === null) return;
    setSaving(true);
    setError(null);
    try {
      await onConfirm({ locationName: check.label, latitude: check.latitude, longitude: check.longitude });
      setLabel('');
      setLatitude('');
      setLongitude('');
      setTried(false);
      setDevice(null);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setSaving(false);
    }
  }

  /** One fix, only when this button is pressed. It is never kept, watched or sent anywhere but into these two boxes. */
  async function useDevice() {
    setLocating(true);
    setDeviceNote(null);
    try {
      const pos = await currentPosition({ enableHighAccuracy: false });
      setDevice({ latitude: roundForWeather(pos.coords.latitude), longitude: roundForWeather(pos.coords.longitude) });
    } catch (err) {
      const reason = err instanceof PositionError ? err.reason : 'unavailable';
      setDeviceNote(reason === 'denied' ? 'This device did not share its location, so nothing was used. You can type the position instead.' : reason === 'unsupported' ? 'This device cannot share its location here. You can type the position instead.' : 'Could not find this device’s location just now. You can try again, or type the position.');
    } finally {
      setLocating(false);
    }
  }

  return (
    <div className="wl__manual">
      <h4>Enter the position by hand</h4>
      <p className="muted">Weather only needs the area, so two or three decimal places is plenty. Latitude is north or south (south is negative); longitude is east or west (west is negative).</p>
      <Field label="Name to show" error={shown.label}>
        <TextInput value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Home" maxLength={160} />
      </Field>
      <div className="wl__pair">
        <Field label="Latitude" error={shown.latitude}>
          <TextInput value={latitude} onChange={(e) => setLatitude(e.target.value)} inputMode="decimal" placeholder="51.50" autoComplete="off" />
        </Field>
        <Field label="Longitude" error={shown.longitude}>
          <TextInput value={longitude} onChange={(e) => setLongitude(e.target.value)} inputMode="decimal" placeholder="-0.12" autoComplete="off" />
        </Field>
      </div>

      {geolocationAvailable() && (
        <div className="wl__device">
          {!device ? (
            <>
              <Button icon={<LocateFixed size={16} aria-hidden />} loading={locating} onClick={() => void useDevice()}>
                Use this device’s location
              </Button>
              <span className="muted">Asks this device once, when you press the button. It is not tracked or kept.</span>
            </>
          ) : (
            <div className="wl__confirm" role="group" aria-label="Confirm this device’s location">
              <p>
                This device is near <strong className="tabular">{describePosition(device.latitude, device.longitude)}</strong>. Use it for the weather?
              </p>
              <div className="wl__buttons">
                <Button
                  variant="primary"
                  onClick={() => {
                    setLatitude(String(device.latitude));
                    setLongitude(String(device.longitude));
                    if (!label.trim()) setLabel('Near this device');
                    setDevice(null);
                  }}
                >
                  Yes, fill in the boxes
                </Button>
                <Button variant="ghost" onClick={() => setDevice(null)}>
                  No
                </Button>
              </div>
            </div>
          )}
          {deviceNote && <p className="muted" role="status">{deviceNote}</p>}
        </div>
      )}

      {error && (
        <p className="wl__error" role="alert">
          {error} {activeName ? `Still using ${activeName} for the weather.` : 'No weather location is set yet.'} You can try again.
        </p>
      )}
      <div className="wl__buttons">
        <Button variant="primary" loading={saving} onClick={() => void save()}>
          Use these numbers for weather
        </Button>
        <Button variant="ghost" disabled={saving} onClick={onClose}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
