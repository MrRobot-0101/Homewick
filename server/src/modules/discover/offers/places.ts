/**
 * Town centres for offers that name a place but give no coordinates ("Spa day for 2 in York").
 * Reference data only (approximate town-centre coordinates), used to work out a rough distance from home;
 * a distance worked out this way is always marked approximate.
 */
export interface Place {
  name: string;
  latitude: number;
  longitude: number;
}

const PLACES: Place[] = [
  { name: 'Sheffield', latitude: 53.3811, longitude: -1.4701 },
  { name: 'Leicester', latitude: 52.6369, longitude: -1.1398 },
  { name: 'Derby', latitude: 52.9225, longitude: -1.4746 },
  { name: 'Edinburgh', latitude: 55.9533, longitude: -3.1883 },
  { name: 'Glasgow', latitude: 55.8642, longitude: -4.2518 },
  { name: 'Newcastle', latitude: 54.9783, longitude: -1.6178 },
  { name: 'Bradford', latitude: 53.796, longitude: -1.7594 },
  { name: 'Manchester', latitude: 53.4808, longitude: -2.2426 },
  { name: 'Liverpool', latitude: 53.4084, longitude: -2.9916 },
  { name: 'Chester', latitude: 53.1934, longitude: -2.8931 },
  { name: 'Lake District', latitude: 54.46, longitude: -3.09 },
  { name: 'Leeds', latitude: 53.8008, longitude: -1.5491 },
  { name: 'York', latitude: 53.959, longitude: -1.0815 },
  { name: 'Peak District', latitude: 53.3, longitude: -1.8 },
  { name: 'Milton Keynes', latitude: 52.0406, longitude: -0.7594 },
  { name: 'Birmingham', latitude: 52.4862, longitude: -1.8904 },
  { name: 'London', latitude: 51.5074, longitude: -0.1278 },
];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[ -]/g, '[ -]');
const MATCHERS = PLACES.map((p) => ({ place: p, re: new RegExp(`\\b${escape(p.name)}\\b`, 'i') }));

/** The first known place named in the text, or null. */
export function placeIn(text: string): Place | null {
  for (const { place, re } of MATCHERS) if (re.test(text)) return place;
  return null;
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
