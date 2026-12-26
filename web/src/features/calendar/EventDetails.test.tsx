import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { asOccurrence } from './data';
import { AlbumRow, DetailsFooter, WhereRow } from './EventDetails';

const show = (albumId: string, albums: { id: string }[]) => {
  const client = new QueryClient();
  client.setQueryData(['albums', 'list'], albums);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <AlbumRow albumId={albumId} onOpen={() => undefined} />
    </QueryClientProvider>,
  );
};

describe('the photo album button on an event', () => {
  it('is there for an album this person can see', () => {
    expect(show('alb1', [{ id: 'alb1' }])).toContain('Open the photo album');
  });
  it('is not there for a private, deleted or made-up album', () => {
    expect(show('alb2', [{ id: 'alb1' }])).toBe('');
    expect(show('..%2Fattachments%2Fabc%2Ffile', [{ id: 'alb1' }])).toBe('');
  });
});

describe('where an event is', () => {
  const place = { name: 'Leisure Centre', address: '1 Sample Road', lat: 51.5, lon: -2.5, source: 'search' as const, osmRef: null };
  const where = (location: string) => renderToStaticMarkup(<WhereRow location={location} place={place} mapStatus={undefined} />);

  it('shows the spot picked on the map when the words still name it', () => {
    const html = where('Leisure Centre');
    expect(html).toContain('Directions:');
    expect(html).not.toContain('Spot saved on the map');
  });
  it('leads with words that have changed since, and says the spot is the saved one', () => {
    const html = where('Village Hall');
    expect(html.indexOf('Village Hall')).toBeGreaterThan(-1);
    expect(html.indexOf('Village Hall')).toBeLessThan(html.indexOf('Spot saved on the map: Leisure Centre'));
    expect(html).toContain('Directions to the saved spot:');
  });
});

describe('the buttons under an event', () => {
  const footer = (mayChange: boolean) =>
    renderToStaticMarkup(<DetailsFooter mayChange={mayChange} pending={false} onClose={() => undefined} onEdit={() => undefined} onDelete={() => undefined} />);

  it('offers neither Edit nor Delete to someone who may not change it', () => {
    expect(footer(false)).not.toContain('Edit');
    expect(footer(false)).not.toContain('Delete');
    expect(footer(false)).toContain('Close');
    expect(footer(true)).toContain('Edit');
    expect(footer(true)).toContain('Delete');
  });
});

describe('a repeat opened from search', () => {
  const bookClub = { id: 'e1', allDay: false, start: '2024-01-09T19:00:00.000Z', end: '2024-01-09T20:00:00.000Z', rrule: 'FREQ=MONTHLY' } as Parameters<typeof asOccurrence>[0];

  it('shows the date the server says is next, unless a date was asked for', () => {
    const next = { ...bookClub, nextStart: '2026-05-09T18:00:00.000Z' };
    expect(asOccurrence(next, null)).toMatchObject({ occurrenceStart: '2026-05-09T18:00:00.000Z', occurrenceEnd: '2026-05-09T19:00:00.000Z' });
    expect(asOccurrence(next, '2026-06-09T18:00:00.000Z').occurrenceStart).toBe('2026-06-09T18:00:00.000Z');
    expect(asOccurrence(bookClub, null).occurrenceStart).toBe('2024-01-09T19:00:00.000Z');
  });
});
