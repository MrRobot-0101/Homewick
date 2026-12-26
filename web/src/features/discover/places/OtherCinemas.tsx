import { ExternalLink } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useSettings } from '../../../lib/hooks';
import { formatDistance } from '../format';
import { useOtherCinemas } from './data';
import { cinemaLink } from './format';
import { PlaceCredit } from './PlaceCredit';
import './places.css';

/**
 * Under What's On's films: cinemas the server knows of that have no film listed, so a family can look for themselves.
 * Says nothing when there are none, or when they cannot be had.
 */
export function OtherCinemas({ maxDistanceKm, enabled }: { maxDistanceKm: number | undefined; enabled: boolean }) {
  const units = useSettings()?.units ?? 'metric';
  const q = useOtherCinemas(maxDistanceKm, enabled);
  const places = enabled ? (q.data?.places ?? []) : [];
  if (!places.length) return null;
  // One credit line for each source among those shown.
  const sources = [...new Map(places.map((p) => [`${p.provider}|${p.source}|${p.credits.map((c) => c.text).join('|')}`, p])).values()];
  return (
    <section className="places-cinemas" aria-labelledby="places-cinemas-title">
      <h3 id="places-cinemas-title" className="lev-group__title">
        Other cinemas near you
      </h3>
      <p className="muted">We don't have film times for these.</p>
      <ul>
        {places.map((p) => {
          const link = cinemaLink(p);
          return (
            <li key={p.id}>
              <span className="places-cinemas__name">
                <strong>{p.name}</strong>
                <span className="muted">{[p.town, formatDistance(p.distanceKm, units)].filter(Boolean).join(' · ')}</span>
              </span>
              <a className="dsc-textlink" href={link.href} target="_blank" rel="noopener noreferrer" aria-label={`${link.text}: ${p.name}`}>
                {link.text}
                <ExternalLink size={14} aria-hidden="true" />
              </a>
            </li>
          );
        })}
      </ul>
      {(q.data?.total ?? 0) > places.length && (
        <p>
          <Link className="dsc-textlink" to="/discover/places?group=cinema-theatre">
            See all cinemas and theatres in Places near you
          </Link>
        </p>
      )}
      {sources.map((p) => (
        <p key={p.id} className="lev-source muted">
          <PlaceCredit place={p} />
        </p>
      ))}
    </section>
  );
}
