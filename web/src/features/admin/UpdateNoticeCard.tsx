import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleArrowUp, ExternalLink, X } from 'lucide-react';
import type { UpdateNotice } from '@homewick/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Card, IconButton, toastError } from '../../ui';
import './admin.css';
import { safeHref } from '../../lib/safeLink';

/** Under the `settings` topic, so closing it on one device closes it on the others. */
const KEY = ['settings', 'update-notice'] as const;

/**
 * "Updated to 0.5" on Today, after the server starts a newer version: admins only, once each (until they close
 * it). Says so when Homewick made a backup before updating the data (core/upgrade.ts).
 */
export function UpdateNoticeCard() {
  const { isAdmin } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: KEY,
    queryFn: () => api.get<{ notice: UpdateNotice | null }>('/api/admin/update-notice'),
    enabled: isAdmin,
    staleTime: 5 * 60_000,
  });
  const dismiss = useMutation({
    mutationFn: () => api.post<{ notice: UpdateNotice | null }>('/api/admin/update-notice/dismiss', {}),
    onSuccess: (data) => qc.setQueryData(KEY, data),
    onError: toastError,
  });
  const n = q.data?.notice;
  if (!isAdmin || !n) return null;

  return (
    <Card className="adm-update">
      <span className="adm-update__icon" aria-hidden>
        <CircleArrowUp size={20} />
      </span>
      <div className="adm-update__main">
        <strong>Updated to {n.version}</strong>
        <span className="muted">
          {n.from ? `From ${n.from}. ` : ''}
          {n.backupName ? (
            <>
              A verified backup was made first: <Link to="/settings/backups">Settings → Backups</Link>.{' '}
            </>
          ) : null}
          <a href={safeHref(n.notesUrl)} target="_blank" rel="noopener noreferrer">
            What's new <ExternalLink size={12} aria-hidden />
          </a>
        </span>
      </div>
      <IconButton label="Close" size="sm" disabled={dismiss.isPending} onClick={() => dismiss.mutate()}>
        <X size={18} />
      </IconButton>
    </Card>
  );
}
