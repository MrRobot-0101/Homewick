/**
 * Adding a grown-up, from their name to Homewick on their phone, without leaving the screen: name them, show or
 * send their link, see when their phone asks, and approve it here. Built on the same invites, PIN prompts and
 * trusted-device requests as the rest of Settings: nothing here lets a device in by itself.
 */
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { Check, Smartphone } from 'lucide-react';
import type { ID, Invite, Member, PinResetLink, TrustedDevice, TrustedDevicesView } from '@homewick/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useTimeFormatter } from '../../lib/hooks';
import { useLiveStreamOpen } from '../../lib/realtime';
import { Button, Field, LoadingBlock, Modal, Spinner, SWATCHES, TextInput, toast, toastError } from '../../ui';
import { AVATAR_OPTIONS } from '../auth/AuthPages';
import { withParentPin } from '../auth/ParentPin';
import { ErrorNote, LinkHandover, Notice, Panel } from './components';
import { joinStart, joinStep, newRequest, requestsFor, type JoinStart, type JoinStep } from './joining';
import { CHECK_MS, KEY as DEVICES_KEY, RequestRow } from './TrustedDevicesSection';
import { pathId } from '../../lib/apiPath';

/** An avatar and a colour nobody else is using, for someone new. */
export function unusedLook(members: Member[]): { avatar: string; color: string } {
  const avatars = new Set(members.map((m) => m.avatar));
  const colors = new Set(members.map((m) => m.color.toLowerCase()));
  return {
    avatar: AVATAR_OPTIONS.find((a) => !avatars.has(a)) ?? AVATAR_OPTIONS[0],
    color: SWATCHES.find((c) => !colors.has(c.toLowerCase())) ?? SWATCHES[0],
  };
}

/* ───────── Add a grown-up ───────── */

/** Only their name: they choose their own PIN, and can change their picture and colour later. */
export function AddGrownUpDialog({ members, onClose, onLink }: { members: Member[]; onClose: () => void; /** Go on to their link, with the PIN just typed. */ onLink: (m: Member, parentPin?: string) => void }) {
  const qc = useQueryClient();
  const formId = useId();
  const [name, setName] = useState('');
  const [tried, setTried] = useState(false);
  const typedPin = useRef<string | undefined>(undefined);
  const clean = name.trim();
  // Adding someone twice is easy when their first link was never used.
  const already = members.find((m) => m.role !== 'child' && m.name.trim().toLowerCase() === clean.toLowerCase());

  const add = useMutation({
    mutationFn: () =>
      withParentPin({ title: `Add ${clean} to the family?`, body: 'Their phone is approved separately.', confirmLabel: 'Add' }, (parentPin) => {
        typedPin.current = parentPin;
        return api.post<Member>('/api/members', { name: clean, role: 'adult', ...unusedLook(members), parentPin });
      }),
    onSuccess: (saved) => {
      if (!saved) return;
      qc.invalidateQueries({ queryKey: ['members'] });
      onLink(saved, typedPin.current);
    },
    onError: toastError,
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    if (clean) add.mutate();
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Add a grown-up"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={add.isPending}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="primary" loading={add.isPending}>
            Add and show their link
          </Button>
        </>
      }
    >
      <form id={formId} className="set-form" onSubmit={submit} noValidate>
        <Field label="Their name" error={tried && !clean ? 'Please enter a name.' : null}>
          <TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoFocus autoComplete="off" />
        </Field>
        {already && (
          <Notice tone="warning" title={`${already.name} is already in the family`}>
            <span className="set-join__already">
              No need to add them again.
              <Button size="sm" icon={<Smartphone size={16} />} onClick={() => onLink(already)}>
                Sign {already.name} in on a phone
              </Button>
            </span>
          </Notice>
        )}
        <p className="muted">They choose their own PIN on their phone. They can do everything except change people and admin settings.</p>
      </form>
    </Modal>
  );
}

/* ───────── Sign someone in on a phone ───────── */

type Link = { url: string; expiresAt: string };
/** `first`: made as the screen opens. `asked`: by hand, because that did not work out. `another`: the one shown was used. */
type Making = 'first' | 'asked' | 'another';

