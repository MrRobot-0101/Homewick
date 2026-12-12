import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, CircleCheck, Clock, Copy, Download, ExternalLink, FileUp, KeyRound, LifeBuoy, Minus, ShieldCheck, Sparkles, Tv } from 'lucide-react';
import { EDITIONS, FEATURE_MATRIX, type DisplayLink, type LicenceImportResult, type LicenceSummary, type MatrixGroup, type MatrixRow } from '@hearth/shared';
import { api, ApiRequestError } from '../../lib/api';
import { LICENCE_KEY, useLicence } from '../../lib/licence';
import { Button, confirmDialog, Field, LoadingBlock, Select, TextArea, toast, toastError } from '../../ui';
import { SettingsSection } from './SettingsSection';
import { copyText, CopyLink, ErrorNote, Notice, Panel, Pill } from './components';
import { isNativeShell } from '../location/device';
import './licence-section.css';

const dateText = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });

const PROBLEM_TEXT: Record<string, string> = {
  expired: 'The free trial has ended.',
  wrong_installation: 'This licence was made for a different Homewick server.',
  invalid: 'This licence could not be checked.',
  untrusted_key: 'This licence was not signed by Homewick.',
  unsupported: 'This licence needs a newer version of Homewick.',
};

/** Settings → Licence (admins only): the edition, the trial, adding and keeping a licence, and what Plus adds. */
export function LicenceSection() {
  const q = useLicence();
  if (q.isLoading) return <LoadingBlock />;
  if (q.isError || !q.data) return <ErrorNote message={q.error?.message} onRetry={() => q.refetch()} />;
  const s = q.data;
  if (!s.canManage || !s.admin) {
    return (
      <Notice tone="neutral" title="Admins only">
        Only a family admin can see and change Homewick's licence.
      </Notice>
    );
  }
  if (s.cloud) return <CloudLicence s={s} />;
  return (
    <>
      <StatusPanel s={s} />
      {s.edition !== 'plus' && s.edition !== 'demo' && <GetPlusPanel s={s} />}
      <AddLicencePanel />
      {s.admin.licence && <KeepLicencePanel s={s} />}
      {!s.limits.wallDisplays || s.edition === 'demo' ? null : <PrimaryDisplayPanel s={s} />}
      <Comparison s={s} />
      <HelpPanel />
    </>
  );
}

/* ───────── Homewick Cloud ───────── */

/** A Cloud household: the licence is delivered and renewed by Homewick Cloud, so there is nothing to add or remove here. */
function CloudLicence({ s }: { s: LicenceSummary }) {
  const a = s.admin!;
  const c = s.cloud!;
  const pill =
    c.status === 'active' ? (
      <Pill tone="success" icon={<CircleCheck size={14} />}>
        Active
      </Pill>
    ) : c.status === 'grace' ? (
      <Pill tone="warning" icon={<Clock size={14} />}>
        Renewal late
      </Pill>
    ) : c.status === 'lapsed' ? (
      <Pill tone="neutral">Ended</Pill>
    ) : (
      <Pill tone="neutral">Setting up</Pill>
    );
  return (
    <>
      <SettingsSection title="This household" actions={pill}>
        <Panel>
          <div className="lic-status">
            <span className="lic-status__icon" aria-hidden>
              <Sparkles size={22} />
            </span>
            <div>
              <p className="lic-status__name">{EDITIONS.cloud.name}</p>
              <p className="muted lic-status__line">
                {c.status === 'active' && 'Hosted for you, with every Plus feature. The licence is renewed automatically while the subscription is active.'}
                {c.status === 'grace' && c.graceEndsAt && `The latest renewal has not arrived yet. Every feature keeps working until ${dateText(c.graceEndsAt)}; check your billing details if this continues.`}
                {c.status === 'lapsed' && 'The subscription has ended, so Homewick is on Free. Everything your family added is still here, and every feature returns as soon as the subscription is renewed.'}
                {c.status === 'missing' && 'Homewick Cloud is setting up this household\'s licence. Until it arrives, Homewick works as Free.'}
              </p>
            </div>
          </div>
          <dl className="set-facts">
            {c.expiresAt && (
              <div className="set-facts__row">
                <dt>{c.status === 'active' ? 'Renews by' : 'Period ended'}</dt>
                <dd>{dateText(c.expiresAt)}</dd>
              </div>
            )}
            {c.subscriptionId && (
              <div className="set-facts__row">
                <dt>Subscription</dt>
                <dd className="lic-mono">{c.subscriptionId}</dd>
              </div>
            )}
            <div className="set-facts__row">
              <dt>Installation ID</dt>
              <dd className="lic-mono">{a.installationId}</dd>
            </div>
          </dl>
          <div className="set-buttons">
            <a className="h-btn h-btn--secondary h-btn--md" href={a.portal.account} target="_blank" rel="noopener noreferrer">
              <ExternalLink size={16} aria-hidden /> Manage subscription and billing
            </a>
          </div>
          <p className="lic-help">Payment, invoices, plan changes and cancellation are on your Homewick account. Homewick itself never sees card details.</p>
        </Panel>
        {c.lastFile && !c.lastFile.ok && c.lastFile.problem !== 'missing' && (
          <Notice tone="warning" title="The latest licence from Homewick Cloud was not applied">
            {c.lastFile.message} Your household keeps its current licence. If this does not clear within a day, contact support and quote the installation ID.
          </Notice>
        )}
      </SettingsSection>
      <SettingsSection title="Questions">
        <Panel>
          <dl className="lic-faq">
            <dt>What happens if a payment fails?</dt>
            <dd>Every feature keeps working for a week while the payment is retried. If the subscription ends, Homewick moves to Free and nothing your family added is deleted.</dd>
            <dt>Can I add a Plus licence here?</dt>
            <dd>No. A Cloud household's licence is managed for you. Plus licences are for Homewick on your own server.</dd>
          </dl>
        </Panel>
      </SettingsSection>
    </>
  );
}

