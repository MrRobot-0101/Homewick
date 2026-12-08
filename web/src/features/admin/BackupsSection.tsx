import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, CircleAlert, CircleCheck, CircleMinus, FolderOpen, HardDrive, RotateCcw, ShieldCheck } from 'lucide-react';
import type { BackupOverview, BackupSettingsInput } from '@hearth/shared';
import { api } from '../../lib/api';
import { Button, Field, LoadingBlock, Select, Switch, TextInput, toast, toastError } from '../../ui';
import { SettingsSection } from '../settings/SettingsSection';
import { ErrorNote, Notice, Panel, Pill, type Tone } from '../settings/components';
import { ago, bytes, whenText } from './format';
import './admin.css';

const KEY = ['settings', 'backups'] as const;

const HEALTH: Record<BackupOverview['health'], { tone: Tone; label: string }> = {
  ok: { tone: 'success', label: 'Backed up and checked' },
  warning: { tone: 'warning', label: 'Needs a look' },
  error: { tone: 'danger', label: 'Not backed up' },
  off: { tone: 'neutral', label: 'Switched off' },
};

/** Settings → Backups: Hearth's own nightly backups, the checks on them, and what they hold. */
export function BackupsSection() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: KEY,
    queryFn: () => api.get<BackupOverview>('/api/admin/backups'),
    // Poll while something is running so the result appears without a reload.
    refetchInterval: (query) => (query.state.data?.running ? 2_000 : 60_000),
  });
  const [wasRunning, setWasRunning] = useState<BackupOverview['running']>(null);
  const running = q.data?.running ?? null;
  const announce = (what: 'backup' | 'restore-test', o: BackupOverview) => {
    if (what === 'backup') {
      const ok = o.lastAttempt?.state === 'verified';
      toast(ok ? 'Backup made and checked' : "The backup didn't work — see below", ok ? 'success' : 'error');
    } else {
      const ok = o.lastRestoreTest?.state === 'passed';
      toast(ok ? 'Restoration test passed' : 'The restoration test failed — see below', ok ? 'success' : 'error');
    }
  };
  useEffect(() => {
    if (wasRunning && !running && q.data) announce(wasRunning, q.data);
    setWasRunning(running);
  }, [running]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = useMutation({
    mutationFn: (what: 'run' | 'restore-test') => api.post<BackupOverview>(`/api/admin/backups/${what}`),
    onSuccess: (data, what) => {
      qc.setQueryData(KEY, data);
      // Finished (or failed) before the answer came back, so there is no "running" to watch: say how it went now.
      if (!data.running) announce(what === 'run' ? 'backup' : 'restore-test', data);
    },
    onError: toastError,
  });

  if (q.isLoading) return <LoadingBlock />;
  if (q.isError || !q.data) return <ErrorNote message={q.error?.message} onRetry={() => q.refetch()} />;
  const o = q.data;
  const h = HEALTH[o.health];

  return (
    <>
      <SettingsSection title="Status" actions={o.health === 'ok' ? undefined : <Pill tone={h.tone}>{h.label}</Pill>}>
        <Notice tone={h.tone === 'neutral' ? 'info' : h.tone} icon={o.health === 'ok' ? <CircleCheck size={18} /> : o.health === 'off' ? <CircleMinus size={18} /> : <CircleAlert size={18} />}>
          {o.healthMessage}
        </Notice>
        <Panel>
          <dl className="set-facts">
            <div className="set-facts__row">
              <dt>Last good backup</dt>
              <dd>{o.lastVerified ? `${whenText(o.lastVerified.finishedAt ?? o.lastVerified.startedAt)} · ${bytes(o.lastVerified.sizeBytes)}` : 'None yet'}</dd>
            </div>
            <div className="set-facts__row">
              <dt>Last restoration test</dt>
              <dd>
                {o.lastPassedRestoreTest ? `Passed ${whenText(o.lastPassedRestoreTest.finishedAt ?? o.lastPassedRestoreTest.startedAt)}` : 'None passed yet'}
                {o.lastRestoreTest?.state === 'failed' && <span className="adm-bad"> · last one failed</span>}
              </dd>
            </div>
            <div className="set-facts__row">
              <dt>Keeping</dt>
              <dd>
                {o.kept.length === 1 ? '1 backup' : `${o.kept.length} backups`} · {bytes(o.totalBytes)} on disk
              </dd>
            </div>
            <div className="set-facts__row">
              <dt>Other backups</dt>
              <dd>Not visible to Homewick</dd>
            </div>
          </dl>
          <div className="set-buttons adm-buttons">
            <Button variant="primary" icon={<Archive size={18} />} loading={running === 'backup' || (start.isPending && start.variables === 'run')} disabled={Boolean(running)} onClick={() => start.mutate('run')}>
              {running === 'backup' ? 'Backing up…' : 'Back up now'}
            </Button>
            <Button
              icon={<RotateCcw size={18} />}
              loading={running === 'restore-test' || (start.isPending && start.variables === 'restore-test')}
              disabled={Boolean(running) || !o.lastVerified}
              onClick={() => start.mutate('restore-test')}
            >
              {running === 'restore-test' ? 'Testing…' : 'Test a restore'}
            </Button>
          </div>
          {o.lastRestoreTest?.message && <p className="adm-help">{o.lastRestoreTest.message}</p>}
          {o.lastAttempt?.state === 'failed' && o.lastAttempt.message && (
            <p className="adm-help adm-bad">
              Last attempt ({whenText(o.lastAttempt.startedAt)}): {o.lastAttempt.message}
            </p>
          )}
        </Panel>
      </SettingsSection>

      {o.sameDiskAsData && (
        <Notice tone="warning" icon={<HardDrive size={18} />} title="Backups are on the same disk as Homewick">
          They protect against mistakes and a damaged database, but not against the disk failing. Point BACKUP_DIR at another disk or a separate Docker volume, and copy them somewhere else now and then (docs/BACKUP.md).
        </Notice>
      )}

      <SettingsSection title="What each backup holds" description="A backup is a folder that can be copied straight back into Homewick's data folder.">
        <Panel>
          <ul className="set-rows">
            {o.included.map((i) => (
              <li key={i.what} className="set-row">
                <span className="set-row__icon" aria-hidden>
                  <ShieldCheck size={18} />
                </span>
                <div className="set-row__main">
                  <div className="set-row__title">
                    <span>{i.what}</span>
                  </div>
                  <div className="set-row__meta">
                    <span className="set-meta">{i.detail}</span>
                  </div>
                </div>
              </li>
            ))}
          </ul>
          <p className="adm-help">Not included: your .env file and compose.yaml. Keep your own copy of those.</p>
        </Panel>
      </SettingsSection>

      <KeptList o={o} />
      <ScheduleSettings o={o} />
    </>
  );
}

