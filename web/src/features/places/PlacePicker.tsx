import { useId, useRef, useState, type FormEvent } from 'react';
import { MapPin, Search } from 'lucide-react';
import type { EventPlace, PlaceSearchResult } from '@homewick/shared';
import { ApiRequestError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Button, Checkbox, Field, LoadingBlock, Modal, TextInput } from '../../ui';
import { LazyPlaceMap } from './LazyPlaceMap';
import { MapCredit } from './MapCredit';
import { reversePlace, searchPlaces, useMapStatus } from './data';
import './places.css';

interface Picked {
  name: string;
  address: string;
  lat: number;
  lon: number;
  source: 'search' | 'pin';
  osmRef: string | null;
}

const PINNED = 'Pinned place';
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * Find a place for an event. Search runs only when asked (the Search button or Enter) because the free OpenStreetMap
 * search forbids search-as-you-type. A chosen result shows on a map with a pin that can be moved.
 */
export function PlacePicker({ initial, onClose, onPick }: { initial: EventPlace | null; onClose: () => void; onPick: (place: EventPlace) => void }) {
  const status = useMapStatus();
  const { isAdmin } = useAuth();
  const [text, setText] = useState('');
  const [anywhere, setAnywhere] = useState(false);
  const [results, setResults] = useState<PlaceSearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [problem, setProblem] = useState<'off' | string | null>(null);
  const [picked, setPicked] = useState<Picked | null>(initial ? { ...initial } : null);
  const [dropping, setDropping] = useState(false);
  const [looking, setLooking] = useState(false);
  /** A name that a lookup filled in (or has yet to) is replaced by the next one; a typed or searched name stays. */
  const nameFromLookup = useRef(!initial);
  const lookup = useRef(0);
  const nameId = useId();
  const mapRef = useRef<HTMLDivElement>(null);
  // After picking a result, bring the map into view: on a phone the list can fill the screen.
  const reveal = () => window.setTimeout(() => mapRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 80);

  const tiles = status?.tiles === true;
  const searchOff = status?.search === false || problem === 'off';

  async function runSearch(e?: FormEvent) {
    e?.preventDefault();
    if (!text.trim() || searching || searchOff) return;
    setSearching(true);
    setProblem(null);
    try {
      setResults(await searchPlaces(text, anywhere));
    } catch (err) {
      setResults(null);
      setProblem(err instanceof ApiRequestError && err.code === 'provider-off' ? 'off' : err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setSearching(false);
    }
  }

  const choose = (r: PlaceSearchResult) => {
    nameFromLookup.current = false;
    // A lookup still on its way is for a spot that has been left.
    lookup.current++;
    setLooking(false);
    setDropping(false);
    setPicked({ name: r.name, address: r.address, lat: r.lat, lon: r.lon, source: 'search', osmRef: r.osmRef });
    reveal();
  };

  /** A pin was dropped or moved: keep the spot, then fill in the nearest address. */
  async function movePin(p: { lat: number; lon: number }) {
    const lat = round6(p.lat);
    const lon = round6(p.lon);
    const mine = ++lookup.current;
    setPicked((cur) => ({ name: cur?.name ?? PINNED, address: cur?.address ?? '', lat, lon, source: 'pin', osmRef: null }));
    setLooking(true);
    const found = (r: { name?: string; address?: string } | null) =>
      setPicked((cur) => (cur ? { ...cur, address: r?.address ?? '', name: nameFromLookup.current || cur.name === PINNED ? r?.name || PINNED : cur.name } : cur));
    try {
      const r = searchOff ? null : await reversePlace(lat, lon);
      if (mine === lookup.current) found(r);
    } catch {
      // The pin still counts without an address, but not with the last spot's.
      if (mine === lookup.current) found(null);
    } finally {
      if (mine === lookup.current) setLooking(false);
    }
  }

  const use = () => {
    if (!picked) return;
    onPick({ name: picked.name.trim() || PINNED, address: picked.address, lat: picked.lat, lon: picked.lon, source: picked.source, osmRef: picked.source === 'pin' ? null : picked.osmRef });
  };

  const showMap = tiles && status && (picked || dropping);

  return (
    <Modal
      open
      onClose={onClose}
      title="Find on map"
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={use} disabled={!picked}>
            Use this place
          </Button>
        </>
      }
    >
      <div className="place-picker">
        {!status ? (
          <LoadingBlock />
        ) : (
          <>
            {searchOff ? (
              <p className="place-note" role="status">
                Place search is switched off, so there is nothing to look up here. You can still type the place in the Where box.
              </p>
            ) : (
              <form className="place-search" onSubmit={runSearch} role="search">
                <div className="place-search__row">
                  <Field label="Place or address">
                    <TextInput value={text} onChange={(e) => setText(e.target.value)} placeholder="Center Parcs Longleat" autoComplete="off" enterKeyHint="search" maxLength={200} autoFocus />
                  </Field>
                  <Button type="submit" variant="primary" icon={<Search size={18} />} loading={searching} disabled={!text.trim()}>
                    Search
                  </Button>
                </div>
                <Checkbox checked={anywhere} onChange={setAnywhere} label="Search outside the UK" />
              </form>
            )}

            {problem && problem !== 'off' && (
              <p className="place-note place-note--warn" role="alert">
                {problem}
              </p>
            )}

            {results && (
              <div className="place-results" aria-live="polite">
                {results.length === 0 ? (
                  <p className="place-note">Nothing found. Try fewer words, a town name, or tick “Search outside the UK”.</p>
                ) : (
                  <ul>
                    {results.map((r) => {
                      const on = picked?.source === 'search' && picked.lat === r.lat && picked.lon === r.lon;
                      return (
                        <li key={`${r.osmRef ?? ''}${r.lat},${r.lon}`}>
                          <button type="button" className={on ? 'place-result is-on' : 'place-result'} aria-pressed={on} onClick={() => choose(r)}>
                            <MapPin size={18} aria-hidden="true" />
                            <span className="place-result__text">
                              <strong>{r.name || r.address.split(',')[0]}</strong>
                              {r.kind && <span className="place-result__kind">{r.kind}</span>}
                              <span className="place-result__addr">{r.address}</span>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
                <MapCredit credits={status.attribution} floating={false} />
              </div>
            )}

            {picked && (
              <div className="place-chosen">
                <Field label="Name" hint={picked.address || (picked.source === 'pin' ? (looking ? 'Looking for the nearest address…' : 'No address found for this spot.') : undefined)}>
                  <TextInput
                    id={nameId}
                    value={picked.name}
                    onChange={(e) => {
                      nameFromLookup.current = false;
                      setPicked({ ...picked, name: e.target.value });
                    }}
                    maxLength={120}
                    autoComplete="off"
                  />
                </Field>
                {picked.address && picked.source === 'pin' && looking && <p className="place-note muted">Updating the address…</p>}
              </div>
            )}

            {showMap && (
              <div className="place-mapwrap" ref={mapRef}>
                <LazyPlaceMap pin={picked ? { lat: picked.lat, lon: picked.lon } : null} interactive onPin={movePin} status={status} className="place-map--picker" label="Map. Tap to place the pin, or drag it to move it." unavailableNote="You can still search for a place above, or type it in the Where box." />
                <p className="place-note muted">{picked ? 'Drag the pin, or tap the map, to be exact.' : 'Tap the map to drop a pin.'}</p>
              </div>
            )}
            {tiles && !picked && !dropping && (
              <Button variant="ghost" icon={<MapPin size={18} />} onClick={() => (setDropping(true), reveal())}>
                Or drop a pin on the map
              </Button>
            )}

            {!tiles && isAdmin && (
              <p className="place-note place-note--admin">The map is switched off: turn on “OpenStreetMap map tiles” in Settings → Integrations</p>
            )}

            {!results && <MapCredit credits={status.attribution} floating={false} />}
          </>
        )}
      </div>
    </Modal>
  );
}
