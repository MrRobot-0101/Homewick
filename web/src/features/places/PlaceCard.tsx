import { MapPin } from 'lucide-react';
import type { EventPlace } from '@homewick/shared';
import { Button } from '../../ui';
import './places.css';

/** The chosen place in the event editor, with Change and Remove. */
export function PlaceCard({ place, onChange, onRemove }: { place: EventPlace; onChange: () => void; onRemove: () => void }) {
  return (
    <div className="place-card">
      <MapPin size={20} aria-hidden="true" />
      <div className="place-card__text">
        <strong>{place.name}</strong>
        {place.address && <span className="muted">{place.address}</span>}
        {place.source === 'pin' && <span className="muted">Pin placed on the map</span>}
      </div>
      <div className="place-card__actions">
        <Button size="sm" onClick={onChange}>
          Change
        </Button>
        <Button size="sm" variant="ghost" onClick={onRemove}>
          Remove
        </Button>
      </div>
    </div>
  );
}
