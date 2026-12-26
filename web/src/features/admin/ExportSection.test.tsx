import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

type Mutation = { mutationFn: () => Promise<unknown>; onError: (err: unknown) => unknown };
const seen = vi.hoisted(() => ({ mutation: null as unknown, errors: [] as unknown[] }));
vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQuery: () => ({ isLoading: false, isError: false, data: { tables: [], photos: { count: 0, bytes: 0 }, documents: { count: 0, bytes: 0 } } }),
  useMutation: (options: unknown) => ((seen.mutation = options), { mutate: () => undefined, isPending: false }),
}));
vi.mock('../auth/ParentPin', () => ({ withParentPin: () => Promise.reject(new Error('Homewick couldn’t be reached')) }));
vi.mock('../../ui', async (original) => ({ ...(await original<object>()), toastError: (err: unknown) => seen.errors.push(err) }));

import { ExportSection } from './ExportSection';

it('says so when the download can’t be started', async () => {
  renderToStaticMarkup(<ExportSection />);
  const download = seen.mutation as Mutation;
  const failed = await download.mutationFn().then(
    () => null,
    (err: unknown) => err,
  );
  expect(failed).toBeInstanceOf(Error);
  download.onError(failed);
  expect(seen.errors).toEqual([failed]);
});