/** One person's link, and what becomes of it. `parentPin`: the PIN just typed to add them, used again for their link. */
export function PhoneLinkDialog({ member, parentPin, onClose }: { member: Member; parentPin?: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [link, setLink] = useState<Link | null>(null);
  // Before this link: `member` follows the family list, which changes as soon as they choose a PIN.
  const [hadPin] = useState(member.hasPin);
  const [joined, setJoined] = useState(false);

  const make = useMutation({
    mutationFn: async (making: Making): Promise<Link | null> => {
      // They had no PIN, and a spent link gave them one. If the wrong person opened it, that PIN is not theirs, so
      // the next link has them choose a new one. The server is asked: the list here is out of date without the live stream.
      const list = making === 'another' && !hadPin ? await qc.fetchQuery({ queryKey: ['members'], queryFn: () => api.get<Member[]>('/api/members'), staleTime: 0 }) : [];
      if (list.some((m) => m.id === member.id && m.hasPin)) {
        return withParentPin({ title: `Make a new link for ${member.name}?`, body: 'They choose a new PIN with it.', confirmLabel: 'Make the link' }, (pin) => api.post<PinResetLink>(`/api/members/${pathId(member.id)}/reset-pin`, { parentPin: pin }));
      }
      const send = (pin: string) => api.post<Invite>('/api/auth/invites', { memberId: member.id, parentPin: pin });
      const ask = () => withParentPin({ title: 'Make an invite link?', confirmLabel: 'Make the link' }, send);
      // The server checks the PIN again.
      return making === 'first' && parentPin ? send(parentPin).catch(ask) : ask();
    },
    onSuccess: (r) => r && setLink(r),
    onError: toastError,
  });

  // There is nothing to choose, so make their link straight away.
  const { mutate } = make;
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    mutate('first');
  }, [mutate]);

  return (
    <Modal
      open
      onClose={onClose}
      title={joined ? `${member.name} is in` : `Sign ${member.name} in`}
      footer={
        <Button variant={joined || !link ? 'primary' : 'secondary'} onClick={onClose}>
          {joined ? 'Done' : 'Close'}
        </Button>
      }
    >
      {link ? (
        <JoinProgress key={link.url} member={member} choosesPin={!hadPin && member.role !== 'child'} link={link} onJoined={setJoined} onNewLink={() => mutate('another')} making={make.isPending} />
      ) : make.isPending ? (
        <LoadingBlock label="Making the link…" />
      ) : make.isError ? (
        <ErrorNote message={make.error instanceof Error ? make.error.message : undefined} onRetry={() => mutate('asked')} />
      ) : (
        <>
          <p>{member.name} needs a link to sign in on their phone.</p>
          <Button variant="primary" icon={<Smartphone size={18} />} onClick={() => mutate('asked')}>
            Make the link
          </Button>
        </>
      )}
    </Modal>
  );
}

const STATUS_LINE: Record<JoinStep['is'], (name: string) => string> = {
  waiting: (name) => `Waiting for ${name} to open the link…`,
  asking: (name) => `${name} is waiting for you to approve this device.`,
  opening: (name) => `Approved. Homewick is opening for ${name}…`,
  joined: (name) => `${name} is signed in and using Homewick.`,
  refused: (name) => `That device was turned down. ${name} is still in the family, but is not signed in on it.`,
  gone: () => 'That request is no longer waiting. It ran out, was cancelled, or was answered by someone else.',
};

