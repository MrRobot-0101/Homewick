import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import type { BackupOverview, BackupRun } from '@homewick/shared';

type Mutation = { mutationFn: (v: object) => Promise<unknown>; onError: (err: unknown) => unknown };
const seen = vi.hoisted(() => ({ mutation: null as unknown, post: vi.fn(), mutate: vi.fn(), answer: true, asked: [] as { body?: unknown }[], errors: [] as unknown[] }));
vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({}),
  useMutation: (options: unknown) => ((seen.mutation = options), { mutate: seen.mutate, isPending: false }),
}));
vi.mock('../../lib/api', async (original) => ({ ...(await original<object>()), api: { post: seen.post } }));
vi.mock('../auth/ParentPin', () => ({ withParentPin: (_options: unknown, run: (pin: string) => unknown) => run('123456'), withParentPinIfAsked: () => undefined }));
vi.mock('../../ui', async (original) => ({
  ...(await original<object>()),
  toastError: (err: unknown) => seen.errors.push(err),
  confirmDialog: async (o: { body?: unknown }) => (seen.asked.push(o), seen.answer),
}));

import { ApiRequestError } from '../../lib/api';
import { commandFor, RestoreButton } from './BackupsSection';

const backup = { name: 'homewick-backup-2026-12-07-023112', startedAt: '2026-12-07T02:31:12.000Z', protection: 'no' } as BackupRun;
const overview = { running: null, managed: null, homeRestore: { restoresPerDay: 3, restoresUsed: 0, keepDays: 7 } } as unknown as BackupOverview;

beforeEach(() => {
  seen.post.mockReset();
  seen.mutate.mockReset();
  seen.asked = [];
  seen.errors = [];
});

it('asks before restoring a backup that is no longer protected, and sends the yes', async () => {
  renderToStaticMarkup(<RestoreButton b={backup} o={overview} />);
  const restore = seen.mutation as Mutation;
  const refused = new ApiRequestError(409, 'was_protected', 'Homewick made this backup protected.');
  seen.answer = false;
  await restore.onError(refused);
  expect(seen.asked[0]!.body).toBe('Homewick made this backup protected.');
  expect(seen.mutate).not.toHaveBeenCalled();
  seen.answer = true;
  await restore.onError(refused);
  expect(seen.mutate).toHaveBeenCalledWith({ unprotected: true });
  expect(seen.errors).toEqual([]);
  await restore.mutationFn({ unprotected: true });
  expect(seen.post).toHaveBeenCalledWith('/api/admin/backups/restore', { name: backup.name, parentPin: '123456', unprotected: true });
});

it('puts only a plain folder name into the commands to copy', () => {
  const template = "node src/cli.ts restore '/data/backups'/{backup}";
  for (const name of [backup.name!, 'homewick-backup-2026-12-07-023112-2', 'hearth-backup-before_move.old']) {
    expect(commandFor(template, name)).toBe(`node src/cli.ts restore '/data/backups'/${name}`);
  }
  for (const name of ['homewick-backup-2026 copy', "homewick-backup-Sam's", 'homewick-backup-$1', 'homewick-backup-a;b', 'homewick-backup-a&b']) {
    expect(commandFor(template, name), name).toBeNull();
  }
});
