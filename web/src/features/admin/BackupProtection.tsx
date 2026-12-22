import { useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Copy, KeyRound, Printer, TriangleAlert } from 'lucide-react';
import { backupPassphraseProblem, type BackupOverview, type BackupProtectionSet } from '@homewick/shared';
import { api } from '../../lib/api';
import { Button, Checkbox, Field, Modal, Switch, TextInput, toast, toastError } from '../../ui';
import { withParentPin } from '../auth/ParentPin';
import { copyText, Notice, Panel } from '../settings/components';
import { SettingsSection } from '../settings/SettingsSection';
import { whenText } from './format';

/** Settings → Backups → Passphrase (self-hosted): protect new backups, change the passphrase, or stop. */
export function BackupProtection({ o, queryKey }: { o: BackupOverview; queryKey: readonly string[] }) {
  const qc = useQueryClient();
  const [setting, setSetting] = useState(false);
  const p = o.protection;
  const stop = useMutation({
    mutationFn: () =>
      withParentPin(
        {
          title: 'Stop protecting backups?',
          danger: true,
          confirmLabel: 'Stop',
          body: 'New backups can be read by anyone who has the disk. The protected ones still need their passphrase or recovery key, so keep both.',
        },
        (parentPin) => api.post<BackupOverview>('/api/admin/backups/protection/off', { parentPin }),
      ),
    onSuccess: (data) => {
      if (!data) return;
      qc.setQueryData(queryKey, data);
      toast('New backups are not protected', 'success');
    },
    onError: toastError,
  });
  if (!p) return null;
  const count = (which: 'no' | 'earlier') => o.kept.filter((b) => (b.protection ?? 'no') === which).length;
  const open = count('no');
  const earlier = count('earlier');

  return (
    <SettingsSection title="Passphrase">
      <Panel>
        <Switch
          checked={p.on}
          onChange={(on) => (on ? setSetting(true) : stop.mutate())}
          disabled={stop.isPending}
          label="Protect backups with a passphrase"
          description={p.on && p.since ? `Since ${whenText(p.since)}` : 'If a backup disk is lost, nobody can read what is on it.'}
        />
        {p.on && (
          <>
            {o.sameDiskAsData && (
              <p className="adm-help adm-bad">
                Backups are on the same disk as Homewick, which can be read without the passphrase. It only helps for copies you keep on another disk.
              </p>
            )}
            {open > 0 && (
              <p className="adm-help">
                {open === 1 ? '1 backup below was' : `${open} backups below were`} made without a passphrase, so anyone with the disk can read {open === 1 ? 'it' : 'them'}. Homewick removes older backups as new ones replace them, but one made before an update can stay for months. To be rid of readable copies, use a new or fully erased disk.
              </p>
            )}
            {earlier > 0 && <p className="adm-help">{earlier === 1 ? '1 backup below needs' : `${earlier} backups below need`} an earlier passphrase or recovery key.</p>}
            <div className="set-buttons adm-buttons">
              <Button icon={<KeyRound size={18} />} onClick={() => setSetting(true)}>
                Change passphrase
              </Button>
            </div>
          </>
        )}
        {!p.on && earlier > 0 && <p className="adm-help">{earlier === 1 ? '1 backup below still needs its' : `${earlier} backups below still need their`} passphrase or recovery key.</p>}
      </Panel>
      {setting && <PassphraseDialog changing={p.on} onSaved={(data) => qc.setQueryData(queryKey, data)} onClose={() => setSetting(false)} />}
    </SettingsSection>
  );
}

