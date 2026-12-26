/**
 * Settings → Trusted devices (admins). Every phone, tablet, computer and wall display the household has
 * approved, requests waiting for a parent, and what happened recently. Approving, turning down, pairing
 * and removing all need the admin's PIN; the server checks it on every request.
 */
import { useId, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { format, formatDistanceToNowStrict } from 'date-fns';
import { Check, Laptop, Pencil, Plus, ShieldCheck, ShieldOff, Smartphone, Tablet, Trash2, Tv, X } from 'lucide-react';
import { areasForPlace, DEFAULT_DISPLAY_PLACE, DISPLAY_PANELS, planPanels, type ActivityPage, type DisplayLink, type DisplayPlace, type StartPairing, type TrustedDevice, type TrustedDevicesView } from '@homewick/shared';
import { api, readFailed } from '../../lib/api';
import { useMembers, useSettings } from '../../lib/hooks';
import { useLiveStreamOpen } from '../../lib/realtime';
import { claimStartCode } from '../../lib/startSite';
import { Button, EmptyState, Field, IconButton, LoadingBlock, Modal, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { withParentPin } from '../auth/ParentPin';
import { PlusNotice, useLicence } from '../../lib/licence';
import { useModuleEnabled } from '../../shell/areas';
import { PlaceChoice, seenOnDisplay } from './DisplayPlace';
import { SectionSubhead, SettingsSection } from './SettingsSection';
import { ErrorNote, FormGroup, Notice, Panel, Pill, type Tone } from './components';
import './devices.css';
import { pathId } from '../../lib/apiPath';

export const KEY = ['members', 'trusted-devices'] as const;

/** Requests, answers and removals arrive through the live connection; the check is then only for what does not ("Last used", a request that ran out). */
const CHECK_LIVE_MS = 60_000;
export const CHECK_MS = 15_000;

const TYPE_ICON = { phone: Smartphone, app: Smartphone, tablet: Tablet, computer: Laptop, display: Tv } as const;
const STATUS: Record<TrustedDevice['status'], { label: string; tone: Tone }> = {
  approved: { label: 'Trusted', tone: 'success' },
  pending: { label: 'Waiting', tone: 'warning' },
  rejected: { label: 'Turned down', tone: 'neutral' },
  expired: { label: 'Ran out', tone: 'neutral' },
  revoked: { label: 'Removed', tone: 'danger' },
};
const VIA: Record<TrustedDevice['via'], string> = {
  code: 'paired with a code',
  start: 'paired with start.homewick.app',
  'sign-in': 'asked by signing in',
  invite: 'asked with an invite link',
  'display-link': 'asked with an old display link',
  setup: 'used to set up Homewick',
  recovery: 'trusted with a recovery link from the server',
  migrated: 'signed in before trusted devices',
  demo: 'demo visitor',
};

const ago = (iso: string | null) => (iso ? (Date.now() - Date.parse(iso) < 2 * 60_000 ? 'just now' : `${formatDistanceToNowStrict(new Date(iso))} ago`) : null);
/** A rough hint from the connection, for information only: it never approves or refuses anything. */
const where = (n: TrustedDevice['network']) => (n === 'home' ? 'Probably on your home network' : n === 'internet' ? 'Probably from outside your home network' : null);
const WHERE_NOTE = 'A rough guess from the connection. It can be wrong.';

function useInvalidate() {
  const qc = useQueryClient();
  return () => {
    // Covers KEY too: whoever asked may have just chosen their first PIN.
    qc.invalidateQueries({ queryKey: ['members'] });
    qc.invalidateQueries({ queryKey: ['settings', 'display-links'] });
    qc.invalidateQueries({ queryKey: ['activity', 'devices'] });
  };
}

export function TrustedDevicesSection() {
  const live = useLiveStreamOpen();
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<TrustedDevicesView>('/api/security/devices'), refetchInterval: live ? CHECK_LIVE_MS : CHECK_MS });
  const invalidate = useInvalidate();
  const [pairing, setPairing] = useState<'member' | 'display' | null>(null);
  const [renaming, setRenaming] = useState<TrustedDevice | null>(null);
  const members = useMembers();
  const navigate = useNavigate();
  const asker = (d: TrustedDevice) => members.find((m) => m.id === d.requestedBy?.id);
  /** Someone's own link was used on a device that is turned down: whoever opened it may know their PIN. */
  const linkPinAtRisk = (d: TrustedDevice) => d.via === 'invite' && !d.joining && Boolean(asker(d)?.hasPin);

  const decide = useMutation({
    mutationFn: ({ d, approve }: { d: TrustedDevice; approve: boolean }) =>
      withParentPin(
        {
          title: approve ? `Approve ${d.device}?` : `Turn down ${d.device}?`,
          body: approve
            ? d.joining && d.requestedBy
              ? `${d.requestedBy.name} is joining as ${d.joining.role === 'adult' ? 'a grown-up' : 'a child'}. Approve only if you know who this is.`
              : asker(d)?.role === 'admin'
                ? `${asker(d)!.name} asked for it and is an admin, so family settings can be changed on it. Approve only if you recognise it.`
                : `${d.requestedBy ? `${d.requestedBy.name} asked for it. ` : ''}Approve only if you recognise it. It can't change family settings.`
            : d.joining && d.requestedBy
              ? `This also removes ${d.requestedBy.name} from the family.`
              : linkPinAtRisk(d)
                ? `It won’t be able to sign in. Whoever opened ${asker(d)!.name}’s link may know their PIN.`
                : 'It won’t be able to sign in. They can ask again.',
          confirmLabel: approve ? 'Approve' : 'Turn down',
          danger: !approve,
        },
        (parentPin) => api.post(`/api/security/devices/${pathId(d.id)}/${approve ? 'approve' : 'reject'}`, { parentPin }),
      ),
    onSuccess: async (r, { d, approve }) => {
      if (!r) return;
      toast(approve ? 'Device approved' : 'Device turned down', 'success');
      invalidate();
      const who = asker(d);
      if (approve || !who || !linkPinAtRisk(d)) return;
      const open = await confirmDialog({
        title: `Was that ${who.name}?`,
        body: `If not, whoever opened the link may know ${who.name}’s PIN. ${who.role === 'child' && !who.wasGrownUp ? 'Give them a new PIN' : 'Send a PIN reset link'} in Settings → Family.`,
        confirmLabel: 'Open Family',
        cancelLabel: 'Later',
      });
      if (open) navigate('/settings/family');
    },
    onError: (err) => {
      toastError(err);
      invalidate();
    },
  });

  const revoke = useMutation({
    mutationFn: (d: TrustedDevice) =>
      withParentPin(
        {
          title: `Remove ${d.name}?`,
          body: `${d.kind === 'display' ? 'The display goes blank' : 'It is signed out'} and must be approved again. No data is deleted.`,
          confirmLabel: 'Remove',
          danger: true,
        },
        (parentPin) => api.post(`/api/security/devices/${pathId(d.id)}/revoke`, { parentPin }),
      ),
    onSuccess: (r) => {
      if (!r) return;
      toast('Device removed', 'success');
      invalidate();
    },
    onError: toastError,
  });

  const revokeOthers = useMutation({
    mutationFn: () =>
      withParentPin(
        {
          title: 'Remove every other device?',
          body: 'Every other phone, tablet and computer is signed out and must be approved again. Wall displays stay paired.',
          confirmLabel: 'Remove all others',
          danger: true,
        },
        (parentPin) => api.post<{ revoked: number }>('/api/security/devices/revoke-others', { parentPin, includeDisplays: false }),
      ),
    onSuccess: (r) => {
      if (!r) return;
      toast(r.revoked ? `Removed ${r.revoked} device${r.revoked === 1 ? '' : 's'}` : 'There were no other devices', 'success');
      invalidate();
    },
    onError: toastError,
  });

  const devices = q.data?.devices ?? [];
  const trusted = devices.filter((d) => d.status === 'approved');
  const past = devices.filter((d) => d.status !== 'approved');
  const requests = q.data?.requests ?? [];

  return (
    <>
      <SettingsSection
        title="Trusted devices"
        actions={
          <>
            <Button variant="primary" icon={<Plus size={18} />} onClick={() => setPairing('member')}>
              Add a device
            </Button>
            <Button icon={<Tv size={18} />} onClick={() => setPairing('display')}>
              Pair a wall display
            </Button>
          </>
        }
      >
        {q.isLoading ? (
          <LoadingBlock />
        ) : readFailed(q) ? (
          <ErrorNote message={q.error?.message} onRetry={() => q.refetch()} />
        ) : (
          <>
            {requests.length > 0 && (
              <Panel>
                <SectionSubhead className="set-devices__head">Waiting for you</SectionSubhead>
                <ul className="set-rows">
                  {requests.map((d) => (
                    <RequestRow key={d.id} d={d} busy={decide.isPending} onApprove={() => decide.mutate({ d, approve: true })} onReject={() => decide.mutate({ d, approve: false })} />
                  ))}
                </ul>
              </Panel>
            )}
            <Panel>
              {trusted.length === 0 ? (
                <EmptyState icon={<ShieldCheck size={28} />} title="No trusted devices" />
              ) : (
                <ul className="set-rows">
                  {trusted.map((d) => (
                    <DeviceRow key={d.id} d={d} busy={revoke.isPending} onRename={() => setRenaming(d)} onRemove={() => revoke.mutate(d)} />
                  ))}
                </ul>
              )}
            </Panel>
            {trusted.filter((d) => !d.current && d.kind !== 'display').length > 0 && (
              <div className="set-devices__danger">
                <Button icon={<ShieldOff size={18} />} loading={revokeOthers.isPending} onClick={() => revokeOthers.mutate()}>
                  Remove all other devices
                </Button>
              </div>
            )}
            {past.length > 0 && (
              <Panel>
                <SectionSubhead className="set-devices__head">Turned down or removed (last 30 days)</SectionSubhead>
                <ul className="set-rows">
                  {past.map((d) => (
                    <DeviceRow key={d.id} d={d} />
                  ))}
                </ul>
              </Panel>
            )}
          </>
        )}
      </SettingsSection>
      <RecentActivity />
      {pairing && <PairDialog kind={pairing} onClose={() => setPairing(null)} />}
      {renaming && <RenameDialog d={renaming} onClose={() => setRenaming(null)} />}
    </>
  );
}

