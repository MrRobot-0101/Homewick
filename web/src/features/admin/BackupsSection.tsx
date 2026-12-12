import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, CircleAlert, CircleCheck, CircleMinus, FolderOpen, HardDrive, History, RotateCcw, ShieldCheck } from 'lucide-react';
import type { BackupOverview, BackupRestore, BackupRun, BackupSettingsInput } from '@hearth/shared';
import { api } from '../../lib/api';
import { Button, Field, LoadingBlock, Select, Switch, TextInput, toast, toastError } from '../../ui';
import { withParentPin } from '../auth/ParentPin';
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
    if (wasRunning && wasRunning !== 'restore' && !running && q.data) announce(wasRunning, q.data);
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

  // Restoring: the server goes away and comes back with everyone signed out, so this stays up whatever the list query says.
  if (running === 'restore') return <Restoring />;
  if (q.isLoading) return <LoadingBlock />;
  if (q.isError || !q.data) return <ErrorNote message={q.error?.message} onRetry={() => q.refetch()} />;
  const o = q.data;
  const h = HEALTH[o.health];
  const m = o.managed;
  const manualLeft = m ? Math.max(0, m.manualPerDay - m.manualUsed) : null;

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
            {m ? (
              <div className="set-facts__row">
                <dt>Backup allowance</dt>
                <dd>{m.quotaBytes ? `${bytes(o.totalBytes)} used of ${bytes(m.quotaBytes)}` : 'Included with Homewick Cloud'}</dd>
              </div>
            ) : (
              <div className="set-facts__row">
                <dt>Other backups</dt>
                <dd>Not visible to Homewick</dd>
              </div>
            )}
          </dl>
          <div className="set-buttons adm-buttons">
            <Button
              variant="primary"
              icon={<Archive size={18} />}
              loading={running === 'backup' || (start.isPending && start.variables === 'run')}
              disabled={Boolean(running) || manualLeft === 0}
              onClick={() => start.mutate('run')}
            >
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
          {m && <p className="adm-help">{manualLeft === 0 ? `You've made ${m.manualPerDay} backups by hand today. Homewick Cloud still makes one every night.` : `You can make ${manualLeft} more ${manualLeft === 1 ? 'backup' : 'backups'} by hand today.`}</p>}
          {o.lastRestoreTest?.message && <p className="adm-help">{o.lastRestoreTest.message}</p>}
          {o.lastAttempt?.state === 'failed' && o.lastAttempt.message && (
            <p className="adm-help adm-bad">
              Last attempt ({whenText(o.lastAttempt.startedAt)}): {o.lastAttempt.message}
            </p>
          )}
        </Panel>
      </SettingsSection>

      {m?.lastRestore && <LastRestore r={m.lastRestore} />}

      {!m && o.sameDiskAsData && (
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
          <p className="adm-help">
            {m
              ? 'Your Homewick Cloud subscription, sign-in security, trusted devices and wall displays are kept as they are when a backup is restored.'
              : 'Not included: your .env file and compose.yaml. Keep your own copy of those.'}
          </p>
        </Panel>
      </SettingsSection>

      <KeptList o={o} />
      {m ? <ManagedSchedule keepDays={m.keepDays} time={o.settings.time} /> : <ScheduleSettings o={o} />}
    </>
  );
}

function KeptList({ o }: { o: BackupOverview }) {
  if (o.kept.length === 0) return null;
  const m = o.managed;
  return (
    <SettingsSection
      title="Backups kept"
      description={
        !m
          ? 'Newest first. Older ones are removed by the rules below.'
          : m.restoreAvailable
            ? `Newest first. Each is kept for ${m.keepDays} days. Restoring one puts the household back as it was then.`
            : `Newest first. Each is kept for ${m.keepDays} days. To restore one, contact Homewick Cloud support.`
      }
    >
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
              {m?.restoreAvailable && b.state === 'verified' && b.name && <RestoreButton b={b} o={o} />}
            </li>
          ))}
        </ul>
      </Panel>
    </SettingsSection>
  );
}

