import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, CircleAlert, CircleCheck, CircleMinus, Copy, FolderOpen, HardDrive, History, RotateCcw, ShieldCheck } from 'lucide-react';
import type { BackupOverview, BackupRestore, BackupRun, BackupSettingsInput, HomeRestore, ManagedBackups } from '@homewick/shared';
import { api, ApiRequestError } from '../../lib/api';
import { Button, Checkbox, confirmDialog, Field, LoadingBlock, Modal, Select, Switch, TextInput, toast, toastError } from '../../ui';
import { withParentPin, withParentPinIfAsked, type ParentPinOptions } from '../auth/ParentPin';
import { SettingsSection } from '../settings/SettingsSection';
import { copyText, ErrorNote, Notice, Panel, Pill, type Tone } from '../settings/components';
import { BackupProtection } from './BackupProtection';
import { ago, bytes, whenText } from './format';
import './admin.css';

const KEY = ['settings', 'backups'] as const;

const HEALTH: Record<BackupOverview['health'], { tone: Tone; label: string }> = {
  ok: { tone: 'success', label: 'Backed up and checked' },
  warning: { tone: 'warning', label: 'Needs a look' },
  error: { tone: 'danger', label: 'Not backed up' },
  off: { tone: 'neutral', label: 'Switched off' },
};

/** Settings → Backups: Homewick's own nightly backups, the checks on them, and what they hold. */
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
  if (!q.data) return <ErrorNote message={q.error?.message} onRetry={() => q.refetch()} />;
  const o = q.data;
  const h = HEALTH[o.health];
  const m = o.managed;
  const lastRestore = (m ?? o.homeRestore)?.lastRestore;
  const manualLeft = m ? Math.max(0, m.manualPerDay - m.manualUsed) : null;

  return (
    <>
      {/* A later check that fails must not take the page away: the recovery key may be on it, and is shown only once. */}
      {q.isError && <ErrorNote message={q.error.message} onRetry={() => q.refetch()} />}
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
          {m && <p className="adm-help">{manualLeft === 0 ? `No more manual backups today (${m.manualPerDay} a day). Nightly backups still run.` : `${manualLeft} more manual ${manualLeft === 1 ? 'backup' : 'backups'} today.`}</p>}
          {o.lastRestoreTest?.message && (
            <p className="adm-help">
              Last restoration test ({whenText(o.lastRestoreTest.startedAt)}): {o.lastRestoreTest.message}
            </p>
          )}
          {o.lastAttempt?.state === 'failed' && o.lastAttempt.message && (
            <p className="adm-help adm-bad">
              Last attempt ({whenText(o.lastAttempt.startedAt)}): {o.lastAttempt.message}
            </p>
          )}
        </Panel>
      </SettingsSection>

      {lastRestore && <LastRestore r={lastRestore} />}

      {!m && o.sameDiskAsData && (
        <Notice tone="warning" icon={<HardDrive size={18} />} title="Backups are on the same disk as Homewick">
          They won't help if that disk fails. Set BACKUP_DIR to another disk, or copy them elsewhere.
        </Notice>
      )}

      <SettingsSection title="What each backup holds">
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
              ? 'Restoring doesn’t change your subscription, sign-in security, trusted devices or wall displays.'
              : 'Not included: .env and compose.yaml. Keep your own copy.'}
          </p>
        </Panel>
      </SettingsSection>

      <KeptList o={o} />
      {m ? <ManagedSchedule m={m} time={o.settings.time} /> : <ScheduleSettings o={o} />}
      <BackupProtection o={o} queryKey={KEY} />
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
          ? undefined
          : m.restoreAvailable
            ? `Each is kept for ${keptFor(m)}.`
            : `Each is kept for ${keptFor(m)}. Contact support to restore one.`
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
                  {b.protection === 'yes' && <Pill tone="success">Protected</Pill>}
                  {b.protection === 'earlier' && <Pill tone="warning">Earlier passphrase</Pill>}
                  {b.state !== 'verified' && <Pill tone="danger">Not verified</Pill>}
                </div>
                <div className="set-row__meta">
                  <span className="set-meta">
                    {bytes(b.sizeBytes)} · {b.fileCount.toLocaleString('en-GB')} files · {ago(b.startedAt)}
                    {b.kind === 'pre-upgrade' && b.name ? ` · ${b.name}` : ''}
                  </span>
                </div>
              </div>
              {b.state === 'verified' && b.name && (
                <>
                  {(m ?? o.homeRestore)?.restoreAvailable && <RestoreButton b={b} o={o} />}
                  {o.homeRestore && !o.homeRestore.restoreAvailable && <RestoreByHand b={b} home={o.homeRestore} />}
                </>
              )}
            </li>
          ))}
        </ul>
      </Panel>
    </SettingsSection>
  );
}