/* ───────── Status ───────── */

function StatusPanel({ s }: { s: LicenceSummary }) {
  const a = s.admin!;
  const pill =
    s.edition === 'plus' ? (
      <Pill tone="success" icon={<CircleCheck size={14} />}>
        Plus
      </Pill>
    ) : s.edition === 'trial' ? (
      <Pill tone="accent" icon={<Clock size={14} />}>
        Plus trial
      </Pill>
    ) : s.edition === 'demo' ? (
      <Pill tone="info">Demo</Pill>
    ) : s.edition === 'transition' ? (
      <Pill tone="info">Every feature, for now</Pill>
    ) : (
      <Pill tone="neutral">Free</Pill>
    );
  const name = s.edition === 'plus' ? EDITIONS.plus.name : s.edition === 'trial' ? EDITIONS.trial.name : s.edition === 'free' ? EDITIONS.free.name : s.edition === 'demo' ? 'Demo household' : 'Homewick';
  return (
    <SettingsSection title="This household" actions={pill}>
      <Panel>
        <div className="lic-status">
          <span className="lic-status__icon" aria-hidden>
            {s.edition === 'free' ? <ShieldCheck size={22} /> : <Sparkles size={22} />}
          </span>
          <div>
            <p className="lic-status__name">{name}</p>
            <p className="muted lic-status__line">
              {s.edition === 'plus' && 'Permanent. Every current and future self-hosted feature, with no subscription and no need to be online.'}
              {s.edition === 'trial' && s.trial && `${s.trial.daysLeft === 1 ? '1 day' : `${s.trial.daysLeft} days`} left · ends ${dateText(s.trial.expiresAt)}. Homewick goes back to Free on its own; nothing is deleted.`}
              {s.edition === 'free' && 'Free forever. Everything you add stays yours, on your own server.'}
              {s.edition === 'demo' && 'The demo shows every feature with made-up data. It cannot hold a licence.'}
              {s.edition === 'transition' &&
                (s.transition?.endsAt
                  ? `Households that used Homewick before licensing keep every feature until ${dateText(s.transition.endsAt)}.`
                  : 'Households that used Homewick before licensing keep every feature while the move to licences is arranged. Nothing changes yet.')}
            </p>
          </div>
        </div>
        <dl className="set-facts">
          {a.licence && (
            <>
              <div className="set-facts__row">
                <dt>Licence</dt>
                <dd>{a.licence.edition === 'plus' ? 'Homewick Plus' : 'Plus trial'}</dd>
              </div>
              <div className="set-facts__row">
                <dt>Issued</dt>
                <dd>{dateText(a.licence.issuedAt)}</dd>
              </div>
              <div className="set-facts__row">
                <dt>Licence ID</dt>
                <dd className="lic-mono">{a.licence.licenceId}</dd>
              </div>
            </>
          )}
          <div className="set-facts__row">
            <dt>Installation ID</dt>
            <dd className="lic-mono">{a.installationId}</dd>
          </div>
          {a.householdSince && (
            <div className="set-facts__row">
              <dt>Household set up</dt>
              <dd>{dateText(a.householdSince)}</dd>
            </div>
          )}
        </dl>
        {s.edition === 'transition' && (
          <p className="lic-help">
            This household was using Homewick before licensing, so it qualifies for a free permanent Plus licence. You will be told how to ask for it well before anything changes; quote the installation ID and the date above.
          </p>
        )}
        <p className="lic-help">The installation ID tells the licence portal which server a free trial is for. It is not secret, and Homewick never sends it anywhere by itself.</p>
      </Panel>
      {a.lapsed && (
        <Notice tone="warning" title={a.lapsed.problem === 'expired' ? 'The free trial has ended' : 'The saved licence no longer applies'}>
          {PROBLEM_TEXT[a.lapsed.problem] ?? ''} Homewick is back on Free. Everything you added is still here, and Plus features open again as soon as a Plus licence is added.
        </Notice>
      )}
    </SettingsSection>
  );
}

