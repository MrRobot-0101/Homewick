import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AlbumRow } from './EventDetails';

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