/** Restore one of the backups above, confirmed with the admin's PIN. */
export function RestoreButton({ b, o }: { b: BackupRun; o: BackupOverview }) {
  const qc = useQueryClient();
  const m = o.managed;
  const { restoresPerDay, restoresUsed } = (m ?? o.homeRestore)!;
  const left = Math.max(0, restoresPerDay - restoresUsed);
  const locked = isProtected(b);
  const [asking, setAsking] = useState(false);
  const restore = useMutation({
    mutationFn: ({ passphrase, unprotected }: { passphrase?: string; unprotected?: boolean }) =>
      withParentPin(
        {
          title: `Restore the backup from ${whenText(b.startedAt)}?`,
          danger: true,
          confirmLabel: 'Restore',
          body: (
            <div className="adm-restore-body">
              <p>Anything added or changed since will be replaced, including photos and documents.</p>
              <p>Everyone signs in again. PINs, trusted devices, wall displays and your {m ? 'subscription' : 'licence'} are unchanged. Sharing and consents switched off since stay off.</p>
              <p>
                {m ? 'Support can undo it for 7 days.' : `Homewick is off while it restores. What it replaces is kept on the server for ${o.homeRestore?.keepDays} days.`} {left === 1 ? 'This is your last restore today.' : `${left} restores left today.`}
              </p>
            </div>
          ),
        },
        (parentPin) => api.post<{ restore: BackupRestore }>('/api/admin/backups/restore', { name: b.name, parentPin, ...(passphrase !== undefined && { passphrase }), ...(unprotected && { unprotected }) }),
      ),
    onSuccess: (done) => {
      if (done === null) return;
      setAsking(false);
      toast('Restoring. Homewick is restarting…', 'success');
      void qc.invalidateQueries({ queryKey: KEY });
    },
    onError: async (err) => {
      if (wrongPassphrase(err)) return;
      // Made protected, but the copy there now is not: restored only after a clear yes.
      if (err instanceof ApiRequestError && err.code === 'was_protected') {
        if (await confirmDialog({ title: 'This backup is no longer protected', body: err.message, confirmLabel: 'Restore it anyway', danger: true })) restore.mutate({ unprotected: true });
        return;
      }
      toastError(err);
    },
  });
  return (
    <>
      <Button size="sm" icon={<History size={16} />} disabled={Boolean(o.running) || left === 0} loading={restore.isPending} onClick={() => (locked ? setAsking(true) : restore.mutate({}))}>
        Restore
      </Button>
      {asking && <OpenBackup b={b} busy={restore.isPending} error={wrongPassphrase(restore.error)} onOpen={(typed) => restore.mutate({ passphrase: typed })} onClose={() => setAsking(false)} />}
    </>
  );
}

const isProtected = (b: BackupRun): boolean => b.protection === 'yes' || b.protection === 'earlier';
const wrongPassphrase = (err: unknown): string | null => (err instanceof ApiRequestError && (err.code === 'wrong_passphrase' || err.code === 'passphrase_required') ? err.message : null);

/** A protected backup: its passphrase or recovery key, before the PIN. It stays up, with what went wrong, until it is the right one. */
function OpenBackup({ b, busy, error, onOpen, onClose }: { b: BackupRun; busy: boolean; error: string | null; onOpen: (typed: string) => void; onClose: () => void }) {
  const [typed, setTyped] = useState('');
  const [shown, setShown] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (typed.trim()) onOpen(typed);
  };
  return (
    <Modal open onClose={onClose} title={`Restore the backup from ${whenText(b.startedAt)}`}>
      <form className="set-form" onSubmit={submit}>
        <p className="adm-msg">
          This backup is protected. {b.protection === 'earlier' ? 'It needs the passphrase or recovery key that was in use when it was made, not today’s.' : 'It needs its passphrase or its recovery key.'}
        </p>
        <Field label="Passphrase or recovery key" error={busy ? null : error}>
          <TextInput type={shown ? 'text' : 'password'} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} />
        </Field>
        <Checkbox checked={shown} onChange={setShown} label="Show what I type" />
        <p className="adm-help">New backups go on being protected as they are now. Opening a backup with many photos can take a few minutes.</p>
        <Button type="submit" variant="primary" block disabled={!typed.trim()} loading={busy}>
          Continue
        </Button>
      </form>
    </Modal>
  );
}

/**
 * The restore commands with the folder's name in them; null when a renamed folder's name has characters a command line
 * would not read as part of a name.
 */
export const commandFor = (template: string, name: string): string | null => (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) ? template.replace('{backup}', () => name) : null);

