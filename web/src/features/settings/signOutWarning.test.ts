import { expect, it, vi } from 'vitest';

const counts = vi.hoisted(() => ({ waiting: 0, files: 0, photos: 0 }));
vi.mock('../../lib/outbox', () => ({ useOutbox: () => ({ waiting: counts.waiting }), waitingText: (n: number) => `${n} changes waiting to send` }));
vi.mock('../attachments/uploads', () => ({ useWaitingUploadCount: () => counts.files }));
vi.mock('../photos/uploads', () => ({ useWaitingPhotoCount: () => counts.photos }));

import { useSignOutWarning } from './signOutWarning';

it('says what signing out would lose, uploads included', () => {
  expect(useSignOutWarning()).toBeUndefined();
  counts.files = 1;
  expect(useSignOutWarning()).toBe('1 file still to be uploaded. Signing out loses it.');
  Object.assign(counts, { waiting: 2, photos: 2 });
  expect(useSignOutWarning()).toBe('2 changes waiting to send from this device. 3 files still to be uploaded. Signing out loses them.');
});
