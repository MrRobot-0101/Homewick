import type { MapStatus } from '@homewick/shared';
import { safeHref } from '../../lib/safeLink';

/** The map's credit (OpenStreetMap), from the server's map status. Shown under results and on the map. */
export function MapCredit({ credits, floating = true }: { credits: MapStatus['attribution']; floating?: boolean }) {
  if (!credits.length) return null;
  return (
    <p className={floating ? 'place-credit place-credit--on-map' : 'place-credit'}>
      {credits.map((c, i) => (
        <span key={c.url + c.text}>
          {i > 0 && ' · '}
          <a href={safeHref(c.url)} target="_blank" rel="noopener noreferrer">
            {c.text}
          </a>
        </span>
      ))}
    </p>
  );
}