function DeviceIcon({ d }: { d: TrustedDevice }) {
  const Icon = TYPE_ICON[d.type] ?? Smartphone;
  return (
    <span className="set-row__icon" aria-hidden>
      <Icon size={20} />
    </span>
  );
}

export function RequestRow({ d, busy, onApprove, onReject }: { d: TrustedDevice; busy: boolean; onApprove: () => void; onReject: () => void }) {
  const device = d.kind === 'display' ? 'A wall display' : d.device;
  // The person first, where there is one; the device always shows too, as a name alone does not say what is asking.
  const person = d.requestedBy && (d.joining ? `${d.requestedBy.name} wants to join as ${d.joining.role === 'adult' ? 'a grown-up' : 'a child'}` : `New device for ${d.requestedBy.name}`);
  return (
    <li className="set-row set-row--stack">
      <DeviceIcon d={d} />
      <div className="set-row__main">
        <div className="set-row__title">
          <span>{person ?? device}</span>
          <Pill tone="warning">Waiting</Pill>
        </div>
        <div className="set-row__meta">
          {person && <span className="set-meta">{device}</span>}
          <span className="set-meta">Asked {format(new Date(d.requestedAt), "d MMM 'at' HH:mm")}</span>
          {where(d.network) && (
            <span className="set-meta" title={WHERE_NOTE}>
              {where(d.network)}
            </span>
          )}
          <span className="set-meta">{VIA[d.via]}</span>
          {d.expiresAt && <span className="set-meta">Runs out in {formatDistanceToNowStrict(new Date(d.expiresAt))}</span>}
        </div>
      </div>
      <div className="set-row__actions">
        <Button size="sm" icon={<X size={16} />} disabled={busy} onClick={onReject}>
          Turn down
        </Button>
        <Button size="sm" variant="primary" icon={<Check size={16} />} disabled={busy} onClick={onApprove}>
          Approve
        </Button>
      </div>
    </li>
  );
}

