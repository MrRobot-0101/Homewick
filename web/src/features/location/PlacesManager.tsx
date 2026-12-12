import { useCallback, useState } from 'react';
import { LocateFixed, MapPin, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import type { GeocodeResult, Place, PlaceInput, PlaceKind } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { Button, EmojiPicker, EmptyState, Field, IconButton, LoadingBlock, Modal, Select, Spinner, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { DEFAULT_RADIUS_M, PLACE_ICONS, PLACE_KINDS, searchAddress, useDeletePlace, usePlaces, useSavePlace } from './data';
import { PositionError, currentPosition } from './device';
import { LoadProblem, LocNote } from './parts';

const kindInfo = (kind: PlaceKind) => PLACE_KINDS.find((k) => k.value === kind) ?? PLACE_KINDS[PLACE_KINDS.length - 1];

/** What a geofence of this radius roughly covers, to make the slider meaningful. */
function radiusHint(radiusM: number): string {
  if (radiusM <= 100) return 'About a house and its garden';
  if (radiusM <= 200) return 'About a school or a supermarket and its car park';
  if (radiusM <= 400) return 'A few streets around it';
  return 'A whole neighbourhood';
}

/** The family's saved places: everyone can see them, grown-ups can add, edit and delete. */
export function PlacesManager() {
  const { isAdult } = useAuth();
  const places = usePlaces();
  const remove = useDeletePlace();
  const [editing, setEditing] = useState<Place | 'new' | null>(null);
  // Stable identity: the modal re-focuses itself whenever its onClose changes.
  const closeEditor = useCallback(() => setEditing(null), []);

  const onDelete = async (place: Place) => {
    const ok = await confirmDialog({
      title: `Delete ${place.name}?`,
      body: 'Any reminders tied to this place will be deleted too.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    remove.mutate(place.id, { onSuccess: () => toast(`${place.name} deleted`, 'success'), onError: toastError });
  };

  return (
    <section className="loc-block" aria-label="Saved places">
      <header className="loc-block__head">
        <div className="loc-block__titles">
          <h2>Saved places</h2>
        </div>
        {isAdult && (
          <Button size="sm" icon={<Plus size={16} />} onClick={() => setEditing('new')}>
            Add place
          </Button>
        )}
      </header>

      {places.isPending ? (
        <LoadingBlock label="Loading places…" />
      ) : places.isError && !places.data ? (
        <LoadProblem what="the saved places" onRetry={() => places.refetch()} />
      ) : !places.data?.length ? (
        <EmptyState
          icon={<MapPin size={28} />}
          title="No places yet"
          body={isAdult ? 'Add home, school, work or the shops to get started.' : 'Ask a grown-up to add home, school or the shops.'}
          action={
            isAdult ? (
              <Button variant="primary" icon={<Plus size={16} />} onClick={() => setEditing('new')}>
                Add a place
              </Button>
            ) : undefined
          }
        />
      ) : (
        <ul className="loc-list">
          {places.data.map((place) => (
            <li key={place.id} className="loc-row">
              <span className="loc-row__icon" aria-hidden>
                {place.icon}
              </span>
              <div className="loc-row__text">
                <span className="loc-row__title">{place.name}</span>
                <span className="loc-row__sub">
                  {place.address || kindInfo(place.kind).label} · within {place.radiusM} m
                </span>
              </div>
              {isAdult && (
                <div className="loc-row__actions">
                  <IconButton label={`Edit ${place.name}`} onClick={() => setEditing(place)}>
                    <Pencil size={18} />
                  </IconButton>
                  <IconButton label={`Delete ${place.name}`} onClick={() => onDelete(place)}>
                    <Trash2 size={18} />
                  </IconButton>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {!isAdult && Boolean(places.data?.length) && <p className="loc-hint">Only grown-ups can add or change places.</p>}

      {editing && <PlaceEditor key={editing === 'new' ? 'new' : editing.id} place={editing === 'new' ? null : editing} onClose={closeEditor} />}
    </section>
  );
}

interface Draft {
  name: string;
  kind: PlaceKind;
  icon: string;
  address: string;
  latitude: number | null;
  longitude: number | null;
  radiusM: number;
}

/** Roughly how far apart two points are, in metres (fine for "is this the same spot?"). */
function metresApart(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }): number {
  const k = Math.PI / 180;
  const x = (b.longitude - a.longitude) * k * Math.cos(((a.latitude + b.latitude) / 2) * k);
  const y = (b.latitude - a.latitude) * k;
  return Math.sqrt(x * x + y * y) * 6_371_000;
}

function PlaceEditor({ place, onClose }: { place: Place | null; onClose: () => void }) {
  const save = useSavePlace();
  const others = (usePlaces().data ?? []).filter((p) => p.id !== place?.id);
  const [draft, setDraft] = useState<Draft>(() =>
    place
      ? { name: place.name, kind: place.kind, icon: place.icon, address: place.address, latitude: place.latitude, longitude: place.longitude, radiusM: place.radiusM }
      : { name: '', kind: 'other', icon: kindInfo('other').icon, address: '', latitude: null, longitude: null, radiusM: DEFAULT_RADIUS_M },
  );
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<GeocodeResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [locating, setLocating] = useState(false);
  const [findProblem, setFindProblem] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);

  const patch = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }));
  const pinned = draft.latitude !== null && draft.longitude !== null;
  const nameMissing = !draft.name.trim();

  const changeKind = (kind: PlaceKind) => {
    setDraft((d) => {
      const before = kindInfo(d.kind);
      const after = kindInfo(kind);
      const nameIsDefault = !d.name.trim() || d.name.trim() === before.label;
      return {
        ...d,
        kind,
        // Follow the kind unless they have already chosen their own name or icon.
        icon: d.icon === before.icon ? after.icon : d.icon,
        name: nameIsDefault && !place ? (kind === 'other' ? '' : after.label) : d.name,
      };
    });
  };

  const runSearch = async () => {
    const q = query.trim();
    if (q.length < 2) return;
    setSearching(true);
    setFindProblem(null);
    try {
      const found = await searchAddress(q);
      setResults(found);
    } catch (err) {
      setResults(null);
      setFindProblem(err instanceof Error ? err.message : "The search didn't work — try again");
    } finally {
      setSearching(false);
    }
  };

  const choose = (r: GeocodeResult) => {
    patch({ latitude: r.latitude, longitude: r.longitude, address: r.name });
    setResults(null);
    setQuery('');
  };

  const useHere = async () => {
    setLocating(true);
    setFindProblem(null);
    try {
      const pos = await currentPosition();
      patch({ latitude: pos.coords.latitude, longitude: pos.coords.longitude });
      setResults(null);
    } catch (err) {
      const reason = err instanceof PositionError ? err.reason : 'unavailable';
      setFindProblem(
        reason === 'denied'
          ? 'Location is blocked for Homewick on this device. Allow it in your browser or phone settings, or search for the address instead.'
          : reason === 'unsupported'
            ? "This device can't share its location here (it needs an https connection). Search for the address instead."
            : "Couldn't find where you are just now. Try again, or search for the address instead.",
      );
    } finally {
      setLocating(false);
    }
  };

  const submit = async () => {
    if (nameMissing || !pinned) {
      setShowErrors(true);
      return;
    }
    // A second "Home", or a new place on top of one already saved, is usually a mistake: ask first.
    const name = draft.name.trim().toLowerCase();
    const twin = others.find(
      (p) => p.name.trim().toLowerCase() === name || metresApart(p, { latitude: draft.latitude as number, longitude: draft.longitude as number }) < Math.max(50, Math.min(p.radiusM, draft.radiusM)),
    );
    if (
      twin &&
      !(await confirmDialog({
        title: twin.name.trim().toLowerCase() === name ? `There is already a place called ${twin.name}` : `This is where ${twin.name} is`,
        body: 'Saving another one gives two reminders for the same place. Save it anyway?',
        confirmLabel: 'Save anyway',
      }))
    )
      return;
    const input: PlaceInput = {
      name: draft.name.trim(),
      kind: draft.kind,
      icon: draft.icon,
      address: draft.address.trim(),
      latitude: draft.latitude as number,
      longitude: draft.longitude as number,
      radiusM: draft.radiusM,
    };
    save.mutate(
      { id: place?.id ?? null, input },
      {
        onSuccess: () => {
          toast(place ? 'Place updated' : `${input.name} added`, 'success');
          onClose();
        },
        onError: toastError,
      },
    );
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={place ? `Edit ${place.name}` : 'Add a place'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void submit()} loading={save.isPending}>
            {place ? 'Save' : 'Add place'}
          </Button>
        </>
      }
    >
      <div className="loc-form">
        <div className="loc-form__pair">
          <Field label="Kind">
            <Select value={draft.kind} onChange={(e) => changeKind(e.target.value as PlaceKind)}>
              {PLACE_KINDS.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Name" error={showErrors && nameMissing ? 'Give the place a name' : undefined}>
            <TextInput value={draft.name} maxLength={60} placeholder="Grandma's, Football club…" onChange={(e) => patch({ name: e.target.value })} />
          </Field>
        </div>

        <div className="loc-field">
          <span className="loc-field__label">Icon</span>
          <EmojiPicker value={draft.icon} onChange={(icon) => patch({ icon })} options={PLACE_ICONS.includes(draft.icon) ? PLACE_ICONS : [draft.icon, ...PLACE_ICONS]} />
        </div>

        <div className="loc-field">
          <span className="loc-field__label">Where is it?</span>
          <div className="loc-search">
            <TextInput
              type="search"
              value={query}
              placeholder="Town or postcode"
              aria-label="Search for an address"
              enterKeyHint="search"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  runSearch();
                }
              }}
            />
            <Button onClick={runSearch} loading={searching} disabled={query.trim().length < 2} icon={<Search size={16} />}>
              Search
            </Button>
          </div>
          <Button variant="ghost" size="sm" className="loc-here" onClick={useHere} loading={locating} icon={<LocateFixed size={16} />}>
            Use where I am now
          </Button>

          {searching && (
            <p className="loc-hint">
              <Spinner size={16} /> Searching…
            </p>
          )}
          {results && !searching && results.length === 0 && <p className="loc-hint">Nothing found for that. Try the town or the postcode on its own.</p>}
          {results && results.length > 0 && (
            <ul className="loc-results" aria-label="Search results">
              {results.slice(0, 6).map((r, i) => (
                <li key={`${r.latitude},${r.longitude},${i}`}>
                  <button type="button" className="loc-result" onClick={() => choose(r)}>
                    <MapPin size={16} aria-hidden />
                    <span>{r.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {findProblem && <LocNote tone="warning">{findProblem}</LocNote>}

          {pinned ? (
            <p className="loc-pinned">
              <MapPin size={16} aria-hidden />
              <span>
                Pinned{draft.address ? ` at ${draft.address}` : ''}{' '}
                <span className="muted tabular">
                  ({(draft.latitude as number).toFixed(4)}, {(draft.longitude as number).toFixed(4)})
                </span>
              </span>
            </p>
          ) : (
            <span className={showErrors ? 'loc-field__error' : 'loc-field__hint'}>{showErrors ? 'Search for the address or use where you are now' : 'Search for it, or stand there and use where you are now.'}</span>
          )}
        </div>

        {pinned && (
          <Field label="Address or note (optional)">
            <TextInput value={draft.address} maxLength={200} placeholder="12 Acacia Avenue" onChange={(e) => patch({ address: e.target.value })} />
          </Field>
        )}

        <div className="loc-field">
          <label className="loc-field__label" htmlFor="loc-radius">
            Counts as “there” within <strong className="tabular">{draft.radiusM} m</strong>
          </label>
          <input
            id="loc-radius"
            className="loc-range"
            type="range"
            min={50}
            max={1000}
            step={25}
            value={Math.min(1000, draft.radiusM)}
            onChange={(e) => patch({ radiusM: Number(e.target.value) })}
          />
          <span className="loc-field__hint">{radiusHint(draft.radiusM)}.</span>
        </div>
      </div>
    </Modal>
  );
}
