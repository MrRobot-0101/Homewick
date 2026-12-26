import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, LoadingBlock } from '../../../ui';
import { QueryError } from '../states';
import { useHiddenPlaces, useMarkPlace } from './data';
import { PlaceCredit } from './PlaceCredit';
import './places.css';

/** Discover → Places near you → Places you have hidden: the viewer's own "Not for us", each with a way back. */
export function HiddenPlacesPage() {
  const q = useHiddenPlaces();
  const { mutateAsync } = useMarkPlace();
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  const [failed, setFailed] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const places = q.data ?? [];
  // One credit line for each source among those listed.
  const sources = [...new Map(places.map((p) => [`${p.provider}|${p.source}|${p.credits.map((c) => c.text).join('|')}`, p])).values()];
  const show = async (id: string, name: string) => {
    setBusy(id);
    setFailed(false);
    setSaid('');
    try {
      await mutateAsync({ placeId: id, mark: null });
      setSaid(`${name} will be shown again.`);
      // Its row has gone.
      headingRef.current?.focus();
    } catch {
      setFailed(true);
    }
    setBusy(null);
  };
  return (
    <div className="dsc-tab places-hidden">
      <h2 className="places-heading" ref={headingRef} tabIndex={-1}>
        Places you have hidden
      </h2>
      <p className="muted" role="status">
        {said}
      </p>
      {failed && (
        <p className="muted" role="alert">
          Couldn't save that. Try again.
        </p>
      )}
      {!q.data ? (
        q.isError ? (
          <QueryError title="Couldn't load your hidden places" error={q.error} onRetry={() => q.refetch()} retrying={q.isFetching} />
        ) : (
          <LoadingBlock label="Loading…" />
        )
      ) : !places.length ? (
        <p>You haven’t hidden any places near you.</p>
      ) : (
        <>
          <p className="muted">Only you don’t see these.</p>
          <ul>
            {places.map((p) => (
              <li key={p.id}>
                <span className="places-hidden__name">
                  <strong>{p.name}</strong>
                  <span className="muted">{[p.kind, p.town].filter(Boolean).join(' · ')}</span>
                </span>
                <Button variant="secondary" loading={busy === p.id} disabled={busy !== null} aria-label={`Show again: ${p.name}`} onClick={() => void show(p.id, p.name)}>
                  Show again
                </Button>
              </li>
            ))}
          </ul>
          {sources.map((p) => (
            <p key={p.id} className="lev-source muted">
              <PlaceCredit place={p} />
            </p>
          ))}
        </>
      )}
      <p>
        <Link className="dsc-textlink" to="/discover/places">
          Back to Places near you
        </Link>
      </p>
    </div>
  );
}
