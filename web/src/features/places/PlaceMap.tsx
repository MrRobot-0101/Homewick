import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { MapStatus } from '@homewick/shared';
import { MapCredit } from './MapCredit';
import { MapUnavailable } from './MapUnavailable';
import { TILE_URL } from './data';
import { createTileWatch } from './tileWatch';

/** While the tiles are not arriving, ask again now and then; the map recovers by itself when they do. */
const RETRY_MS = 30_000;

export interface PinPoint {
  lat: number;
  lon: number;
}

interface Props {
  pin: PinPoint | null;
  /** Interactive maps let people tap or drag the pin; the small one on an event is for looking only. */
  interactive?: boolean;
  onPin?: (p: PinPoint) => void;
  status: Pick<MapStatus, 'maxZoom' | 'attribution'>;
  className?: string;
  label: string;
  /** What still works when the map cannot be drawn, in a few calm words. */
  unavailableNote?: string;
}

const UK_CENTRE: L.LatLngTuple = [54.4, -2.6];
const pinIcon = () => L.divIcon({ className: 'place-pin', html: '<span class="place-pin__dot"></span>', iconSize: [30, 40], iconAnchor: [15, 38] });

/** The map itself. Loaded on demand (it brings Leaflet with it), so the rest of the app stays light. */
export default function PlaceMap({ pin, interactive = false, onPin, status, className, label, unavailableNote = 'The address and directions are still here.' }: Props) {
  const [unavailable, setUnavailable] = useState(false);
  const layer = useRef<L.TileLayer | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const marker = useRef<L.Marker | null>(null);
  const onPinRef = useRef(onPin);
  onPinRef.current = onPin;

  useEffect(() => {
    if (!host.current) return;
    const m = L.map(host.current, {
      attributionControl: false,
      zoomControl: interactive,
      dragging: interactive,
      scrollWheelZoom: interactive,
      doubleClickZoom: interactive,
      touchZoom: interactive,
      boxZoom: interactive,
      keyboard: interactive,
      maxZoom: status.maxZoom,
      center: pin ? [pin.lat, pin.lon] : UK_CENTRE,
      zoom: pin ? 15 : 5,
    });
    const tiles = L.tileLayer(TILE_URL, { maxZoom: status.maxZoom, tileSize: 256, crossOrigin: false }).addTo(m);
    const watch = createTileWatch({ onChange: setUnavailable });
    tiles.on('tileload', () => watch.loaded());
    tiles.on('tileerror', () => watch.failed());
    layer.current = tiles;
    const again = () => tiles.redraw();
    window.addEventListener('online', again);
    if (interactive) m.on('click', (e: L.LeafletMouseEvent) => onPinRef.current?.({ lat: e.latlng.lat, lon: e.latlng.lng }));
    map.current = m;
    // The sheet that holds the map may still be settling when it mounts.
    const t = window.setTimeout(() => m.invalidateSize(), 120);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('online', again);
      watch.stop();
      layer.current = null;
      m.remove();
      map.current = null;
      marker.current = null;
    };
    // The map is built once; the pin is kept in step below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [interactive, status.maxZoom]);

  useEffect(() => {
    if (!unavailable) return;
    const id = window.setInterval(() => layer.current?.redraw(), RETRY_MS);
    return () => window.clearInterval(id);
  }, [unavailable]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (!pin) {
      marker.current?.remove();
      marker.current = null;
      return;
    }
    const at: L.LatLngTuple = [pin.lat, pin.lon];
    if (!marker.current) {
      const mk = L.marker(at, { icon: pinIcon(), draggable: interactive, keyboard: false, title: interactive ? 'Drag to move the pin' : undefined, alt: '' }).addTo(m);
      if (interactive) mk.on('dragend', () => onPinRef.current?.({ lat: mk.getLatLng().lat, lon: mk.getLatLng().lng }));
      marker.current = mk;
      m.setView(at, Math.max(m.getZoom(), 15));
    } else {
      marker.current.setLatLng(at);
      if (!m.getBounds().pad(-0.15).contains(at)) m.panTo(at);
    }
  }, [pin?.lat, pin?.lon, interactive]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={`place-map ${className ?? ''}`}>
      <div ref={host} className="place-map__canvas" role="img" aria-label={label} />
      {unavailable ? <MapUnavailable note={unavailableNote} /> : <MapCredit credits={status.attribution} />}
    </div>
  );
}