/** Homewick Cloud: restore one of the backups above, confirmed with the admin's PIN. */
function RestoreButton({ b, o }: { b: BackupRun; o: BackupOverview }) {
  const qc = useQueryClient();
  const m = o.managed!;
  const left = Math.max(0, m.restoresPerDay - m.restoresUsed);
  const restore = useMutation({
    mutationFn: () =>
      withParentPin(
        {
          title: `Restore the backup from ${whenText(b.startedAt)}?`,
          danger: true,
          confirmLabel: 'Restore',
          body: (
            <div className="adm-restore-body">
              <p>The household goes back to how it was then. Anything added or changed since will be replaced, including photos and documents.</p>
              <p>Homewick restarts, which takes a minute, and everyone signs in again. PINs, trusted devices, wall displays and your Homewick Cloud subscription stay as they are now.</p>
              <p>
                What it replaces is kept for 7 days: Homewick Cloud support can put it back. {left === 1 ? 'This is the last restore you can start today.' : `You can restore ${left} times today.`}
              </p>
            </div>
          ),
        },
        (parentPin) => api.post<{ restore: BackupRestore }>('/api/admin/backups/restore', { name: b.name, parentPin }),
      ),
    onSuccess: (done) => {
      if (done === null) return;
      toast('Restoring. Homewick is restarting…', 'success');
      void qc.invalidateQueries({ queryKey: KEY });
    },
    onError: toastError,
  });
  return (
    <Button size="sm" icon={<History size={16} />} disabled={Boolean(o.running) || left === 0} loading={restore.isPending} onClick={() => restore.mutate()}>
      Restore
    </Button>
  );
}

/** While Homewick restarts to restore: wait for it to answer again, then reload (everyone signs in again). */
function Restoring() {
  useEffect(() => {
    let stopped = false;
    let wentAway = false;
    const check = async () => {
      if (stopped) return;
      try {
        const res = await fetch('/api/health', { cache: 'no-store' });
        if (res.ok && wentAway) {
          window.location.reload();
          return;
        }
        if (!res.ok) wentAway = true;
      } catch {
        wentAway = true;
      }
      setTimeout(check, 2_000);
    };
    // Give the server a moment to stop before the first check.
    const t = setTimeout(check, 2_000);
    // If the restart was too quick to notice, reload anyway after a while.
    const fallback = setTimeout(() => window.location.reload(), 90_000);
    return () => {
      stopped = true;
      clearTimeout(t);
      clearTimeout(fallback);
    };
  }, []);
  return (
    <SettingsSection title="Restoring">
      <Notice tone="info" icon={<History size={18} />} title="Homewick is restarting to restore a backup">
        This takes a minute or two. The page reloads by itself when it's done, and everyone signs in again.
      </Notice>
    </SettingsSection>
  );
}

function LastRestore({ r }: { r: BackupRestore }) {
  const when = whenText(r.finishedAt ?? r.requestedAt);
  if (r.state === 'restored') {
    return (
      <Notice tone="success" icon={<History size={18} />} title={`Restored ${when}`}>
        {r.requestedBy} restored the backup {r.backupName}. {r.message}
      </Notice>
    );
  }
  if (r.state === 'failed') {
    return (
      <Notice tone="warning" icon={<CircleAlert size={18} />} title={`A restore didn't happen (${when})`}>
        {r.message}
      </Notice>
    );
  }
  return null;
}

/** Homewick Cloud runs the backups: nothing to choose. */
function ManagedSchedule({ keepDays, time }: { keepDays: number; time: string }) {
  return (
    <SettingsSection title="Daily backups">
      <Panel>
        <p className="adm-help">
          Homewick Cloud backs up your household every night (after {time}) and keeps each backup for {keepDays} days. Each one is checked before it counts.
        </p>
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
