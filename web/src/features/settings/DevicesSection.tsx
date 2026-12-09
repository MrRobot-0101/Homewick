/**
 * Signed-in devices. Settings → Devices (admins): everyone's phones, browsers and wall displays, any of
 * which can be signed out. Settings → Me (`mine`): just your own, with "sign out the others".
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDistanceToNowStrict, format } from 'date-fns';
import { Globe, LogOut, Monitor, Smartphone, Tv } from 'lucide-react';
import type { DeviceSession, Member } from '@hearth/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useMembers } from '../../lib/hooks';
import { Avatar, Button, EmptyState, IconButton, LoadingBlock, confirmDialog, toast, toastError } from '../../ui';
import { SettingsSection } from './SettingsSection';
import { ErrorNote, Panel, Pill } from './components';
import './devices.css';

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
  const qc = useQueryClient();
  const members = useMembers();
  const byId = new Map(members.map((m) => [m.id, m]));
  // Keyed by the members topic: signing a device out publishes it.
  const q = useQuery({ queryKey: ['members', 'devices'], queryFn: () => api.get<DeviceSession[]>('/api/auth/devices'), staleTime: 30_000 });
  const all = q.data ?? [];
  const list = mine ? all.filter((d) => d.memberId === me?.id) : all;
  const others = list.filter((d) => !d.current && d.memberId === me?.id);

  const signOut = useMutation({
    mutationFn: (d: DeviceSession) => api.delete(`/api/auth/devices/${d.id}`),
    onSuccess: async (_r, d) => {
      if (d.current) {
        await logout();
        return;
      }
      toast('Signed out', 'success');
      qc.invalidateQueries({ queryKey: ['members', 'devices'] });
    },
    onError: toastError,
  });
  const signOutOthers = useMutation({
    mutationFn: () => api.post<{ signedOut: number }>('/api/auth/devices/sign-out-others'),
    onSuccess: (r) => {
      toast(r.signedOut ? `Signed out ${r.signedOut} other device${r.signedOut === 1 ? '' : 's'}` : 'No other devices to sign out', 'success');
      qc.invalidateQueries({ queryKey: ['members', 'devices'] });
    },
    onError: toastError,
  });

  async function ask(d: DeviceSession) {
    const owner = d.memberId ? byId.get(d.memberId) : undefined;
    const what = d.kind === 'display' ? `the wall display "${d.displayName ?? 'Wall display'}"` : d.current ? 'this device' : `${owner && owner.id !== me?.id ? `${owner.name}'s ` : ''}${d.device}`;
    const ok = await confirmDialog({
      title: `Sign out ${what}?`,
      body:
        d.kind === 'display'
          ? 'It restarts its display straight away. To stop a screen showing Homewick for good, remove it under Trusted devices.'
          : d.current
            ? "You'll go back to the sign-in screen."
            : 'It goes back to the sign-in screen, and needs a PIN to sign in again.',
      confirmLabel: 'Sign out',
      danger: !d.current,
    });
    if (ok) signOut.mutate(d);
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
      description={
        mine
          ? 'Phones and browsers signed in as you. Lost one? Sign it out here.'
          : 'Every phone, browser and wall display signed in to Homewick. Signing one out sends it back to the sign-in screen.'
      }
      actions={
        mine && others.length > 0 ? (
          <Button
            icon={<LogOut size={18} />}
            loading={signOutOthers.isPending}
            onClick={async () => {
              const ok = await confirmDialog({ title: 'Sign out your other devices?', body: 'Every other phone and browser signed in as you will need your PIN again.', confirmLabel: 'Sign out others' });
              if (ok) signOutOthers.mutate();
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
        ) : q.isError ? (
          <ErrorNote message={q.error instanceof Error ? q.error.message : undefined} onRetry={() => q.refetch()} />
        ) : list.length === 0 ? (
          <EmptyState icon={<Smartphone size={28} />} title="No devices" body="Nothing is signed in right now." />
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
                <h3 className="set-devices__head">{g.title}</h3>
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
