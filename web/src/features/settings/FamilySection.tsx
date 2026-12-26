import { useCallback, useId, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { format, parseISO } from 'date-fns';
import { Cake, ChevronRight, KeyRound, Pencil, QrCode as QrIcon, KeySquare, Smartphone, Trash2, UserPlus } from 'lucide-react';
import type { HouseholdSettings, ID, Invite, Member, MemberInput, PinResetLink, Role } from '@homewick/shared';
import { api, apiRequest, readFailed } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useSettings, useTimeFormatter } from '../../lib/hooks';
import {
  Avatar,
  Button,
  ColorPicker,
  EmojiPicker,
  Field,
  IconButton,
  LoadingBlock,
  Modal,
  SegmentedControl,
  Switch,
  SWATCHES,
  TextInput,
  confirmDialog,
  toast,
  toastError,
} from '../../ui';
import { AVATAR_OPTIONS } from '../auth/AuthPages';
import { withParentPin } from '../auth/ParentPin';
import { SettingsSection } from './SettingsSection';
import { changedFields } from './draft';
import { ErrorNote, FormGroup, LinkHandover, Notice, Panel, Pill, PinField, formatList, pinProblem } from './components';
import { AddGrownUpDialog, PhoneLinkDialog, unusedLook } from './JoinDialogs';
import { ROLE_LABEL, withCurrent } from './ProfileSection';
import { pathId } from '../../lib/apiPath';

const ROLE_HELP: Record<Role, string> = {
  admin: 'Everything, including people and settings.',
  adult: 'Everything except people and admin settings.',
  child: "Can't change how chores, bins or categories work.",
};

const ROLE_RANK: Record<Role, number> = { child: 0, adult: 1, admin: 2 };

/** What removing someone does, said before it is done (the server decides: DELETE /api/members/:id). */
function removalText(member: Member, childWithoutPin: boolean): string {
  return [
    `${member.name} will be signed out and taken off anything assigned to them.`,
    'A phone or computer they asked to add, or signed in on, is signed out for good, unless a grown-up or a child with a PIN uses it too. Those stay trusted.',
    ...(childWithoutPin ? ['Whoever has one of those can still sign in there as a child without a PIN.'] : []),
    member.role === 'admin'
      ? 'Sign-in links they made stop working, private calendar links are replaced, and wall displays they set up stay on.'
      : 'A family calendar link they were given keeps working until you reset it in Settings → Private calendar links.',
    "This can't be undone.",
  ].join(' ');
}

function birthdayLabel(birthday: string | null): string | null {
  if (!birthday) return null;
  try {
    return format(parseISO(birthday), 'd MMMM yyyy');
  } catch {
    return null;
  }
}

type Dialog = { kind: 'add' } | { kind: 'edit'; member: Member } | { kind: 'invite' } | { kind: 'add-grown-up' } | { kind: 'link'; member: Member; parentPin?: string } | { kind: 'reset'; member: Member } | null;

/** Grown-ups always need a PIN; children when the household says so. */
const needsPin = (role: Role, childPinsRequired: boolean) => role !== 'child' || childPinsRequired;