/**
 * Which files the picker offers. The licence portal serves the file as application/octet-stream, and Android's
 * picker filters by MIME type (it has none for .homewick-license), so inside the Android app any file may be
 * chosen; Homewick checks what it is on import either way.
 */
const licenceFileAccept = (): string | undefined => (isNativeShell() ? undefined : '.homewick-license,text/plain,application/octet-stream');

/* ───────── Trial and Plus ───────── */

function GetPlusPanel({ s }: { s: LicenceSummary }) {
  const a = s.admin!;
  const trialUsed = Boolean(a.lapsed?.edition === 'trial') || s.edition === 'trial';
  return (
    <SettingsSection title="Homewick Plus" description={`${EDITIONS.plus.price}. ${EDITIONS.plus.summary}`}>
      <Panel>
        <ol className="lic-steps">
          <li>Open the licence portal and sign in with your email (a link is sent; no password).</li>
          <li>{trialUsed ? 'Buy Plus there.' : 'Start the free 30-day trial, or buy Plus.'}</li>
          <li>Download the licence file, or copy its text, and add it below.</li>
        </ol>
        <div className="set-buttons">
          {!trialUsed && (
            <a className="h-btn h-btn--primary h-btn--md" href={a.portal.trial} target="_blank" rel="noopener noreferrer">
              <Clock size={18} aria-hidden /> Start a free trial <ExternalLink size={14} aria-hidden />
            </a>
          )}
          <a className={trialUsed ? 'h-btn h-btn--primary h-btn--md' : 'h-btn h-btn--secondary h-btn--md'} href={a.portal.plus} target="_blank" rel="noopener noreferrer">
            <Sparkles size={18} aria-hidden /> Get Plus <ExternalLink size={14} aria-hidden />
          </a>
        </div>
        <p className="lic-help">
          The trial needs no payment details and is for this server only. Payment happens on the licence portal; Homewick itself never sees card details.
        </p>
      </Panel>
    </SettingsSection>
  );
}

/* ───────── Adding a licence ───────── */