function DeviceRow({ d, busy, onRename, onRemove }: { d: TrustedDevice; busy?: boolean; onRename?: () => void; onRemove?: () => void }) {
  const status = STATUS[d.status];
  return (
    <li className="set-row">
      <DeviceIcon d={d} />
      <div className="set-row__main">
        <div className="set-row__title">
          <span>{d.name}</span>
          {d.current && <Pill tone="info">This device</Pill>}
          {d.status !== 'approved' && <Pill tone={status.tone}>{status.label}</Pill>}
        </div>
        <div className="set-row__meta">
          {d.name !== d.device && <span className="set-meta">{d.device}</span>}
          {d.status === 'approved' && !d.requestedBy && (d.via === 'sign-in' || d.via === 'invite') && <span className="set-meta">Asked for by someone no longer in the family</span>}
          {d.status === 'approved' && d.approvedAt && (
            <span className="set-meta">
              Approved {format(new Date(d.approvedAt), 'd MMM yyyy')}
              {d.decidedBy || d.setUpByName ? ` by ${d.decidedBy?.name ?? d.setUpByName}` : ''} ({VIA[d.via]})
            </span>
          )}
          {d.status !== 'approved' && d.decidedAt && (
            <span className="set-meta">
              {status.label} {format(new Date(d.decidedAt), 'd MMM')}
              {d.decidedBy ? ` by ${d.decidedBy.name}` : ''}
            </span>
          )}
          {d.status === 'approved' && d.via === 'migrated' && d.expiresAt && (
            <span className="set-meta">
              {d.decidedBy
                ? `Approved: trusted once it is next opened, before ${format(new Date(d.expiresAt), 'd MMM')}`
                : `Kept until ${format(new Date(d.expiresAt), 'd MMM')} unless an admin confirms their PIN on it`}
            </span>
          )}
          {d.lastActiveAt && d.status === 'approved' && <span className="set-meta">Last used {ago(d.lastActiveAt)}</span>}
          {d.signedIn.length > 0 && <span className="set-meta">Signed in: {d.signedIn.map((m) => m.name).join(', ')}</span>}
        </div>
      </div>
      {(onRename || onRemove) && (
        <div className="set-row__actions">
          {onRename && (
            <IconButton label={`Rename ${d.name}`} onClick={onRename}>
              <Pencil size={18} />
            </IconButton>
          )}
          {onRemove && !d.current && (
            <IconButton label={`Remove ${d.name}`} disabled={busy} onClick={onRemove}>
              <Trash2 size={18} />
            </IconButton>
          )}
        </div>
      )}
    </li>
  );
}