function KeptList({ o }: { o: BackupOverview }) {
  if (o.kept.length === 0) return null;
  return (
    <SettingsSection title="Backups kept" description="Newest first. Older ones are removed by the rules below.">
      <Panel>
        <ul className="set-rows">
          {o.kept.map((b) => (
            <li key={b.id} className="set-row">
              <span className={`set-row__icon adm-icon adm-icon--${b.state === 'verified' ? 'success' : 'danger'}`} aria-hidden>
                {b.state === 'verified' ? <CircleCheck size={18} /> : <CircleAlert size={18} />}
              </span>
              <div className="set-row__main">
                <div className="set-row__title">
                  <span>{whenText(b.startedAt)}</span>
                  {b.weekly && <Pill tone="info">Weekly</Pill>}
                  {b.kind === 'manual' && <Pill>Made by hand</Pill>}
                  {b.kind === 'pre-upgrade' && <Pill tone="accent">{b.label ?? 'Before an update'}</Pill>}
                  {b.state !== 'verified' && <Pill tone="danger">Not verified</Pill>}
                </div>
                <div className="set-row__meta">
                  <span className="set-meta">
                    {bytes(b.sizeBytes)} · {b.fileCount.toLocaleString('en-GB')} files · {ago(b.startedAt)}
                    {b.kind === 'pre-upgrade' && b.name ? ` · ${b.name}` : ''}
                  </span>
                </div>
              </div>
            </li>
          ))}
        </ul>
      </Panel>
    </SettingsSection>
  );
}

function ScheduleSettings({ o }: { o: BackupOverview }) {
  const qc = useQueryClient();
  const [more, setMore] = useState(false);
  const [time, setTime] = useState(o.settings.time);
  useEffect(() => setTime(o.settings.time), [o.settings.time]);
  const save = useMutation({
    mutationFn: (patch: BackupSettingsInput) => api.put<BackupOverview>('/api/admin/backups/settings', patch),
    onSuccess: (data) => {
      qc.setQueryData(KEY, data);
      toast('Saved', 'success');
    },
    onError: toastError,
  });
  const numbers = (max: number, from = 1) => Array.from({ length: max - from + 1 }, (_, i) => i + from);

  return (
    <SettingsSection title="Nightly backups">
      <Panel>
        <Switch
          checked={o.settings.enabled}
          onChange={(enabled) => save.mutate({ enabled })}
          disabled={save.isPending}
          label="Back up every night"
          description={`After ${o.settings.time}, while everyone's asleep. Each one is checked before it counts.`}
        />
        <div className="adm-more">
          <Button variant="ghost" size="sm" onClick={() => setMore((v) => !v)} aria-expanded={more}>
            {more ? 'Fewer options' : 'More options'}
          </Button>
        </div>
        {more && (
          <div className="set-form adm-grid">
            <Field label="Start after" hint="Household time">
              <span className="set-inline">
                <TextInput type="time" value={time} onChange={(e) => setTime(e.target.value)} />
                <Button size="sm" disabled={time === o.settings.time || !/^\d{2}:\d{2}$/.test(time)} loading={save.isPending} onClick={() => save.mutate({ time })}>
                  Save
                </Button>
              </span>
            </Field>
            <Field label="Nightly copies to keep">
              <Select value={o.settings.keepNightly} onChange={(e) => save.mutate({ keepNightly: Number(e.target.value) })}>
                {numbers(30).map((n) => (
                  <option key={n} value={n}>
                    {n === 1 ? '1 night' : `${n} nights`}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Weekly copies to keep">
              <Select value={o.settings.keepWeekly} onChange={(e) => save.mutate({ keepWeekly: Number(e.target.value) })}>
                {numbers(26, 0).map((n) => (
                  <option key={n} value={n}>
                    {n === 0 ? 'None' : n === 1 ? '1 week' : `${n} weeks`}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="adm-folder">
              <FolderOpen size={16} aria-hidden />
              <span>
                Saved in <code>{o.folder}</code>
                {o.freeBytes !== null && ` · ${bytes(o.freeBytes)} free`}. Change it with BACKUP_DIR on the server.
              </span>
            </div>
          </div>
        )}
      </Panel>
    </SettingsSection>
  );
}
