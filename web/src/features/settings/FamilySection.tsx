import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format, parseISO } from 'date-fns';
import { Cake, ChevronRight, KeyRound, Pencil, QrCode as QrIcon, KeySquare, Smartphone, Trash2, UserPlus } from 'lucide-react';
import type { HouseholdSettings, ID, Invite, Member, MemberInput, PinResetLink, Role } from '@hearth/shared';
import { api, apiRequest } from '../../lib/api';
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
  toast,
  toastError,
} from '../../ui';
import { AVATAR_OPTIONS } from '../auth/AuthPages';
import { withParentPin } from '../auth/ParentPin';
import { SettingsSection } from './SettingsSection';
import { ErrorNote, FormGroup, LinkHandover, Notice, Panel, Pill, PinField, formatList, pinProblem } from './components';
import { ROLE_LABEL, withCurrent } from './ProfileSection';

const ROLE_HELP: Record<Role, string> = {
  admin: 'Can do everything, including adding people and changing settings.',
  adult: 'Can do everything except manage the family and admin-only settings.',
  child: "Can't change how chores, bins or categories are set up.",
};

function birthdayLabel(birthday: string | null): string | null {
  if (!birthday) return null;
  try {
    return format(parseISO(birthday), 'd MMMM yyyy');
  } catch {
    return null;
  }
}

type Dialog = { kind: 'add' } | { kind: 'edit'; member: Member } | { kind: 'invite'; memberId: ID | null; parentPin?: string } | { kind: 'reset'; member: Member } | null;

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
            <Button variant="primary" icon={<UserPlus size={18} />} onClick={() => setDialog({ kind: 'add' })}>
              Add person
            </Button>
          )
        }
      >
        <Panel>
          {members.isLoading ? (
            <LoadingBlock />
          ) : members.isError ? (
            <ErrorNote message={members.error.message} onRetry={() => members.refetch()} />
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
                        <IconButton label={`Sign ${m.name} in on a phone`} onClick={() => setDialog({ kind: 'invite', memberId: m.id })}>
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
        {!isAdmin && !members.isLoading && !members.isError && (
          <Notice tone="neutral">
            Only {admins.length ? formatList(admins.map((a) => a.name)) : 'a family admin'} can add or change people.
          </Notice>
        )}
      </SettingsSection>

      {isAdmin && <SigningInSettings />}

      {isAdmin && (
        <SettingsSection title="Invite a phone" description="Each link works once and lasts three days.">
          <Panel flush>
            <button type="button" className="set-linkrow" onClick={() => setDialog({ kind: 'invite', memberId: null })}>
              <span className="set-linkrow__icon">
                <QrIcon size={20} />
              </span>
              <span className="set-linkrow__text">
                <strong>Create an invite</strong>
                <span className="muted">For someone new, or for a new phone for someone already here</span>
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
          onAdded={(m, parentPin) => setDialog(m.role !== 'child' && !m.hasPin ? { kind: 'invite', memberId: m.id, parentPin } : null)}
        />
      )}
      {dialog?.kind === 'edit' && <MemberDialog member={dialog.member} members={list} onClose={close} onReset={(m) => setDialog({ kind: 'reset', member: m })} onInvite={(m) => setDialog({ kind: 'invite', memberId: m.id })} />}
      {dialog?.kind === 'reset' && <ResetPinDialog member={dialog.member} onClose={close} />}
      {dialog?.kind === 'invite' && <InviteDialog members={list} initialMemberId={dialog.memberId} parentPin={dialog.parentPin} onClose={close} />}
    </>
  );
}

/* ───────── Add / edit a person ───────── */

type PinAction = 'keep' | 'set' | 'remove';

