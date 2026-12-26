/**
 * Signed-in devices. Settings → Devices (admins): everyone's phones, browsers and wall displays, any of
 * which can be signed out. Settings → Me (`mine`): just your own, with "sign out the others".
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDistanceToNowStrict, format } from 'date-fns';
import { useNavigate } from 'react-router-dom';
import { Globe, LogOut, Monitor, Smartphone, Tv } from 'lucide-react';
import type { DeviceSession, Member } from '@homewick/shared';
import { api, apiRequest, readFailed } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useMembers } from '../../lib/hooks';
import { Avatar, Button, EmptyState, IconButton, LoadingBlock, confirmDialog, toast, toastError } from '../../ui';
import { withParentPinIfAsked } from '../auth/ParentPin';
import { ForgetChoice } from './ForgetChoice';
import { SectionSubhead, SettingsSection } from './SettingsSection';
import { ErrorNote, formatList, Panel, Pill } from './components';
import { useSignOutWarning } from './signOutWarning';
import './devices.css';
import { pathId } from '../../lib/apiPath';

const ICON = { phone: Smartphone, app: Smartphone, browser: Monitor, display: Tv } as const;

function when(iso: string): string {
  const d = new Date(iso);
  if (Date.now() - d.getTime() < 2 * 60_000) return 'just now';
  return `${formatDistanceToNowStrict(d)} ago`;
}

function DeviceRow({ d, owner, onSignOut, busy }: { d: DeviceSession; owner: Member | undefined; onSignOut: () => void; busy: boolean }) {
  const Icon = ICON[d.kind] ?? Globe;
  const name = d.kind === 'display' ? (d.displayName ?? 'Wall display') : d.device;
  return (
    <li className="set-row">
      <span className="set-row__icon" aria-hidden>
        <Icon size={20} />
      </span>
      <div className="set-row__main">
        <div className="set-row__title">
          <span>{name}</span>
          {d.current && <Pill tone="info">This device</Pill>}
        </div>
        <div className="set-row__meta">
          {owner && (
            <span className="set-meta">
              <Avatar member={owner} size={18} /> {owner.name}
            </span>
          )}
          {d.kind === 'display' && <span className="set-meta">{d.device}</span>}
          <span className="set-meta">Last used {when(d.lastSeenAt)}</span>
          <span className="set-meta">Signed in {format(new Date(d.signedInAt), 'd MMM yyyy')}</span>
        </div>
      </div>
      <div className="set-row__actions">
        <IconButton label={d.current ? 'Sign out this device' : `Sign out ${name}`} onClick={onSignOut} disabled={busy}>
          <LogOut size={20} />
        </IconButton>
      </div>
    </li>
  );
}

export function DevicesSection({ mine = false }: { mine?: boolean }) {
  const { me, isAdmin, logout } = useAuth();
  const navigate = useNavigate();
  const warning = useSignOutWarning();
  const qc = useQueryClient();
  const members = useMembers();
  const byId = new Map(members.map((m) => [m.id, m]));
  // Keyed by the members topic: signing a device out publishes it.
  const q = useQuery({ queryKey: ['members', 'devices'], queryFn: () => api.get<DeviceSession[]>('/api/auth/devices'), staleTime: 30_000 });
  const all = q.data ?? [];
  const list = mine ? all.filter((d) => d.memberId === me?.id) : all;
  const others = list.filter((d) => !d.current && d.memberId === me?.id);

  const signOut = useMutation({
    mutationFn: async ({ d, forget }: { d: DeviceSession; forget: boolean }) => {
      // This device is signed out the ordinary way, so what was kept here for this person goes with it.
      if (d.current) return logout({ forget });
      // The server asks for an admin's PIN when the device forgotten is not one only they have used.
      return withParentPinIfAsked({ title: 'Forget this device?', confirmLabel: 'Sign out', danger: true }, (parentPin) => apiRequest('DELETE', `/api/auth/devices/${pathId(d.id)}`, { forget, parentPin }));
    },
    onSuccess: (done, { d }) => {
      if (d.current || done === null) return;
      toast('Signed out', 'success');
      qc.invalidateQueries({ queryKey: ['members', 'devices'] });
    },
    onError: toastError,
  });
  const signOutOthers = useMutation({
    mutationFn: (forget: boolean) => api.post<{ signedOut: number; stillTrusted?: string[] }>('/api/auth/devices/sign-out-others', { forget }),
    onSuccess: async (r) => {
      toast(r.signedOut ? `Signed out ${r.signedOut} other device${r.signedOut === 1 ? '' : 's'}` : 'No other devices to sign out', 'success');
      qc.invalidateQueries({ queryKey: ['members', 'devices'] });
      if (!r.stillTrusted?.length) return;
      // The devices that stay trusted are named.
      const open = await confirmDialog({
        title: 'Still trusted',
        body: `Still trusted: ${formatList(r.stillTrusted)}. A child with no PIN can still sign in on a trusted device. If one is lost or no longer yours, ${isAdmin ? 'remove it in Trusted devices.' : 'ask a family admin to remove it in Trusted devices.'}`,
        confirmLabel: isAdmin ? 'Open Trusted devices' : 'OK',
        cancelLabel: isAdmin ? 'Later' : 'Close',
      });
      if (open && isAdmin) navigate('/settings/devices');
    },
    onError: toastError,
  });

  async function ask(d: DeviceSession) {
    const owner = d.memberId ? byId.get(d.memberId) : undefined;
    const what = d.kind === 'display' ? `the wall display "${d.displayName ?? 'Wall display'}"` : d.current ? 'this device' : `${owner && owner.id !== me?.id ? `${owner.name}'s ` : ''}${d.device}`;
    // A device others use too is an admin's to forget, unless it is the one in your hand.
    const canForget = d.kind !== 'display' && (d.current || d.onlyTheirs || isAdmin);
    const choice = { forget: !d.current && canForget && Boolean(d.onlyTheirs) };
    const text =
      d.kind === 'display'
        ? 'It restarts. To remove it, use Trusted devices.'
        : d.current
          ? (warning ?? "You'll go back to the sign-in screen.")
          : canForget
            ? 'It will go back to the sign-in screen.'
            : 'It will go back to the sign-in screen. Others use it too, so it stays trusted. If it is lost, ask a family admin to remove it in Trusted devices.';
    const ok = await confirmDialog({
      title: `Sign out ${what}?`,
      body: canForget ? (
        <>
          {text}
          <ForgetChoice choice={choice} />
        </>
      ) : (
        text
      ),
      confirmLabel: 'Sign out',
      danger: !d.current,
    });
    if (ok) signOut.mutate({ d, forget: choice.forget });
  }

  // Admins: group by person, displays last.
  const groups: { key: string; title: string; items: DeviceSession[] }[] = [];
  if (!mine) {
    for (const m of members) {
      const items = list.filter((d) => d.memberId === m.id);
      if (items.length) groups.push({ key: m.id, title: m.name, items });
    }
    const displays = list.filter((d) => d.kind === 'display');
    if (displays.length) groups.push({ key: 'displays', title: 'Wall displays', items: displays });
  }

  return (
    <SettingsSection
      title={mine ? 'Your devices' : 'Signed-in devices'}
      description={mine ? 'Lost one? Sign it out here and forget it.' : undefined}
      actions={
        mine && others.length > 0 ? (
          <Button
            icon={<LogOut size={18} />}
            loading={signOutOthers.isPending}
            onClick={async () => {
              const choice = { forget: true };
              const body = (
                <>
                  They will go back to the sign-in screen.
                  <ForgetChoice choice={choice} label="Forget them too" hint="For phones that are lost, sold or handed on. Ones only you have used will need approving again. The rest stay trusted." />
                </>
              );
              const ok = await confirmDialog({ title: 'Sign out your other devices?', body, confirmLabel: 'Sign out others' });
              if (ok) signOutOthers.mutate(choice.forget);
            }}
          >
            Sign out others
          </Button>
        ) : undefined
      }
    >
      <Panel>
        {q.isLoading ? (
          <LoadingBlock />
        ) : readFailed(q) ? (
          <ErrorNote message={q.error instanceof Error ? q.error.message : undefined} onRetry={() => q.refetch()} />
        ) : list.length === 0 ? (
          <EmptyState icon={<Smartphone size={28} />} title="No devices" />
        ) : mine || !isAdmin ? (
          <ul className="set-rows">
            {list.map((d) => (
              <DeviceRow key={d.id} d={d} owner={undefined} onSignOut={() => ask(d)} busy={signOut.isPending} />
            ))}
          </ul>
        ) : (
          <div className="set-devices">
            {groups.map((g) => (
              <div key={g.key} className="set-devices__group">
                <SectionSubhead className="set-devices__head">{g.title}</SectionSubhead>
                <ul className="set-rows">
                  {g.items.map((d) => (
                    <DeviceRow key={d.id} d={d} owner={undefined} onSignOut={() => ask(d)} busy={signOut.isPending} />
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </Panel>
    </SettingsSection>
  );
}
