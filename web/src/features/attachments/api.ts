import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { Attachment, AttachmentPatch, ID, StorageUsage } from '@homewick/shared';
import { api, qs } from '../../lib/api';
import { pathId } from '../../lib/apiPath';

/* Every key starts with the 'attachments' topic so realtime invalidation reaches it. */
export const keys = {
  all: ['attachments'] as const,
  list: (ownerType: string, ownerId: ID) => ['attachments', 'list', ownerType, ownerId] as const,
  counts: (ownerType: string) => ['attachments', 'counts', ownerType] as const,
  one: (id: ID) => ['attachments', 'one', id] as const,
  storage: ['attachments', 'storage'] as const,
};

/** One file on its own (the page search results open). */
export function useAttachment(id: ID) {
  return useQuery({ queryKey: keys.one(id), queryFn: () => api.get<Attachment>(`/api/attachments/${pathId(id)}`), retry: false });
}

/** What the family's files take up, and the limit (admins only). */
export function useStorageUsage(enabled = true) {
  return useQuery({ queryKey: keys.storage, queryFn: () => api.get<StorageUsage>('/api/storage'), enabled });
}

export function useSetQuota() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (quotaBytes: number | null) => api.put<StorageUsage>('/api/storage/quota', { quotaBytes }),
    onSuccess: (usage) => qc.setQueryData(keys.storage, usage),
  });
}

/** The files on one record, oldest first. */
export function useAttachments(ownerType: string, ownerId: ID) {
  return useQuery({
    queryKey: keys.list(ownerType, ownerId),
    queryFn: () => api.get<Attachment[]>(`/api/attachments${qs({ ownerType, ownerId })}`),
  });
}

/**
 * How many files one record has. Every record of the same kind shares a single
 * request (and a single cache entry), so a long list of rows costs one fetch.
 */
export function useAttachmentCount(ownerType: string, ownerId: ID, enabled = true): number {
  const q = useQuery({
    queryKey: keys.counts(ownerType),
    queryFn: () => api.get<Record<ID, number>>(`/api/attachments/counts${qs({ ownerType })}`),
    enabled,
    select: (counts) => counts[ownerId] ?? 0,
  });
  return q.data ?? 0;
}

/** Put freshly uploaded files into the cached list straight away. */
export function addToCache(qc: QueryClient, added: Attachment[]): void {
  for (const a of added) {
    qc.setQueryData<Attachment[]>(keys.list(a.ownerType, a.ownerId), (old) => (old && !old.some((x) => x.id === a.id) ? [...old, a] : old));
  }
}

export function useUpdateAttachment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ attachment, patch }: { attachment: Attachment; patch: AttachmentPatch }) =>
      api.patch<Attachment>(`/api/attachments/${pathId(attachment.id)}`, patch),
    onSuccess: (updated) => {
      qc.setQueryData<Attachment[]>(keys.list(updated.ownerType, updated.ownerId), (old) => old?.map((a) => (a.id === updated.id ? updated : a)));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: keys.all }),
  });
}

/** Delete a file. It leaves the list at once and comes back if the server says no. */
export function useDeleteAttachment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (attachment: Attachment) => api.delete(`/api/attachments/${pathId(attachment.id)}`),
    onMutate: async (attachment) => {
      const key = keys.list(attachment.ownerType, attachment.ownerId);
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<Attachment[]>(key);
      qc.setQueryData<Attachment[]>(key, (old) => old?.filter((a) => a.id !== attachment.id));
      return { key, previous };
    },
    onError: (_err, _attachment, ctx) => {
      if (ctx?.previous) qc.setQueryData(ctx.key, ctx.previous);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: keys.all }),
  });
}