function MemberDialog({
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
  onInvite?: (m: Member) => void;
}) {
  const { me, refresh } = useAuth();
  const qc = useQueryClient();
  const formId = useId();
  const editing = Boolean(member);
  const usedColors = new Set(members.map((m) => m.color.toLowerCase()));
  const usedAvatars = new Set(members.map((m) => m.avatar));

  const [name, setName] = useState(member?.name ?? '');
  const [role, setRole] = useState<Role>(member?.role ?? 'adult');
  // New people start with an avatar and colour nobody else is using.
  const [avatar, setAvatar] = useState(member?.avatar ?? AVATAR_OPTIONS.find((a) => !usedAvatars.has(a)) ?? AVATAR_OPTIONS[0]);
  const [color, setColor] = useState(member?.color ?? SWATCHES.find((c) => !usedColors.has(c.toLowerCase())) ?? SWATCHES[0]);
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
  const adminSetsPin = !isSelf && (editing ? member!.role === 'child' && role === 'child' : !grownUp);
  const onlyAdmin = member?.role === 'admin' && members.filter((m) => m.role === 'admin').length <= 1;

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
      const body: MemberInput = { name: name.trim(), avatar, color, birthday: birthday || null };
      if (!onlyAdmin) body.role = role;
      if (adminSetsPin && (!editing || pinAction === 'set') && pin) body.pin = pin;
      if (adminSetsPin && editing && pinAction === 'remove') body.pin = null;
      // Adding someone, changing a role or setting a child's PIN is a parent's decision: confirmed with their PIN.
      const roleChange = Boolean(member && body.role && body.role !== member.role);
      if (member && !roleChange && body.pin === undefined) return api.patch<Member>(`/api/members/${member.id}`, body);
      return withParentPin(
        {
          title: member ? `Save changes to ${member.name}?` : `Add ${body.name} to the family?`,
          body: member
            ? roleChange
              ? 'Changing what someone is allowed to do needs your PIN.'
              : `Changing ${member.name}'s PIN needs your PIN.`
            : 'Adding someone needs your PIN. Their phones are approved separately.',
          confirmLabel: member ? 'Save' : 'Add',
        },
        (parentPin) => {
          typedPin.current = parentPin;
          return member ? api.patch<Member>(`/api/members/${member.id}`, { ...body, parentPin }) : api.post<Member>('/api/members', { ...body, parentPin });
        },
      );
    },
    onSuccess: async (saved) => {
      if (!saved) return;
      await afterChange(saved.id);
      toast(member ? `${saved.name} updated` : `${saved.name} added to the family`, 'success');
      if (!member && onAdded) onAdded(saved, typedPin.current);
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
          body: `${member!.name} will be signed out everywhere and taken off anything assigned to them. This can't be undone. Enter your PIN to confirm.`,
          confirmLabel: 'Remove',
          danger: true,
        },
        (parentPin) => apiRequest('DELETE', `/api/members/${member!.id}`, { parentPin }),
      ),
    onSuccess: async (res) => {
      if (res === null) return;
      await afterChange(undefined);
      toast(`${member!.name} removed`, 'success');
      onClose();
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
            There must always be an admin. Make someone else an admin first.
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
        ) : editing && member!.role !== 'child' ? (
          <FormGroup label="PIN" hint={member!.hasPin ? `Only ${member!.name} knows their PIN.` : `${member!.name} hasn't chosen a PIN yet.`}>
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
              ? `${member!.name} will be asked to choose one next time they use Homewick.`
              : "You'll get a link to open on their phone."}
          </Notice>
        )}
        {member && !onlyAdmin && (
          <div className="set-danger">
            {isSelf ? (
              <p className="muted">You can't remove yourself. Another admin can.</p>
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

function InviteDialog({ members, initialMemberId, parentPin, onClose }: { members: Member[]; initialMemberId: ID | null; parentPin?: string; onClose: () => void }) {
  const { status } = useAuth();
  const fmtTime = useTimeFormatter();
  const [memberId, setMemberId] = useState<ID | null>(initialMemberId);
  // "Someone new": the admin decides whether they join as a grown-up or a child. The person joining can't change it.
  const [newRole, setNewRole] = useState<'adult' | 'child' | null>(null);
  const [invite, setInvite] = useState<Invite | null>(null);
  const target = members.find((m) => m.id === (invite ? invite.memberId : memberId)) ?? null;

  const create = useMutation({
    mutationFn: (forMember: ID | null) => {
      const send = (pin: string) => api.post<Invite>('/api/auth/invites', { ...(forMember ? { memberId: forMember } : { role: newRole ?? 'child' }), parentPin: pin });
      const ask = () =>
        withParentPin({ title: 'Make an invite link?', body: 'Invite links let someone sign in, so they need your PIN.', confirmLabel: 'Make the link' }, send);
      // Straight after adding someone: the PIN just typed is used again (the server checks it again).
      return parentPin ? send(parentPin).catch(ask) : ask();
    },
    onSuccess: (r) => r && setInvite(r),
    onError: toastError,
  });

  // Opened from someone's row: there is nothing to choose, so make their link straight away.
  const { mutate } = create;
  const started = useRef(false);
  useEffect(() => {
    if (!initialMemberId || started.current) return;
    started.current = true;
    mutate(initialMemberId);
  }, [initialMemberId, mutate]);

  const expires = invite ? new Date(invite.expiresAt) : null;
  const joinsAs = invite?.role === 'adult' ? 'a grown-up' : 'a child';

  return (
    <Modal
      open
      onClose={onClose}
      title={invite ? (target ? `Sign ${target.name} in` : 'Invite someone new') : 'Invite a phone'}
      footer={
        invite ? (
          <>
            {!initialMemberId && (
              <Button
                variant="ghost"
                onClick={() => {
                  setInvite(null);
                  setNewRole(null);
                }}
              >
                Make another
              </Button>
            )}
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" loading={create.isPending} disabled={memberId === null && newRole === null} onClick={() => create.mutate(memberId)}>
              Create invite
            </Button>
          </>
        )
      }
    >
      {invite ? (
        <>
          <p>
            {target
              ? target.hasPin
                ? `Open this on ${target.name}'s phone or tablet. They type their PIN, then you approve the phone.`
                : target.role === 'child'
                  ? `Open this on ${target.name}'s phone or tablet, then you approve the phone.`
                  : `Open this on ${target.name}'s phone or tablet. They choose a PIN, then you approve the phone.`
              : `Open this on the new person's phone or tablet. They choose their name, avatar and PIN, then you approve the phone. They join as ${joinsAs}.`}
          </p>
          <LinkHandover
            url={invite.url}
            qrLabel="QR code for the invite link"
            shareTitle={`Join ${status.householdName} on Homewick`}
            shareText={target ? `${target.name}, open this to sign in to our family hub.` : 'Open this to join our family hub.'}
          >
            <p className="set-handover__hint">Scan the code or send the link, then approve the phone under Trusted devices.</p>
          </LinkHandover>
          {expires && (
            <Notice tone="info" title="Works once">
              Until {format(expires, 'EEEE d MMMM')} at {fmtTime(expires).trim()}.
            </Notice>
          )}
        </>
      ) : create.isPending && initialMemberId ? (
        <LoadingBlock label="Making the link…" />
      ) : create.isError && initialMemberId ? (
        <ErrorNote message={create.error instanceof Error ? create.error.message : undefined} onRetry={() => create.mutate(initialMemberId)} />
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
                <span className="muted">They set themselves up on their own phone.</span>
              </span>
            </button>
            {members.map((m) => (
              <button key={m.id} type="button" role="radio" aria-checked={memberId === m.id} className="set-choice" onClick={() => setMemberId(m.id)}>
                <Avatar member={m} size={40} />
                <span className="set-choice__text">
                  <strong>{m.name}</strong>
                  <span className="muted">Signs the phone in as {m.name}.</span>
                </span>
              </button>
            ))}
          </div>
          {memberId === null && (
            <FormGroup label="Someone new joins as" hint={newRole ? ROLE_HELP[newRole] : 'You choose this, not the person joining.'}>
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
    mutationFn: () => withParentPin({ title: `Reset ${member.name}'s PIN?`, confirmLabel: 'Make the link' }, (parentPin) => api.post<PinResetLink>(`/api/members/${member.id}/reset-pin`, { parentPin })),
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
          <p>Open this on {member.name}'s phone or computer. They choose a new PIN, and their other devices are signed out.</p>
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
          You'll get a one-time link for {member.name} to choose a new PIN. It lasts 24 hours.
        </p>
      )}
    </Modal>
  );
}

/* ───────── Signing-in rules ───────── */

function SigningInSettings() {
  const settings = useSettings();
  const qc = useQueryClient();
  const update = useMutation({
    mutationFn: (v: boolean) =>
      withParentPin({ title: v ? 'Ask children for a PIN?' : "Make children's PINs optional?", body: 'Security settings need your PIN.' }, (parentPin) =>
        api.patch<HouseholdSettings>('/api/settings', { security: { childPinsRequired: v }, parentPin }),
      ),
    onSuccess: (data, v) => {
      if (!data) return;
      qc.setQueryData(['settings'], data);
      toast(v ? 'Children now need a PIN' : "Children's PINs are optional again", 'success');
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
          description="Children without one choose one next time they use Homewick."
        />
      </Panel>
    </SettingsSection>
  );
}