/** Self-hosted, where restoring from here isn't switched on: the commands to restore this backup on the server. */
function RestoreByHand({ b, home }: { b: BackupRun; home: HomeRestore }) {
  const [open, setOpen] = useState(false);
  const command = commandFor(home.command, b.name!);
  return (
    <>
      <Button size="sm" icon={<History size={16} />} onClick={() => setOpen(true)}>
        How to restore
      </Button>
      <Modal open={open} onClose={() => setOpen(false)} title={`Restore the backup from ${whenText(b.startedAt)}`}>
        <div className="adm-restore-body">
          {command === null ? (
            <p>
              This folder has been renamed to something that can’t go into a command. Give it back the name Homewick gave it (it starts “homewick-backup-” and ends with the date and time), then look here again.
            </p>
          ) : (
            <>
              <p>
                {command.startsWith('docker')
                  ? 'Run these on the computer that runs Homewick, in the folder that holds compose.yaml.'
                  : 'Run these on the computer that runs Homewick.'}{' '}
                The backup is checked before anything changes, and the data it replaces is kept.
              </p>
              {isProtected(b) && (
                <p>
                  This backup is protected, so the restore command asks for {b.protection === 'earlier' ? 'the passphrase or recovery key that was in use when it was made' : 'its passphrase or recovery key'}.{b.protection === 'earlier' && ' New backups then use that one again, until you change it here.'}
                </p>
              )}
              <pre className="adm-command" tabIndex={0} aria-label="Commands">
                {command}
              </pre>
              <div>
                <Button size="sm" icon={<Copy size={16} />} onClick={() => void copyText(command).then((ok) => (ok ? toast('Commands copied', 'success') : toast('Select the text to copy it', 'error')))}>
                  Copy
                </Button>
              </div>
            </>
          )}
          <p>
            To restore from this page instead, set <code>HOMEWICK_RESTORE_IN_APP=1</code> on the server. Only do that if Docker or systemd starts Homewick again whenever it stops.
          </p>
        </div>
      </Modal>
    </>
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
    // If the restart was too quick to notice, reload anyway after a while. Not while it is still away: a large photo
    // library on a small computer takes longer than this.
    const fallback = setTimeout(() => !wentAway && window.location.reload(), 90_000);
    return () => {
      stopped = true;
      clearTimeout(t);
      clearTimeout(fallback);
    };
  }, []);
  return (
    <SettingsSection title="Restoring">
      <Notice tone="info" icon={<History size={18} />} title="Homewick is restarting to restore a backup">
        A minute or two, longer with many photos. Everyone signs in again afterwards.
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

/** How long Homewick Cloud keeps a backup: with an allowance set, an older one may go to make room. */
const keptFor = (m: Pick<ManagedBackups, 'keepDays' | 'quotaBytes'>): string => `${m.quotaBytes ? 'up to ' : ''}${m.keepDays} days`;

/** Homewick Cloud runs the backups: nothing to choose. */
export function ManagedSchedule({ m, time }: { m: Pick<ManagedBackups, 'keepDays' | 'quotaBytes'>; time: string }) {
  return (
    <SettingsSection title="Daily backups">
      <Panel>
        <p className="adm-help">
          Every night after {time}, kept for {keptFor(m)}.
          {m.quotaBytes ? ' Older ones go sooner if the backup allowance is full. The newest from each of the last three days is always kept.' : ''}
        </p>
      </Panel>
    </SettingsSection>
  );
}

/** What the PIN dialog says for a change to the schedule that needs the PIN. */
export const pinPrompt = (patch: BackupSettingsInput): ParentPinOptions =>
  patch.enabled === false
    ? { title: 'Turn off nightly backups?', body: 'Homewick makes no new nightly backups until you turn them on again. Other admins are told.', confirmLabel: 'Turn off', danger: true }
    : { title: 'Keep fewer backups?', body: 'Older backups are deleted after the next backup. Other admins are told.', confirmLabel: 'Keep fewer', danger: true };

function ScheduleSettings({ o }: { o: BackupOverview }) {
  const qc = useQueryClient();
  const [more, setMore] = useState(false);
  const [time, setTime] = useState(o.settings.time);
  useEffect(() => setTime(o.settings.time), [o.settings.time]);
  const save = useMutation({
    // The server asks for the PIN only when this turns backups off or keeps fewer of them.
    mutationFn: (patch: BackupSettingsInput) =>
      withParentPinIfAsked(pinPrompt(patch), (parentPin) => api.put<BackupOverview>('/api/admin/backups/settings', parentPin ? { ...patch, parentPin } : patch)),
    onSuccess: (data) => {
      if (!data) return;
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
          description={`After ${o.settings.time}. Each one is checked.`}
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
                {o.freeBytes !== null && ` · ${bytes(o.freeBytes)} free`}. Change it with BACKUP_DIR.
              </span>
            </div>
          </div>
        )}
      </Panel>
    </SettingsSection>
  );
}