/** Everyone in the family; admins can add, edit, remove and invite phones. */
export function FamilySection() {
  const { me, isAdmin } = useAuth();
  const members = useQuery({ queryKey: ['members'], queryFn: () => api.get<Member[]>('/api/members'), staleTime: 5 * 60_000 });
  const [dialog, setDialog] = useState<Dialog>(null);
  const close = useCallback(() => setDialog(null), []);
  const list = members.data ?? [];
  const admins = list.filter((m) => m.role === 'admin');
  const childPinsRequired = useSettings()?.security?.childPinsRequired ?? false;

  return (
    <>
      <SettingsSection
        title="People"
        actions={
          isAdmin && (
            <>
              <Button variant="primary" icon={<UserPlus size={18} />} onClick={() => setDialog({ kind: 'add-grown-up' })}>
                Add a grown-up
              </Button>
              <Button onClick={() => setDialog({ kind: 'add' })}>Add person</Button>
            </>
          )
        }
      >
        <Panel>
          {members.isLoading ? (
            <LoadingBlock />
          ) : readFailed(members) ? (
            <ErrorNote message={members.error?.message} onRetry={() => members.refetch()} />
          ) : (
            <ul className="set-rows">
              {list.map((m) => {
                const birthday = birthdayLabel(m.birthday);
                return (
                  <li key={m.id} className="set-row">
                    <Avatar member={m} size={44} />
                    <div className="set-row__main">
                      <div className="set-row__title">
                        <span>{m.name}</span>
                        <Pill tone={m.role === 'admin' ? 'accent' : 'neutral'}>{ROLE_LABEL[m.role]}</Pill>
                        {m.id === me?.id && <Pill tone="info">You</Pill>}
                      </div>
                      <div className="set-row__meta">
                        {birthday && (
                          <span className="set-meta">
                            <Cake size={14} aria-hidden /> {birthday}
                          </span>
                        )}
                        {m.hasPin ? (
                          <span className="set-meta">
                            <KeyRound size={14} aria-hidden /> PIN
                          </span>
                        ) : (
                          needsPin(m.role, childPinsRequired) && <Pill tone="warning">No PIN yet</Pill>
                        )}
                      </div>
                    </div>
                    {isAdmin && (
                      <div className="set-row__actions">
                        <IconButton label={`Sign ${m.name} in on a phone`} onClick={() => setDialog({ kind: 'link', member: m })}>
                          <Smartphone size={20} />
                        </IconButton>
                        <IconButton label={`Edit ${m.name}`} onClick={() => setDialog({ kind: 'edit', member: m })}>
                          <Pencil size={20} />
                        </IconButton>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
        {!isAdmin && !members.isLoading && !readFailed(members) && (
          <Notice tone="neutral">
            Only {admins.length ? formatList(admins.map((a) => a.name)) : 'a family admin'} can add or change people.
          </Notice>
        )}
      </SettingsSection>

      {isAdmin && <SigningInSettings members={list} />}

      {isAdmin && (
        <SettingsSection title="Invite a phone">
          <Panel flush>
            <button type="button" className="set-linkrow" onClick={() => setDialog({ kind: 'invite' })}>
              <span className="set-linkrow__icon">
                <QrIcon size={20} />
              </span>
              <span className="set-linkrow__text">
                <strong>Create an invite</strong>
                <span className="muted">For someone new, or a new phone</span>
              </span>
              <ChevronRight size={18} aria-hidden />
            </button>
          </Panel>
        </SettingsSection>
      )}

      {dialog?.kind === 'add' && (
        <MemberDialog
          members={list}
          onClose={close}
          // A new grown-up chooses their own PIN: hand over their sign-in link straight away, with the PIN just typed.
          onAdded={(m, parentPin) => setDialog(m.role !== 'child' && !m.hasPin ? { kind: 'link', member: m, parentPin } : null)}
        />
      )}
      {dialog?.kind === 'edit' && <MemberDialog member={dialog.member} members={list} onClose={close} onReset={(m) => setDialog({ kind: 'reset', member: m })} onInvite={(m, parentPin) => setDialog({ kind: 'link', member: m, parentPin })} />}
      {dialog?.kind === 'reset' && <ResetPinDialog member={dialog.member} onClose={close} />}
      {dialog?.kind === 'invite' && <InviteDialog members={list} onMember={(m) => setDialog({ kind: 'link', member: m })} onClose={close} />}
      {dialog?.kind === 'add-grown-up' && <AddGrownUpDialog members={list} onClose={close} onLink={(m, parentPin) => setDialog({ kind: 'link', member: m, parentPin })} />}
      {dialog?.kind === 'link' && <PhoneLinkDialog member={list.find((m) => m.id === dialog.member.id) ?? dialog.member} parentPin={dialog.parentPin} onClose={close} />}
    </>
  );
}

/* ───────── Add / edit a person ───────── */

type PinAction = 'keep' | 'set' | 'remove';

export function MemberDialog({
  member,
  members,
  onClose,
  onAdded,
  onReset,
  onInvite,
}: {
  member?: Member;
  members: Member[];
  onClose: () => void;
  onAdded?: (m: Member, parentPin?: string) => void;
  onReset?: (m: Member) => void;
  onInvite?: (m: Member, parentPin?: string) => void;
}) {
  const { me, refresh } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const formId = useId();
  const editing = Boolean(member);
  // New people start with an avatar and colour nobody else is using.
  const [look] = useState(() => unusedLook(members));

  const [name, setName] = useState(member?.name ?? '');
  const [role, setRole] = useState<Role>(member?.role ?? 'adult');
  const [avatar, setAvatar] = useState(member?.avatar ?? look.avatar);
  const [color, setColor] = useState(member?.color ?? look.color);
  const [birthday, setBirthday] = useState(member?.birthday ?? '');
  const [pinAction, setPinAction] = useState<PinAction>(editing ? 'keep' : 'set');
  const [pin, setPin] = useState('');
  const [tried, setTried] = useState(false);
  // The PIN typed to add someone, so the sign-in link that follows doesn't ask for it again (the server checks it again).
  const typedPin = useRef<string | undefined>(undefined);

  const childPinsRequired = useSettings()?.security?.childPinsRequired ?? false;
  const today = format(new Date(), 'yyyy-MM-dd');
  const isSelf = member?.id === me?.id;
  // Grown-ups choose their own PIN (through their sign-in link); an admin only sets or removes children's.
  const grownUp = role !== 'child';
  const adminSetsPin = !isSelf && (editing ? member!.role === 'child' && role === 'child' && !member!.wasGrownUp : !grownUp);
  const onlyAdmin = member?.role === 'admin' && members.filter((m) => m.role === 'admin').length <= 1;
  // Someone with no PIN who is given more rights is signed out everywhere, and comes back with a new link.
  const signsOut = editing && !member!.hasPin && ROLE_RANK[role] > ROLE_RANK[member!.role];

  const nameError = name.trim() ? null : 'Please enter a name.';
  const birthdayError = birthday && birthday > today ? "A birthday can't be in the future." : null;
  const pinError = !adminSetsPin
    ? null
    : editing
      ? pinAction === 'set'
        ? !pin
          ? 'Enter the new PIN.'
          : pinProblem(pin)
        : null
      : childPinsRequired && !pin
        ? 'Children need a PIN in this household.'
        : pinProblem(pin);
  const invalid = Boolean(nameError || birthdayError || pinError);

  const afterChange = async (id: ID | undefined) => {
    qc.invalidateQueries({ queryKey: ['members'] });
    if (id && id === me?.id) await refresh();
  };

  const save = useMutation({
    mutationFn: () => {
      const typed = { name: name.trim(), avatar, color, birthday: birthday || null };
      // For someone already here, only what differs from when the dialog opened: a colour they chose meanwhile stays.
      const body: Partial<MemberInput> = member ? changedFields({ name: member.name, avatar: member.avatar, color: member.color, birthday: member.birthday ?? null }, typed) : typed;
      if (!onlyAdmin && role !== member?.role) body.role = role;
      if (adminSetsPin && (!editing || pinAction === 'set') && pin) body.pin = pin;
      if (adminSetsPin && editing && pinAction === 'remove') body.pin = null;
      // Adding someone, changing a role or setting a child's PIN is a parent's decision: confirmed with their PIN.
      const roleChange = Boolean(member && body.role && body.role !== member.role);
      if (member && !roleChange && body.pin === undefined) return api.patch<Member>(`/api/members/${pathId(member.id)}`, body);
      const roleNotes = member
        ? [
            signsOut
              ? `${member.name} has no PIN, so they are signed out everywhere and links made for them stop working. Then you get a new link for them.`
              : roleChange && member.role === 'admin'
                ? 'Sign-in links they made stop working, and private calendar links are replaced.'
                : '',
            roleChange && (member.role === 'child') !== (body.role === 'child') ? `If ${member.name} shares their location, that is switched off and the admins are told.` : '',
          ].filter(Boolean)
        : [];
      return withParentPin(
        {
          title: member ? `Save changes to ${member.name}?` : `Add ${typed.name} to the family?`,
          body: !member ? 'Their phones are approved separately.' : roleNotes.join(' ') || undefined,
          confirmLabel: member ? 'Save' : 'Add',
        },
        (parentPin) => {
          typedPin.current = parentPin;
          return member ? api.patch<Member>(`/api/members/${pathId(member.id)}`, { ...body, parentPin }) : api.post<Member>('/api/members', { ...body, parentPin });
        },
      );
    },
    onSuccess: async (saved) => {
      if (!saved) return;
      await afterChange(saved.id);
      toast(member ? `${saved.name} updated` : `${saved.name} added to the family`, 'success');
      if (!member && onAdded) onAdded(saved, typedPin.current);
      else if (signsOut && onInvite) onInvite(saved, typedPin.current);
      else onClose();
    },
    onError: toastError,
  });

  // Removing someone can't be undone: the server asks for the admin's PIN with the request.
  const remove = useMutation({
    mutationFn: () =>
      withParentPin(
        {
          title: `Remove ${member!.name}?`,
          body: removalText(member!, !childPinsRequired && members.some((m) => m.id !== member!.id && m.role === 'child' && !m.hasPin)),
          confirmLabel: 'Remove',
          danger: true,
        },
        (parentPin) => apiRequest<{ signedOut?: string[]; stillTrusted?: string[]; wallDisplays?: string[] }>('DELETE', `/api/members/${pathId(member!.id)}`, { parentPin }),
      ),
    onSuccess: async (res) => {
      if (res === null) return;
      const name = member!.name;
      await afterChange(undefined);
      toast(`${name} removed`, 'success');
      onClose();
      const devices = [
        ...(res.signedOut?.length ? [`Signed out for good: ${formatList(res.signedOut)}.`] : []),
        ...(res.stillTrusted?.length ? [`Still trusted: ${formatList(res.stillTrusted)}. If ${name} still has one of these, remove it in Trusted devices.`] : []),
      ];
      const lines = [
        ...devices,
        ...(res.wallDisplays?.length ? [`These wall displays were set up by ${name}: ${formatList(res.wallDisplays)}. Check them in Trusted devices.`] : []),
      ];
      if (!lines.length) return;
      const open = await confirmDialog({
        title: devices.length ? `${name}’s devices` : 'Check your wall displays',
        body: lines.map((line) => (
          <span key={line} style={{ display: 'block' }}>
            {line}
          </span>
        )),
        confirmLabel: 'Open Trusted devices',
        cancelLabel: 'Later',
      });
      if (open) navigate('/settings/devices');
    },
    onError: toastError,
  });

  function askRemove() {
    if (member) remove.mutate();
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    if (!invalid) save.mutate();
  }

  const busy = save.isPending || remove.isPending;

  return (
    <Modal
      open
      onClose={onClose}
      title={member ? `Edit ${member.name}` : 'Add a person'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="primary" loading={save.isPending} disabled={remove.isPending || (tried && invalid)}>
            {member ? 'Save' : 'Add person'}
          </Button>
        </>
      }
    >
      <form id={formId} className="set-form" onSubmit={submit} noValidate>
        <div className="set-identity">
          <Avatar member={{ name: name || 'New person', avatar, color }} size={56} />
          <div className="set-identity__text">
            <strong>{name.trim() || 'New person'}</strong>
            <Pill tone={role === 'admin' ? 'accent' : 'neutral'}>{ROLE_LABEL[role]}</Pill>
          </div>
        </div>
        <Field label="Name" error={tried ? nameError : null}>
          <TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoFocus={!editing} autoComplete="off" />
        </Field>
        {onlyAdmin ? (
          <Notice tone="neutral" title={`${isSelf ? 'You are' : `${member!.name} is`} the only admin`}>
            Make someone else an admin first.
          </Notice>
        ) : (
          <FormGroup label="Role" hint={ROLE_HELP[role]}>
            <SegmentedControl<Role>
              value={role}
              onChange={setRole}
              options={[
                { value: 'admin', label: 'Admin' },
                { value: 'adult', label: 'Grown-up' },
                { value: 'child', label: 'Child' },
              ]}
            />
          </FormGroup>
        )}
        <FormGroup label="Avatar">
          <EmojiPicker value={avatar} onChange={setAvatar} options={withCurrent(AVATAR_OPTIONS, avatar)} />
        </FormGroup>
        <FormGroup label="Colour">
          <ColorPicker value={color} onChange={setColor} colors={withCurrent(SWATCHES, color)} />
        </FormGroup>
        <Field label="Birthday" hint="Optional" error={birthdayError}>
          <span className="set-inline">
            <TextInput type="date" value={birthday} max={today} onChange={(e) => setBirthday(e.target.value)} />
            {birthday && (
              <Button variant="ghost" onClick={() => setBirthday('')}>
                Clear
              </Button>
            )}
          </span>
        </Field>
        {isSelf ? (
          <Notice tone="neutral" icon={<KeyRound size={18} />} title="Your PIN">
            Change your own PIN under Me.
          </Notice>
        ) : signsOut ? (
          <Notice tone="warning" icon={<KeyRound size={18} />} title="They choose their own PIN">
            Saving signs {member!.name} out everywhere. Then you get a link to open on their phone, where they choose a PIN.
          </Notice>
        ) : adminSetsPin && editing ? (
          <FormGroup
            label="PIN"
            hint={member!.hasPin ? `${member!.name} has a PIN.` : `${member!.name} doesn't have a PIN.`}
            error={tried ? pinError : null}
          >
            <SegmentedControl<PinAction>
              value={pinAction}
              onChange={(next) => {
                setPinAction(next);
                setPin('');
              }}
              options={[
                { value: 'keep', label: 'Leave as is' },
                { value: 'set', label: member!.hasPin ? 'Set a new one' : 'Set one' },
                ...(member!.hasPin && !childPinsRequired ? [{ value: 'remove' as const, label: 'Remove' }] : []),
              ]}
            />
            {pinAction === 'set' && <PinField value={pin} onChange={setPin} aria-label="New PIN" autoFocus />}
          </FormGroup>
        ) : adminSetsPin ? (
          <Field label="PIN" hint={childPinsRequired ? '4 to 12 digits.' : 'Optional, 4 to 12 digits.'} error={tried ? pinError : null}>
            <PinField value={pin} onChange={setPin} />
          </Field>
        ) : editing && (member!.role !== 'child' || member!.wasGrownUp) ? (
          <FormGroup label="PIN" hint={member!.hasPin ? undefined : `${member!.name} hasn't chosen a PIN yet.`}>
            {member!.hasPin ? (
              <Button icon={<KeySquare size={18} />} onClick={() => onReset?.(member!)}>
                Send a PIN reset link
              </Button>
            ) : (
              <Button icon={<Smartphone size={18} />} onClick={() => onInvite?.(member!)}>
                Send a sign-in link
              </Button>
            )}
          </FormGroup>
        ) : (
          <Notice tone="neutral" icon={<KeyRound size={18} />} title="They choose their own PIN">
            {editing
              ? `${member!.name} chooses one next time.`
              : "You'll get a link to open on their phone."}
          </Notice>
        )}
        {member && !onlyAdmin && (
          <div className="set-danger">
            {isSelf ? (
              <p className="muted">Another admin can remove you.</p>
            ) : (
              <Button variant="ghost" className="set-danger__btn" icon={<Trash2 size={18} />} onClick={askRemove} loading={remove.isPending} disabled={save.isPending}>
                Remove {member.name} from the family
              </Button>
            )}
          </div>
        )}
      </form>
    </Modal>
  );
}

/* ───────── Invite a phone ───────── */

/** Someone new, who types their own name, or someone in the list (`onMember`: their own link, see JoinDialogs). */
function InviteDialog({ members, onMember, onClose }: { members: Member[]; onMember: (m: Member) => void; onClose: () => void }) {
  const { status } = useAuth();
  const fmtTime = useTimeFormatter();
  const [memberId, setMemberId] = useState<ID | null>(null);
  // "Someone new": the admin decides whether they join as a grown-up or a child. The person joining can't change it.
  const [newRole, setNewRole] = useState<'adult' | 'child' | null>(null);
  const [invite, setInvite] = useState<Invite | null>(null);

  const create = useMutation({
    mutationFn: () =>
      withParentPin({ title: 'Make an invite link?', confirmLabel: 'Make the link' }, (pin) => api.post<Invite>('/api/auth/invites', { role: newRole ?? 'child', parentPin: pin })),
    onSuccess: (r) => r && setInvite(r),
    onError: toastError,
  });

  function next() {
    const member = members.find((m) => m.id === memberId);
    if (member) onMember(member);
    else create.mutate();
  }

  const expires = invite ? new Date(invite.expiresAt) : null;
  const joinsAs = invite?.role === 'adult' ? 'a grown-up' : 'a child';

  return (
    <Modal
      open
      onClose={onClose}
      title={invite ? 'Invite someone new' : 'Invite a phone'}
      footer={
        invite ? (
          <>
            <Button
              variant="ghost"
              onClick={() => {
                setInvite(null);
                setNewRole(null);
              }}
            >
              Make another
            </Button>
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" loading={create.isPending} disabled={memberId === null && newRole === null} onClick={next}>
              Create invite
            </Button>
          </>
        )
      }
    >
      {invite ? (
        <>
          <p>Open this on their phone or tablet, then approve the phone. They join as {joinsAs}.</p>
          <LinkHandover
            url={invite.url}
            qrLabel="QR code for the invite link"
            shareTitle={`Join ${status.householdName} on Homewick`}
            shareText="Open this to join our family hub."
          />
          {expires && (
            <Notice tone="info" title="Works once">
              Until {format(expires, 'EEEE d MMMM')} at {fmtTime(expires).trim()}.
            </Notice>
          )}
        </>
      ) : (
        <>
          <p className="muted">Who is the phone for?</p>
          <div className="set-choices" role="radiogroup" aria-label="Who is the phone for?">
            <button type="button" role="radio" aria-checked={memberId === null} className="set-choice" onClick={() => setMemberId(null)}>
              <span className="set-choice__icon">
                <UserPlus size={22} />
              </span>
              <span className="set-choice__text">
                <strong>Someone new</strong>
              </span>
            </button>
            {members.map((m) => (
              <button key={m.id} type="button" role="radio" aria-checked={memberId === m.id} className="set-choice" onClick={() => setMemberId(m.id)}>
                <Avatar member={m} size={40} />
                <span className="set-choice__text">
                  <strong>{m.name}</strong>
                </span>
              </button>
            ))}
          </div>
          {memberId === null && (
            <FormGroup label="Someone new joins as" hint={newRole ? ROLE_HELP[newRole] : undefined}>
              <SegmentedControl<'adult' | 'child'>
                value={newRole ?? ('' as 'adult')}
                onChange={setNewRole}
                options={[
                  { value: 'adult', label: 'Grown-up' },
                  { value: 'child', label: 'Child' },
                ]}
              />
            </FormGroup>
          )}
        </>
      )}
    </Modal>
  );
}

/* ───────── PIN reset link ───────── */

function ResetPinDialog({ member, onClose }: { member: Member; onClose: () => void }) {
  const { status } = useAuth();
  const fmtTime = useTimeFormatter();
  const [link, setLink] = useState<PinResetLink | null>(null);
  const make = useMutation({
    mutationFn: () => withParentPin({ title: `Reset ${member.name}'s PIN?`, confirmLabel: 'Make the link' }, (parentPin) => api.post<PinResetLink>(`/api/members/${pathId(member.id)}/reset-pin`, { parentPin })),
    onSuccess: (r) => r && setLink(r),
    onError: toastError,
  });
  const expires = link ? new Date(link.expiresAt) : null;
  return (
    <Modal
      open
      onClose={onClose}
      title={`Reset ${member.name}'s PIN`}
      footer={
        link ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" loading={make.isPending} onClick={() => make.mutate()}>
              Make the link
            </Button>
          </>
        )
      }
    >
      {link ? (
        <>
          <p>Open this on {member.name}'s phone or computer. Their other devices are signed out.</p>
          <LinkHandover url={link.url} qrLabel="QR code for the PIN reset link" shareTitle={`Reset your ${status.householdName} PIN`} shareText={`${member.name}, open this to choose a new Homewick PIN.`}>
            <p className="set-handover__hint">Only give it to {member.name}: whoever opens it can choose their PIN.</p>
          </LinkHandover>
          {expires && (
            <Notice tone="info" title="Works once">
              Until {format(expires, 'EEEE d MMMM')} at {fmtTime(expires).trim()}. Their current PIN keeps working until then.
            </Notice>
          )}
        </>
      ) : (
        <p>
          A one-time link for {member.name}, valid for 24 hours.
        </p>
      )}
    </Modal>
  );
}

/* ───────── Signing-in rules ───────── */

export function SigningInSettings({ members }: { members: Member[] }) {
  const settings = useSettings();
  const qc = useQueryClient();
  const update = useMutation({
    mutationFn: (v: boolean) =>
      withParentPin(
        {
          title: v ? 'Ask children for a PIN?' : "Make children's PINs optional?",
          body: v ? 'Children without a PIN are signed out. Give each of them a PIN, or send them a sign-in link.' : undefined,
        },
        (parentPin) => api.patch<HouseholdSettings>('/api/settings', { security: { childPinsRequired: v }, parentPin }),
      ),
    onSuccess: (data, v) => {
      if (!data) return;
      qc.setQueryData(['settings'], data);
      toast(v ? 'Children now need a PIN' : "Children's PINs are optional again", 'success');
      const without = v ? members.filter((m) => m.role === 'child' && !m.hasPin).map((m) => m.name) : [];
      if (!without.length) return;
      void confirmDialog({
        title: 'Give them a PIN or a link',
        body: `${formatList(without)} ${without.length === 1 ? 'has' : 'have'} no PIN, so ${without.length === 1 ? 'is' : 'are'} signed out. Give ${without.length === 1 ? 'them' : 'each of them'} a PIN (the pencil by their name) or a sign-in link (the phone icon).`,
        confirmLabel: 'OK',
      });
    },
    onError: toastError,
  });
  const required = settings?.security?.childPinsRequired ?? false;
  return (
    <SettingsSection title="Signing in" description="Grown-ups always need a PIN.">
      <Panel>
        <Switch
          checked={required}
          disabled={!settings || update.isPending}
          onChange={(v) => update.mutate(v)}
          label="Children need a PIN too"
          description="Those without one need a PIN or a sign-in link from you."
        />
      </Panel>
    </SettingsSection>
  );
}
