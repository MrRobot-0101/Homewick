import { describe, expect, it } from 'vitest';
import { directionsLinks, locationFor } from './links';

describe('directionsLinks', () => {
  it('builds the three links from the coordinates', () => {
    const [google, apple, osm] = directionsLinks(51.2, -2.25);
    expect(google.href).toBe('https://www.google.com/maps/dir/?api=1&destination=51.2,-2.25');
    expect(apple.href).toBe('https://maps.apple.com/?daddr=51.2,-2.25');
    expect(osm.href).toBe('https://www.openstreetmap.org/?mlat=51.2&mlon=-2.25#map=17/51.2/-2.25');
  });
});

describe('locationFor', () => {
  it('uses the name, then the start of the address', () => {
    expect(locationFor({ name: 'Center Parcs Longleat', address: 'x' })).toBe('Center Parcs Longleat');
    expect(locationFor({ name: ' ', address: '12 High Street, Frome' })).toBe('12 High Street');
    expect(locationFor({ name: '', address: '' })).toBe('Pinned place');
  });
});
