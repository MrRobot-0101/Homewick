import { Fragment } from 'react';
import type { NearbyPlace } from '@homewick/shared';
import { safeHref } from '../../../lib/safeLink';
import { PROVIDER_CREDITS } from '../ProviderCredits';

/** Where a place comes from, with the credit its provider asks for. */
export function PlaceCredit({ place: p }: { place: Pick<NearbyPlace, 'provider' | 'source' | 'attribution' | 'credits'> }) {
  const Credit = PROVIDER_CREDITS[p.provider];
  return (
    <>
      From {p.source}
      {p.credits.map((c) => (
        <Fragment key={c.text}>
          {' · '}
          {c.url ? (
            <a href={safeHref(c.url)} target="_blank" rel="noopener noreferrer">
              {c.text}
            </a>
          ) : (
            c.text
          )}
        </Fragment>
      ))}
      {Credit && (
        <>
          {' · '}
          <Credit />
        </>
      )}
    </>
  );
}