function PassphraseDialog({ changing, onSaved, onClose }: { changing: boolean; onSaved: (o: BackupOverview) => void; onClose: () => void }) {
  const [passphrase, setPassphrase] = useState('');
  const [again, setAgain] = useState('');
  const [shown, setShown] = useState(false);
  const [tried, setTried] = useState(false);
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  const [kept, setKept] = useState(false);
  const problem = backupPassphraseProblem(passphrase);
  const differs = passphrase !== again;

  const save = useMutation({
    mutationFn: () =>
      withParentPin({ title: changing ? 'Change the backup passphrase?' : 'Protect backups?', confirmLabel: changing ? 'Change' : 'Protect' }, (parentPin) =>
        api.post<BackupProtectionSet>('/api/admin/backups/protection', { passphrase, parentPin }),
      ),
    onSuccess: (done) => {
      if (!done) return;
      setPassphrase('');
      setAgain('');
      setRecoveryKey(done.recoveryKey);
      onSaved(done.overview);
    },
    onError: toastError,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!problem && !differs) save.mutate();
  };

  if (recoveryKey) {
    return (
      // It is shown once, so a stray tap outside the dialog must not lose it.
      <Modal open onClose={() => (kept ? onClose() : toast('Print the recovery key or write it down first', 'error'))} title="Your recovery key">
        <p className="adm-msg">It opens your backups if you forget the passphrase. This is the only time it is shown.</p>
        <p className="adm-recovery" translate="no">
          {recoveryKey}
        </p>
        <div className="set-buttons">
          <Button icon={<Printer size={18} />} onClick={() => window.print()}>
            Print
          </Button>
          <Button icon={<Copy size={18} />} onClick={async () => ((await copyText(recoveryKey)) ? toast('Recovery key copied', 'success') : toast('Couldn’t copy it. Write it down instead.', 'error'))}>
            Copy
          </Button>
        </div>
        <p className="adm-help">Keep it somewhere safe, away from the server and the backup disk.</p>
        <Checkbox checked={kept} onChange={setKept} label="I have printed it or written it down" />
        <Button variant="primary" disabled={!kept} onClick={onClose}>
          Done
        </Button>
        <RecoverySheet recoveryKey={recoveryKey} />
      </Modal>
    );
  }

  return (
    <Modal open onClose={onClose} title={changing ? 'Change the backup passphrase' : 'Protect backups with a passphrase'}>
      <form className="set-form" onSubmit={submit}>
        <Notice tone="warning" icon={<TriangleAlert size={18} />} title="Don’t lose it">
          You need this passphrase, or the recovery key you get next, to restore a backup. If you lose both, those backups can’t be opened by anyone, and Homewick can’t help.
        </Notice>
        <Field label="Passphrase" hint="Four or five words nobody would guess" error={tried ? problem : null}>
          <TextInput type={shown ? 'text' : 'password'} autoComplete="new-password" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoFocus value={passphrase} onChange={(e) => setPassphrase(e.target.value)} />
        </Field>
        <Field label="Type it again" error={tried && !problem && differs ? 'The two are not the same.' : null}>
          <TextInput type={shown ? 'text' : 'password'} autoComplete="new-password" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={again} onChange={(e) => setAgain(e.target.value)} />
        </Field>
        <Checkbox checked={shown} onChange={setShown} label="Show the passphrase" />
        <p className="adm-help">
          {changing
            ? 'You get a new recovery key too. Backups already made still need the old passphrase or recovery key.'
            : 'Backups already made stay as they are. Nightly backups carry on by themselves.'}{' '}
          It protects a lost disk, not the server: anyone who can get into the server can still read your data.
        </p>
        <Button type="submit" variant="primary" block loading={save.isPending}>
          Continue
        </Button>
      </form>
    </Modal>
  );
}

/** What comes out of the printer: the only thing on the page (admin.css hides the rest). */
function RecoverySheet({ recoveryKey }: { recoveryKey: string }) {
  return createPortal(
    <div className="adm-print">
      <h1>Homewick backup recovery key</h1>
      <p>Made {new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}. It opens backups made from then on, until the passphrase is next changed.</p>
      <p className="adm-print__key">{recoveryKey}</p>
      <p>To restore a backup, choose it in Settings → Backups, or run Homewick’s restore command on the server, and type this key when it asks for the passphrase. The steps are in docs/BACKUP.md, which comes with Homewick.</p>
      <p>The letters I, L, O and U are never used. Capitals and dashes don’t matter.</p>
      <p>Keep this page somewhere safe, away from the server and the backup disk. Anyone with this key and a backup can read everything in it.</p>
    </div>,
    document.body,
  );
}
