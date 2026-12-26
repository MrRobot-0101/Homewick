import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { format, parseISO } from 'date-fns';
import { KeyRound, LogOut } from 'lucide-react';
import type { Member, MemberInput } from '@homewick/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useSignOutWarning } from './signOutWarning';
import { Avatar, Button, ColorPicker, EmojiPicker, Field, SWATCHES, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { AVATAR_OPTIONS } from '../auth/AuthPages';
import { SettingsSection } from './SettingsSection';
import { changedFields } from './draft';
import { FormGroup, Notice, Panel, Pill, PinField, SaveRow, pinProblem, useDraft } from './components';
import { DevicesSection } from './DevicesSection';
import { ForgetChoice } from './ForgetChoice';
import { useSettings } from '../../lib/hooks';
import { pathId } from '../../lib/apiPath';

/** Options for a picker, making sure the current value is always among them. */
export function withCurrent(options: string[], current: string): string[] {
  if (!current) return options;
  return options.some((o) => o.toLowerCase() === current.toLowerCase()) ? options : [current, ...options];
}

export const ROLE_LABEL: Record<Member['role'], string> = { admin: 'Admin', adult: 'Grown-up', child: 'Child' };

interface ProfileDraft {
  name: string;
  avatar: string;
  color: string;
  birthday: string;
}
const toDraft = (m: Member): ProfileDraft => ({ name: m.name, avatar: m.avatar, color: m.color, birthday: m.birthday ?? '' });

/** "Me": my own details, PIN, devices, and signing out. (Colours and light or dark: AppearanceSection.) */
export function ProfileSection() {
  const { me } = useAuth();
  if (!me) return null;
  return (
    <>
      <DetailsForm me={me} />
      <PinPanel me={me} />
      <DevicesSection mine />
      <SignOutPanel me={me} />
    </>
  );
}

function DetailsForm({ me }: { me: Member }) {
  const { refresh } = useAuth();
  const qc = useQueryClient();
  const source = useMemo(() => toDraft(me), [me]);
  const draft = useDraft(source);
  const d = draft.value;
  const today = format(new Date(), 'yyyy-MM-dd');

  const nameError = d.name.trim() ? null : 'Please enter your name.';
  const birthdayError = d.birthday && d.birthday > today ? "A birthday can't be in the future." : null;

  const save = useMutation({
    mutationFn: (body: Partial<MemberInput>) => api.patch<Member>(`/api/members/${pathId(me.id)}`, body),
    onSuccess: async (saved) => {
      qc.invalidateQueries({ queryKey: ['members'] });
      await refresh();
      draft.replace(toDraft(saved));
      toast('Your details are saved', 'success');
    },
    onError: toastError,
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (nameError || birthdayError) return;
    // Only what was changed here, so correcting a name does not undo a colour chosen elsewhere in the meantime.
    const { name, birthday, ...look } = changedFields(source, d);
    save.mutate({ ...look, ...(name === undefined ? {} : { name: name.trim() }), ...(birthday === undefined ? {} : { birthday: birthday || null }) });
  }

  return (
    <SettingsSection title="About you">
      <Panel>
        <form className="set-form" onSubmit={submit} noValidate>
          <div className="set-identity">
            <Avatar member={{ name: d.name || me.name, avatar: d.avatar, color: d.color }} size={64} />
            <div className="set-identity__text">
              <strong>{d.name.trim() || me.name}</strong>
              <Pill tone={me.role === 'admin' ? 'accent' : 'neutral'}>{ROLE_LABEL[me.role]}</Pill>
            </div>
          </div>
          <Field label="Name" error={draft.dirty ? nameError : null}>
            <TextInput value={d.name} onChange={(e) => draft.set({ name: e.target.value })} maxLength={40} autoComplete="given-name" />
          </Field>
          <FormGroup label="Avatar">
            <EmojiPicker value={d.avatar} onChange={(avatar) => draft.set({ avatar })} options={withCurrent(AVATAR_OPTIONS, d.avatar)} />
          </FormGroup>
          <FormGroup label="Colour">
            <ColorPicker value={d.color} onChange={(color) => draft.set({ color })} colors={withCurrent(SWATCHES, d.color)} />
          </FormGroup>
          {me.role === 'child' ? (
            <FormGroup label="Birthday" hint="Ask a family admin to change your birthday.">
              <span>{me.birthday ? format(parseISO(me.birthday), 'd MMMM yyyy') : 'Not added yet'}</span>
            </FormGroup>
          ) : (
            <Field label="Birthday" hint="Optional." error={birthdayError}>
              <span className="set-inline">
                <TextInput type="date" value={d.birthday} max={today} onChange={(e) => draft.set({ birthday: e.target.value })} />
                {d.birthday && (
                  <Button variant="ghost" onClick={() => draft.set({ birthday: '' })}>
                    Clear
                  </Button>
                )}
              </span>
            </Field>
          )}
          <SaveRow dirty={draft.dirty} saving={save.isPending} disabled={Boolean(nameError || birthdayError)} onDiscard={draft.reset} />
        </form>
      </Panel>
    </SettingsSection>
  );
}

function PinPanel({ me }: { me: Member }) {
  const { refresh } = useAuth();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  // Removing it needs the PIN typed now, so whoever picks up a signed-in tablet can't take it off.
  const [removing, setRemoving] = useState(false);
  const [current, setCurrent] = useState('');
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const childPinsRequired = useSettings()?.security?.childPinsRequired ?? false;
  // Grown-ups (and children, when the household asks) must keep a PIN.
  const mustKeep = me.role !== 'child' || childPinsRequired;

  const problem = pinProblem(pin, me.role !== 'child') ?? (pin && again && pin !== again ? "Those two PINs don't match." : null);
  const ready = pin.length >= 4 && pin === again && !problem && (!me.hasPin || current.length >= 4);

  const save = useMutation({
    mutationFn: (next: string | null) => api.patch<Member>(`/api/members/${pathId(me.id)}`, next === null ? { pin: null, currentPin: current } : { pin: next, ...(me.hasPin ? { currentPin: current } : {}) }),
    onSuccess: async (_saved, next) => {
      qc.invalidateQueries({ queryKey: ['members'] });
      await refresh();
      setEditing(false);
      setRemoving(false);
      setCurrent('');
      setPin('');
      setAgain('');
      toast(next === null ? 'PIN removed' : me.hasPin ? 'PIN changed' : 'PIN set', 'success');
    },
    onError: toastError,
  });

  function remove(e: FormEvent) {
    e.preventDefault();
    if (current.length >= 4) save.mutate(null);
  }

  const cancel = () => {
    setEditing(false);
    setRemoving(false);
    setCurrent('');
    setPin('');
    setAgain('');
  };

  function submit(e: FormEvent) {
    e.preventDefault();
    if (ready) save.mutate(pin);
  }

  return (
    <SettingsSection title="PIN">
      <Panel>
        <div className="set-statusline">
          <span className="set-statusline__icon">
            <KeyRound size={20} />
          </span>
          <div className="set-statusline__text">
            <strong>{me.hasPin ? 'You have a PIN' : "You don't have a PIN"}</strong>
          </div>
          <Pill tone={me.hasPin ? 'success' : 'neutral'}>{me.hasPin ? 'On' : 'Off'}</Pill>
        </div>
        {removing ? (
          <form className="set-form" onSubmit={remove} noValidate>
            <Notice tone="warning" title="Remove your PIN?">
              Anyone at home could sign in as you.
            </Notice>
            <Field label="Your PIN now" hint="Forgotten it? Ask a family admin.">
              <PinField value={current} onChange={setCurrent} autoFocus placeholder="Your PIN now" />
            </Field>
            <div className="set-buttons set-buttons--end">
              <Button variant="ghost" onClick={cancel}>
                Cancel
              </Button>
              <Button type="submit" variant="danger" loading={save.isPending} disabled={current.length < 4}>
                Remove PIN
              </Button>
            </div>
          </form>
        ) : editing ? (
          <form className="set-form" onSubmit={submit} noValidate>
            {me.hasPin && (
              <Field label="Current PIN" hint="Forgotten it? Ask a family admin.">
                <PinField value={current} onChange={setCurrent} autoFocus placeholder="Your PIN now" />
              </Field>
            )}
            <div className="set-grid2">
              <Field label={me.hasPin ? 'New PIN' : 'PIN'} hint={me.role === 'child' ? '4 to 12 digits' : '6 to 12 digits, not easy to guess.'}>
                <PinField value={pin} onChange={setPin} autoFocus={!me.hasPin} />
              </Field>
              <Field label="Same again" error={problem}>
                <PinField value={again} onChange={setAgain} placeholder="Repeat it" />
              </Field>
            </div>
            <div className="set-buttons set-buttons--end">
              <Button variant="ghost" onClick={cancel}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" loading={save.isPending} disabled={!ready}>
                Save PIN
              </Button>
            </div>
          </form>
        ) : (
          <div className="set-buttons">
            <Button onClick={() => setEditing(true)}>{me.hasPin ? 'Change PIN' : 'Set a PIN'}</Button>
            {me.hasPin && !mustKeep && (
              <Button variant="ghost" onClick={() => setRemoving(true)} disabled={save.isPending}>
                Remove PIN
              </Button>
            )}
          </div>
        )}
      </Panel>
    </SettingsSection>
  );
}

function SignOutPanel({ me }: { me: Member }) {
  const { logout } = useAuth();
  const warning = useSignOutWarning();
  const [busy, setBusy] = useState(false);

  async function signOut() {
    const choice = { forget: false };
    const ok = await confirmDialog({
      title: 'Sign out on this device?',
      body: (
        <>
          {warning}
          <ForgetChoice choice={choice} />
        </>
      ),
      confirmLabel: 'Sign out',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await logout({ forget: choice.forget });
    } catch (err) {
      toastError(err);
      setBusy(false);
    }
  }

  return (
    <SettingsSection title="Sign out" description={`Signed in as ${me.name}.`}>
      <Panel>
        <div className="set-buttons">
          <Button icon={<LogOut size={18} />} onClick={signOut} loading={busy}>
            Sign out
          </Button>
        </div>
      </Panel>
    </SettingsSection>
  );
}