function JoinProgress({ member, choosesPin, link, onJoined, onNewLink, making }: { member: Member; choosesPin: boolean; link: Link; onJoined: (yes: boolean) => void; onNewLink: () => void; making: boolean }) {
  const { status } = useAuth();
  const fmtTime = useTimeFormatter();
  const qc = useQueryClient();
  const [made] = useState(() => Date.now());
  const [start, setStart] = useState<JoinStart | null>(null);
  const [seen, setSeen] = useState<ID | null>(null);
  const [approved, setApproved] = useState<ID[]>([]);

  // The live stream says when a device asks, is answered and arrives. Without it, this screen asks every few seconds. It
  // goes on asking now and then with it too: a proxy can let the stream open and still hold back what it says.
  const live = useLiveStreamOpen();
  const q = useQuery({ queryKey: DEVICES_KEY, queryFn: () => api.get<TrustedDevicesView>('/api/security/devices'), staleTime: 0, refetchOnMount: 'always', refetchInterval: live ? CHECK_MS : 4000 });
  // An answer kept from before the link was made would count devices from before it as new.
  const view = q.data && q.dataUpdatedAt >= made ? q.data : null;
  if (view && !start) setStart(joinStart(view, member.id));
  const asking = view && start ? newRequest(view, start, member.id)?.id : undefined;
  if (asking && asking !== seen) setSeen(asking);

  const step: JoinStep = view && start ? joinStep(view, start, member.id, seen, approved) : { is: 'waiting' };
  const joined = step.is === 'joined';
  useEffect(() => onJoined(joined), [joined, onJoined]);

  const decide = useMutation({
    mutationFn: ({ d, approve }: { d: TrustedDevice; approve: boolean }) =>
      withParentPin(
        {
          title: approve ? `Approve ${d.device}?` : `Turn down ${d.device}?`,
          body: approve ? `Approve only if this is ${member.name}’s own phone, tablet or computer.` : 'It won’t be able to sign in.',
          confirmLabel: approve ? 'Approve' : 'Turn down',
          danger: !approve,
        },
        async (parentPin) => {
          await api.post(`/api/security/devices/${pathId(d.id)}/${approve ? 'approve' : 'reject'}`, { parentPin });
          if (!approve) return;
          setApproved((ids) => [...ids, d.id]);
          setSeen(d.id);
        },
      ),
    onError: toastError,
    onSettled: () => {
      // Covers the devices too. Whoever asked may have just chosen their first PIN.
      qc.invalidateQueries({ queryKey: ['members'] });
      qc.invalidateQueries({ queryKey: ['activity', 'devices'] });
    },
  });

  // The button that was pressed goes away with its step: keep the keyboard (and a screen reader) on what replaced it.
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (step.is !== 'waiting' && !line.current?.closest('.h-modal')?.contains(document.activeElement)) line.current?.focus();
  }, [step.is]);

  const waiting = view ? requestsFor(view, member.id).filter((d) => !approved.includes(d.id)) : [];
  const expires = new Date(link.expiresAt);
  const over = step.is === 'refused' || step.is === 'gone';

  return (
    <>
      {step.is === 'waiting' && (
        <>
          <p>Let {member.name} scan this with their phone’s camera, or send them the link.</p>
          <LinkHandover url={link.url} qrLabel={`QR code for ${member.name}’s link`} shareTitle={`Join ${status.householdName} on Homewick`} shareText={`${member.name}, open this to sign in to our family hub.`} />
        </>
      )}
      <p className="set-join__status" role="status" tabIndex={-1} ref={line}>
        <span aria-hidden>{step.is === 'waiting' || step.is === 'opening' ? <Spinner size={18} /> : joined ? <Check size={20} /> : <Smartphone size={20} />}</span>
        <span>{STATUS_LINE[step.is](member.name)}</span>
      </p>
      {waiting.length > 0 && (
        <Panel>
          <ul className="set-rows">
            {waiting.map((d) => (
              <RequestRow key={d.id} d={d} busy={decide.isPending} onApprove={() => decide.mutate({ d, approve: true })} onReject={() => decide.mutate({ d, approve: false })} />
            ))}
          </ul>
        </Panel>
      )}
      {step.is === 'waiting' && (
        <>
          {q.isError && <p className="muted">This screen can’t check right now. You can approve their phone in Settings → Trusted devices.</p>}
          <div className="set-join__next">
            <h3>What happens next</h3>
            <ol className="set-steps">
              <li>{member.name} opens the link and {choosesPin ? 'chooses a PIN' : member.hasPin ? 'enters their PIN' : 'joins'}.</li>
              <li>If their phone is new to Homewick, you approve it here.</li>
              <li>Homewick opens on their phone, signed in.</li>
            </ol>
          </div>
          <p className="muted set-join__small">
            The link works once, until {format(expires, 'EEEE d MMMM')} at {fmtTime(expires).trim()}. If you close this, approve their phone in Settings → Trusted devices.
          </p>
        </>
      )}
      {step.is === 'opening' && <p className="muted">It opens by itself in a few seconds, as long as the page is open on their phone.</p>}
      {joined && <p className="muted">On {step.device.device}. You can close this.</p>}
      {step.is === 'refused' && choosesPin && <p>If you don’t know who that was, make a new link. {member.name} then chooses a new PIN with it.</p>}
      {over && (
        <Button variant="primary" icon={<Smartphone size={18} />} loading={making} onClick={onNewLink}>
          Make a new link
        </Button>
      )}
    </>
  );
}
