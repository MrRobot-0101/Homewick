import { expect, it, vi } from 'vitest';

/** What About says about backups. */

const seen = vi.hoisted(() => ({ enabled: true }));
vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQuery: (options: { enabled?: boolean }) => ({ data: options.enabled ? { settings: { enabled: seen.enabled } } : undefined }),
}));
vi.mock('react-router-dom', () => ({ Link: ({ children }: { children: string }) => <a>{children}</a> }));
vi.mock('../admin/UpdateCheckSettings', () => ({ UpdateCheckSettings: () => null }));
vi.mock('./ProfileSection', () => ({ ROLE_LABEL: {} }));

import { renderToStaticMarkup } from 'react-dom/server';
import { BackupsNote } from './AboutSection';

it('says nightly backups are made only when the server says so', () => {
  expect(renderToStaticMarkup(<BackupsNote isAdmin />)).toContain('Backed up every night');
  seen.enabled = false;
  expect(renderToStaticMarkup(<BackupsNote isAdmin />)).toContain('Nightly backups are switched off.');
  expect(renderToStaticMarkup(<BackupsNote isAdmin={false} />)).toBe('<p>An admin looks after backups.</p>');
});
