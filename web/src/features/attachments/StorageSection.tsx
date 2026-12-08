import { useEffect, useState } from 'react';
import clsx from 'clsx';
import type { StorageUsageLine } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap } from '../../lib/hooks';
import { Avatar, Button, Card, EmptyState, Field, LoadingBlock, Select, TextInput, toast, toastError } from '../../ui';
import { SettingsSection } from '../settings/SettingsSection';
import { useSetQuota, useStorageUsage } from './api';
import { formatSize } from './format';
import './attachments.css';

const GB = 1024 ** 3;
const PRESETS = [5, 10, 25, 50, 100, 250, 500, 1000];

const gbLabel = (gb: number) => (gb >= 1000 ? `${gb / 1000} TB` : `${gb} GB`);

/**
 * Settings → Storage (admins): what the family's files and photos take up, by area and by person,
 * and an optional household limit. Uploads that would pass the limit are refused by the server.
 */
export function StorageSection() {
  const { isAdmin } = useAuth();
  const q = useStorageUsage(isAdmin);
  const members = useMemberMap();
  const setQuota = useSetQuota();
  const [choice, setChoice] = useState('none');
  const [custom, setCustom] = useState('');

  const quota = q.data?.quotaBytes ?? null;
  useEffect(() => {
    if (!q.data) return;
    if (quota === null) setChoice('none');
    else if (PRESETS.includes(quota / GB)) setChoice(String(quota / GB));
    else {
      setChoice('custom');
      setCustom(String(Math.round((quota / GB) * 10) / 10));
    }
  }, [q.data, quota]);

  if (!isAdmin) return <EmptyState title="Admins only" body="Ask an admin to look at the family’s storage." />;
  if (q.isPending) return <LoadingBlock label="Adding up the files…" />;
  if (q.isError) return <EmptyState title="Storage couldn’t be checked" body={q.error.message} action={<Button onClick={() => void q.refetch()}>Try again</Button>} />;

  const u = q.data;
  const pct = u.fraction === null ? null : Math.min(100, Math.round(u.fraction * 100));
  const wanted = choice === 'none' ? null : choice === 'custom' ? Math.round(Number(custom) * GB) : Number(choice) * GB;
  const customBad = choice === 'custom' && !(Number(custom) >= 0.1);
  // A custom limit is shown to a tenth of a GB, so only a different figure counts as a change.
  const changed = choice === 'custom' && quota !== null ? Math.abs(Number(custom) - quota / GB) >= 0.05 : wanted !== quota;

  const save = () => {
    if (customBad) return;
    setQuota.mutate(wanted, {
      onSuccess: () => toast(wanted === null ? 'No storage limit' : `Storage limit set to ${formatSize(wanted)}`, 'success'),
      onError: toastError,
    });
  };

  const lineBar = (l: StorageUsageLine) => (u.usedBytes > 0 ? Math.max(2, Math.round((l.bytes / u.usedBytes) * 100)) : 0);

  return (
    <div className="storage">
      <SettingsSection title="Space used">
        <Card>
          <div className="storage__total">
            <p className="storage__figure">
              {formatSize(u.usedBytes)} <small>{quota === null ? 'used · no limit set' : `of ${formatSize(quota)}`}</small>
            </p>
            {pct !== null && (
              <span className={clsx('storage__bar', u.warning && 'is-warning', u.full && 'is-full')} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Storage used">
                <span style={{ width: `${pct}%` }} />
              </span>
            )}
            {u.full ? (
              <p className="storage__alert is-full">The storage is full, so new files and photos can’t be added. Delete some, or raise the limit below.</p>
            ) : u.warning ? (
              <p className="storage__alert">Nearly full: {pct}% used. New uploads will be refused once the limit is reached.</p>
            ) : null}
            {u.deletedBytes > 0 && <p className="storage__note">Another {formatSize(u.deletedBytes)} is waiting in Recently deleted. It doesn’t count, and is cleared automatically.</p>}
          </div>
        </Card>
      </SettingsSection>

      <SettingsSection title="By area">
        {u.byArea.length === 0 ? (
          <p className="storage__note">No files or photos yet.</p>
        ) : (
          <ul className="storage__list">
            {u.byArea.map((l) => (
              <li key={l.key ?? ''} className="storage__row">
                <span className="storage__who">
                  <span>{l.label ?? 'Other'}</span>
                </span>
                <span className="storage__size">
                  {formatSize(l.bytes)} · {l.files} {l.files === 1 ? 'item' : 'items'}
                </span>
                <span className="storage__bar" aria-hidden>
                  <span style={{ width: `${lineBar(l)}%` }} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </SettingsSection>

      <SettingsSection title="By person">
        {u.byMember.length === 0 ? (
          <p className="storage__note">Nobody has added anything yet.</p>
        ) : (
          <ul className="storage__list">
            {u.byMember.map((l) => {
              const m = l.key ? members.get(l.key) : undefined;
              return (
                <li key={l.key ?? 'gone'} className="storage__row">
                  <span className="storage__who">
                    <Avatar member={m} size={28} />
                    <span>{m?.name ?? 'Someone who has left'}</span>
                  </span>
                  <span className="storage__size">{formatSize(l.bytes)}</span>
                  <span className="storage__bar" aria-hidden>
                    <span style={{ width: `${lineBar(l)}%` }} />
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </SettingsSection>

      <SettingsSection title="Limit" description={`Uploads that would go over it are refused, and admins get a warning at 90%. Each file can be up to ${formatSize(u.maxFileBytes)}.`}>
        <Card>
          <div className="storage__limit">
            <Field label="Household limit">
              <Select value={choice} onChange={(e) => setChoice(e.target.value)}>
                <option value="none">No limit</option>
                {PRESETS.map((gb) => (
                  <option key={gb} value={String(gb)}>
                    {gbLabel(gb)}
                  </option>
                ))}
                <option value="custom">Another amount…</option>
              </Select>
            </Field>
            {choice === 'custom' && (
              <Field label="Gigabytes" error={customBad ? 'At least 0.1 GB' : undefined}>
                <TextInput type="number" inputMode="decimal" min={0.1} step={0.1} value={custom} onChange={(e) => setCustom(e.target.value)} />
              </Field>
            )}
            <Button variant="primary" onClick={save} disabled={!changed || customBad} loading={setQuota.isPending}>
              Save
            </Button>
          </div>
        </Card>
      </SettingsSection>
    </div>
  );
}

export default StorageSection;
