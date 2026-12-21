import { MapPinOff } from 'lucide-react';

/** Shown over the map when its tiles cannot be loaded. The place, its address and directions are unaffected. */
export function MapUnavailable({ note }: { note: string }) {
  return (
    <div className="place-map__unavailable" role="status">
      <MapPinOff size={22} aria-hidden="true" />
      <p className="place-map__unavailable-title">Map unavailable</p>
      <p className="place-map__unavailable-note">{note}</p>
    </div>
  );
}