function RenameDialog({ d, onClose }: { d: TrustedDevice; onClose: () => void }) {
  const formId = useId();
  const invalidate = useInvalidate();
  const [name, setName] = useState(d.name);
  const save = useMutation({
    mutationFn: () => api.patch<TrustedDevice>(`/api/security/devices/${pathId(d.id)}`, { name: name.trim() }),
    onSuccess: () => {
      invalidate();
      onClose();
    },
    onError: toastError,
  });
  return (
    <Modal
      open
      onClose={onClose}
      title="Rename device"
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="primary" loading={save.isPending} disabled={!name.trim()}>
            Save
          </Button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) save.mutate();
        }}
      >
        <Field label="Name">
          <TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoFocus />
        </Field>
      </form>
    </Modal>
  );
}

/**
 * A parent types in the code a new device is showing. For a wall display it also gets display settings:
 * new ones called `name`, for the `place` it is in, or an existing display's (`displayLink`, or the one chosen
 * here when a new one would be over the edition's limit), which are kept as they are.
 */
export function PairDialog({ kind, displayLink: given, onClose }: { kind: 'member' | 'display'; displayLink?: DisplayLink; onClose: () => void }) {
  const formId = useId();
  const invalidate = useInvalidate();
  const [code, setCode] = useState('');
  const [name, setName] = useState(given?.name ?? '');
  const [place, setPlace] = useState<DisplayPlace>(DEFAULT_DISPLAY_PLACE);
  const [replacing, setReplacing] = useState<DisplayLink | null>(null);
  const displayLink = given ?? replacing;
  const enabled = useModuleEnabled();
  const clean = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const display = kind === 'display';
  // A new wall display (not a screen for existing display settings) counts towards the edition's limit.
  const licence = useLicence();
  const limit = display && !displayLink ? (licence.data?.limits.wallDisplays ?? null) : null;
  const links = useQuery({ queryKey: ['settings', 'display-links'], queryFn: () => api.get<DisplayLink[]>('/api/auth/display-links'), enabled: limit !== null });
  const atLimit = limit !== null && (links.data?.length ?? 0) >= limit;
  // Offer only the display that stays on with this edition: a screen paired to any other would be paused.
  const primaryId = licence.data?.admin?.primaryDisplayId;
  const kept = links.data?.find((l) => l.id === primaryId) ?? links.data?.[0];

  // A new display shows the household default, with its times of day.
  const plan = useSettings()?.display.layout;
  const areas = displayLink ? (displayLink.areas ?? displayLink.config?.areas ?? null) : areasForPlace(place, plan ? planPanels(plan) : DISPLAY_PANELS);

  const pair = useMutation({
    mutationFn: () =>
      withParentPin(
        {
          title: display ? 'Pair this wall display?' : 'Approve this device?',
          body: display ? `Anyone near it can see: ${seenOnDisplay(areas, enabled)}. It never shows money or people’s medicines.` : 'It gets no admin permissions.',
          confirmLabel: display ? 'Pair' : 'Approve',
        },
        async (parentPin) => {
          const r = await api.post<TrustedDevice | StartPairing>('/api/security/devices/pair', {
            code: clean,
            parentPin,
            kind,
            ...(name.trim() ? { name: name.trim() } : {}),
            ...(displayLink ? { displayLinkId: displayLink.id } : display ? { place } : {}),
          });
          // Homewick Cloud: a code from start.homewick.app. Hand the display its ticket there.
          if ('start' in r) {
            await claimStartCode(clean, r);
            return { name: name.trim() || displayLink?.name || 'The display', start: true };
          }
          return { name: r.name, start: false };
        },
      ),
    onSuccess: (r) => {
      if (!r) return;
      if (r.start) toast(`${r.name} will open in a few seconds`, 'success');
      else toast(display ? `${r.name} is paired` : `${r.name} is now trusted`, 'success');
      invalidate();
      onClose();
    },
    onError: toastError,
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (clean.length === 8) pair.mutate();
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={display ? (displayLink ? `Pair a screen as “${displayLink.name}”` : 'Pair a wall display') : 'Add a device'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          {!atLimit && (
            <Button type="submit" form={formId} variant="primary" loading={pair.isPending} disabled={clean.length !== 8 || (display && !displayLink && !name.trim())}>
              Continue
            </Button>
          )}
        </>
      }
    >
      {atLimit ? (
        <div className="set-form">
          {kept && (
            <>
              <Notice tone="info" title="Replacing a screen is free">
                The new screen takes on the name and set-up of “{kept.name}”. You don’t need Plus.
              </Notice>
              <Button
                variant="primary"
                block
                onClick={() => {
                  setName(kept.name);
                  setReplacing(kept);
                }}
              >
                Pair a replacement
              </Button>
            </>
          )}
          <PlusNotice feature="displays.multiple">Free includes one wall display. Plus allows more.</PlusNotice>
        </div>
      ) : (
      <form id={formId} className="set-form" onSubmit={submit} noValidate>
        <p className="muted">
          {display && licence.data?.cloud
            ? 'On the screen, open start.homewick.app, or open this household’s address and choose “Set up as a wall display”.'
            : `On the ${display ? 'screen' : 'device'}, choose “${display ? 'Set up as a wall display' : 'Show a code for a family admin'}”.`}
        </p>
        <Field label="Code">
          <TextInput value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={12} placeholder="ABCD-EFGH" autoFocus />
        </Field>
        {!displayLink && (
          <Field label={display ? 'What should we call it?' : 'Name (optional)'}>
            <TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder={display ? 'Kitchen display' : 'Maya’s tablet'} />
          </Field>
        )}
        {display && !displayLink && (
          <FormGroup label="Where is this screen?" hint="You can change this later in Settings → Wall display.">
            <PlaceChoice value={place} onChange={setPlace} />
          </FormGroup>
        )}
        <Notice tone="info">Only enter a code from a device you can see. Codes work once, for ten minutes.</Notice>
      </form>
      )}
    </Modal>
  );
}

function RecentActivity() {
  const q = useQuery({
    queryKey: ['activity', 'devices'],
    queryFn: () => api.get<ActivityPage>('/api/activity?module=auth&limit=50'),
    staleTime: 30_000,
  });
  const entries = (q.data?.entries ?? []).filter((e) => e.recordType === 'device').slice(0, 12);
  return (
    <SettingsSection title="Recent device activity">
      <Panel>
        {q.isLoading ? (
          <LoadingBlock />
        ) : q.isError && !q.data ? (
          <ErrorNote message={q.error instanceof Error ? q.error.message : undefined} onRetry={() => q.refetch()} />
        ) : entries.length === 0 ? (
          <p className="muted">Nothing yet.</p>
        ) : (
          <ul className="set-activity">
            {entries.map((e) => (
              <li key={e.id}>
                <span>{e.summary}</span>
                <time className="muted" dateTime={e.at}>
                  {format(new Date(e.at), "d MMM 'at' HH:mm")}
                </time>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </SettingsSection>
  );
}
