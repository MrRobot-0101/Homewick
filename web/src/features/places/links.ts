/** "Directions" links for a place. Open them with safeHref. */
export interface DirectionsLink {
  label: string;
  href: string;
}

export function directionsLinks(lat: number, lon: number): DirectionsLink[] {
  const ll = `${lat},${lon}`;
  return [
    { label: 'Google Maps', href: `https://www.google.com/maps/dir/?api=1&destination=${ll}` },
    { label: 'Apple Maps', href: `https://maps.apple.com/?daddr=${ll}` },
    { label: 'OpenStreetMap', href: `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=17/${lat}/${lon}` },
  ];
}

/** What the "Where" field says once a place is chosen: its name, or its address when it has no name. */
export function locationFor(place: { name: string; address: string }): string {
  return (place.name.trim() || place.address.split(',')[0]?.trim() || 'Pinned place').slice(0, 300);
}
