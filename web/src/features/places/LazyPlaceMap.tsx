import { lazy, Suspense, type ComponentProps } from 'react';
import { Spinner } from '../../ui';

// Leaflet and its stylesheet load only when a map is actually shown.
const PlaceMap = lazy(() => import('./PlaceMap'));

export type { PinPoint } from './PlaceMap';

export function LazyPlaceMap(props: ComponentProps<typeof PlaceMap>) {
  return (
    <Suspense
      fallback={
        <div className={`place-map place-map--loading ${props.className ?? ''}`}>
          <Spinner />
        </div>
      }
    >
      <PlaceMap {...props} />
    </Suspense>
  );
}