function AddLicencePanel() {
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const add = useMutation({
    mutationFn: (licence: string) => api.post<LicenceImportResult>('/api/licence/import', { licence }),
    onSuccess: (r) => {
      qc.setQueryData(LICENCE_KEY, r.summary);
      // Everything that depends on the edition (locks, Ember, displays) reloads.
      qc.invalidateQueries();
      setText('');
      setError(null);
      toast(r.message, 'success');
    },
    onError: (err) => {
      if (err instanceof ApiRequestError && err.status === 400) setError(err.message);
      else toastError(err);
    },
  });
  const fromFile = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > 16_384) {
      setError('That file is too big to be a Homewick licence.');
      return;
    }
    add.mutate(await f.text());
    if (file.current) file.current.value = '';
  };
  return (
    <SettingsSection title="Add a licence" description="A licence file ends in .homewick-license. Adding one never removes the licence already here unless the new one checks out.">
      <Panel>
        <div className="set-buttons">
          <input ref={file} type="file" accept={licenceFileAccept()} className="lic-file" aria-label="Licence file" onChange={(e) => fromFile(e.target.files?.[0])} />
          <Button icon={<FileUp size={18} />} onClick={() => file.current?.click()} loading={add.isPending}>
            Choose a licence file
          </Button>
        </div>
        <Field label="Or paste the licence text" error={error ?? undefined}>
          <TextArea value={text} onChange={(e) => setText(e.target.value)} rows={4} spellCheck={false} autoComplete="off" className="lic-mono" placeholder="eyJhbGciOiJFZERTQSIs…" />
        </Field>
        <div className="set-buttons">
          <Button variant="primary" icon={<KeyRound size={18} />} disabled={!text.trim()} loading={add.isPending} onClick={() => add.mutate(text)}>
            Add licence
          </Button>
        </div>
      </Panel>
    </SettingsSection>
  );
}

/* ───────── Keeping it safe ───────── */

