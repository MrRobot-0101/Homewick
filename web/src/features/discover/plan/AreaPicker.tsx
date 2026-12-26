import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { PlanOrigin, TripSummary } from '@homewick/shared';
import { api } from '../../../lib/api';
import { Button, Select, TextInput, toastError } from '../../../ui';

interface Area { label: string; latitude: number; longitude: number }

/** Pick an approximate area by name (town or postcode district). Never uses live location. */
export function AreaPicker({ label, value, onChange, allowTrips }: { label: string; value: PlanOrigin | null | undefined; onChange: (o: PlanOrigin | null) => void; allowTrips?: boolean }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Area[] | null>(null);
  const trips = useQuery({ queryKey: ['trips', 'summaries-for-planner'], queryFn: () => api.get<TripSummary[]>('/api/trips'), enabled: !!allowTrips, staleTime: 300_000 });
  const find = (text: string) => api.get<Area[]>(`/api/discover/planner/areas?q=${encodeURIComponent(text)}`);
  // A search that fails says why; "No match" is only for one that found nothing.
  const search = async () => {
    try {
      setResults(q.trim().length >= 2 ? await find(q.trim()) : []);
    } catch (err) {
      setResults(null);
      toastError(err);
    }
  };
  const upcoming = (trips.data ?? []).filter((t) => t.phase !== 'past' && t.destination);
  return (
    <div className="pln-area">
      <span className="pln-assumption__label">{label}</span>
      {value ? (
        <p>
          Around {value.label}{value.kind === 'trip' ? ' (trip)' : ''}{' '}
          <button type="button" className="dsc-textlink" onClick={() => onChange(null)}>Change</button>
        </p>
      ) : (
        <>
          <span className="pln-pair">
            <TextInput aria-label={`${label}: town or area`} placeholder="Town or area" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void search(); } }} />
            <Button size="sm" onClick={() => void search()}>Find</Button>
          </span>
          {results && (results.length ? (
            <ul className="pln-list">
              {results.map((r) => (
                <li key={`${r.label}${r.latitude}`}>
                  <button type="button" className="pln-alt" onClick={() => onChange({ kind: 'area', label: r.label, latitude: r.latitude, longitude: r.longitude, tripId: null })}>{r.label}</button>
                </li>
              ))}
            </ul>
          ) : <p className="pln-small">No match. Try a nearby town.</p>)}
          {allowTrips && upcoming.length > 0 && (
            <Select
              aria-label="Or plan around a trip"
              value=""
              onChange={async (e) => {
                const t = upcoming.find((x) => x.id === e.target.value);
                if (!t) return;
                try {
                  const [found] = await find(t.destination);
                  if (found) onChange({ kind: 'trip', label: found.label, latitude: found.latitude, longitude: found.longitude, tripId: t.id });
                  else setResults([]);
                } catch (err) {
                  toastError(err);
                }
              }}
            >
              <option value="">Or plan around a trip…</option>
              {upcoming.map((t) => <option key={t.id} value={t.id}>{t.destination}</option>)}
            </Select>
          )}
        </>
      )}
    </div>
  );
}