function KeepLicencePanel({ s }: { s: LicenceSummary }) {
  const qc = useQueryClient();
  const remove = useMutation({
    mutationFn: () => api.delete<LicenceSummary>('/api/licence'),
    onSuccess: (summary) => {
      qc.setQueryData(LICENCE_KEY, summary);
      qc.invalidateQueries();
      toast('The licence was removed from this server', 'success');
    },
    onError: toastError,
  });
  // The Android app cannot save downloads, and plain-http servers have no Clipboard API: the text is
  // fetched up front, so copying happens straight from the tap (the fallback copy command needs that).
  const native = isNativeShell();
  const licenceId = s.admin?.licence?.licenceId ?? null;
  const [licenceText, setLicenceText] = useState<string | null>(null);
  useEffect(() => {
    setLicenceText(null);
    if (!licenceId) return;
    let live = true;
    fetch('/api/licence/download', { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.text() : null))
      .then((t) => live && setLicenceText(t?.trim() || null))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [licenceId]);
  const copy = async () => {
    const text = licenceText;
    if (text && (await copyText(text))) toast('Licence text copied. Keep it somewhere safe, like a password manager.', 'success');
    else toast(native ? 'Could not copy the licence text. Try again in a moment.' : 'Could not copy the licence text. Use Download instead.', 'error');
  };
  const ask = async () => {
    const ok = await confirmDialog({
      title: 'Remove the licence from this server?',
      body: 'Do this when moving Plus to another server. Nothing your family added is deleted. Keep a copy of the licence file first; you can also download it again from the licence portal.',
      confirmLabel: 'Remove licence',
      danger: true,
    });
    if (ok) remove.mutate();
  };
  return (
    <SettingsSection title="Keep your licence" description="The licence is also inside every backup, so restoring a backup brings it back.">
      <Panel>
        <div className="set-buttons">
          {!native && (
            <a className="h-btn h-btn--secondary h-btn--md" href="/api/licence/download" download="homewick.homewick-license">
              <Download size={18} aria-hidden /> Download licence file
            </a>
          )}
          <Button icon={<Copy size={18} />} onClick={copy} disabled={!licenceText}>
            Copy licence text
          </Button>
          <a className="h-btn h-btn--ghost h-btn--md" href={s.admin!.portal.recover} target="_blank" rel="noopener noreferrer">
            <LifeBuoy size={18} aria-hidden /> Recover a licence <ExternalLink size={14} aria-hidden />
          </a>
        </div>
        <p className="lic-help">
          <strong>Moving to a new server:</strong> add the same Plus licence file there (or restore a backup). Plus is for one household; remove it from the old server once the new one is set up. Trials stay with the server they were started on.
        </p>
        <div className="set-buttons">
          <Button variant="ghost" onClick={ask} loading={remove.isPending}>
            Remove licence from this server
          </Button>
        </div>
      </Panel>
    </SettingsSection>
  );
}

/* ───────── Wall displays on Free ───────── */

function PrimaryDisplayPanel({ s }: { s: LicenceSummary }) {
  const qc = useQueryClient();
  const links = useQuery({ queryKey: ['settings', 'display-links'], queryFn: () => api.get<DisplayLink[]>('/api/auth/display-links') });
  const choose = useMutation({
    mutationFn: (id: string) => api.put<LicenceSummary>('/api/licence/primary-display', { id }),
    onSuccess: (summary) => {
      qc.setQueryData(LICENCE_KEY, summary);
      toast('Wall display chosen', 'success');
    },
    onError: toastError,
  });
  const list = links.data ?? [];
  if (list.length < 2) return null;
  return (
    <SettingsSection title="Wall displays" description={`Free includes ${s.limits.wallDisplays === 1 ? 'one wall display' : `${s.limits.wallDisplays} wall displays`}. The others are paused, not removed: they come back as they were with Plus.`}>
      <Panel>
        <Field label="The display that stays on">
          <Select value={s.admin!.primaryDisplayId ?? ''} onChange={(e) => choose.mutate(e.target.value)} disabled={choose.isPending}>
            {list.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </Select>
        </Field>
        <p className="lic-help">
          <Tv size={14} aria-hidden /> Paused displays show a short message instead of the household's information.
        </p>
      </Panel>
    </SettingsSection>
  );
}

/* ───────── What Plus adds ───────── */

function Cell({ v }: { v: boolean | string }) {
  if (v === true)
    return (
      <span className="lic-yes">
        <Check size={16} aria-hidden />
        <span className="sr-only">Included</span>
      </span>
    );
  if (v === false)
    return (
      <span className="lic-no">
        <Minus size={16} aria-hidden />
        <span className="sr-only">Not included</span>
      </span>
    );
  return <span>{v}</span>;
}

function Comparison({ s }: { s: LicenceSummary }) {
  const [all, setAll] = useState(false);
  const rows = all ? FEATURE_MATRIX : FEATURE_MATRIX.filter((r) => r.free !== r.plus);
  const groups = new Map<MatrixGroup, MatrixRow[]>();
  for (const r of rows) groups.set(r.group, [...(groups.get(r.group) ?? []), r]);
  return (
    <SettingsSection
      title="Free and Plus"
      description={all ? 'Everything in Homewick, and which edition includes it.' : 'What Plus adds. Everything else is in Free.'}
      actions={
        <Button size="sm" variant="ghost" onClick={() => setAll(!all)}>
          {all ? 'Show what Plus adds' : 'Show everything'}
        </Button>
      }
    >
      <Panel flush>
        <table className="lic-table">
          <thead>
            <tr>
              <th scope="col">Feature</th>
              <th scope="col">Free</th>
              <th scope="col">Plus</th>
            </tr>
          </thead>
          {[...groups].map(([group, list]) => (
            <tbody key={group}>
              <tr className="lic-table__group">
                <th scope="rowgroup" colSpan={3}>
                  {group}
                </th>
              </tr>
              {list.map((r) => (
                <tr key={r.id} className={r.feature && s.features[r.feature] !== 'full' ? 'is-locked' : undefined}>
                  <th scope="row">{r.label}</th>
                  <td>
                    <Cell v={r.free} />
                  </td>
                  <td>
                    <Cell v={r.plus} />
                  </td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </Panel>
      <p className="lic-help">
        {EDITIONS.cloud.name} is available for UK households: Homewick hosted for you, set up automatically, with encrypted
        off-site backups. It costs {EDITIONS.cloud.price}.{' '}
        <a href="https://homewick.app/pricing/#cloud-plan" target="_blank" rel="noopener noreferrer">
          See Homewick Cloud
        </a>
      </p>
    </SettingsSection>
  );
}

function HelpPanel() {
  return (
    <SettingsSection title="Questions">
      <Panel>
        <dl className="lic-faq">
          <dt>Does Homewick need the internet to check the licence?</dt>
          <dd>No. The licence is checked on this server, offline. Homewick never contacts the licence portal by itself.</dd>
          <dt>What happens when a trial ends?</dt>
          <dd>Homewick goes back to Free on its own. Nothing is deleted: Plus records stay visible and can be exported, and they can be changed again with Plus.</dd>
          <dt>Does Plus change who can do what?</dt>
          <dd>No. Children and other family members keep exactly the permissions you have given them.</dd>
        </dl>
      </Panel>
    </SettingsSection>
  );
}
