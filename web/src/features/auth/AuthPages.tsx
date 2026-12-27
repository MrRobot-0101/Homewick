import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { flushSync } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, KeyRound, MapPin, ShieldCheck, Smartphone, Tv } from 'lucide-react';
import { PIN_RULES, PLACEHOLDERS, type AuthStatus, type DemoGuide, type DeviceRequestResult, type JoinResult, type Role, type SetupInput } from '@homewick/shared';
import { api, ApiRequestError, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { deviceLimitMessage } from '../../lib/deviceLimit';
import { forgetJoinCode, readJoinCode } from '../../lib/joinCode';
import { Avatar, Button, ColorPicker, EmojiPicker, Field, LoadingBlock, Logo, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { DemoBadge, SimulatedTag } from '../demo';
import { LocationPicker, type ConfirmedLocation } from '../weatherLocation/LocationPicker';
import { askBeforeReplacing, whoWouldBeSignedOut } from './joinGuard';
import { useWaitForAnswer } from './waiting';
import './auth.css';
import { pathId } from '../../lib/apiPath';

export const AVATAR_OPTIONS = ['🦊', '🐻', '🦉', '🐙', '🦁', '🐼', '🦄', '🐢', '🐸', '🐧', '🦖', '🐝', '🌻', '🚀', '⚽', '🎸'];

export function AuthFrame({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <main className="auth">
      <DemoBadge flow />
      <div className="auth__card">
        <Logo variant="full" byline size={56} className="auth__logo" />
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
        {children}
      </div>
    </main>
  );
}

function PinInput({ value, onChange, autoFocus, id, invalid, 'aria-label': ariaLabel, 'aria-describedby': describedBy }: { value: string; onChange: (v: string) => void; autoFocus?: boolean; id?: string; invalid?: boolean; 'aria-label'?: string; 'aria-describedby'?: string }) {
  return (
    <TextInput
      id={id}
      aria-label={ariaLabel}
      aria-describedby={describedBy}
      aria-invalid={invalid || undefined}
      className="auth__pin"
      type="password"
      inputMode="numeric"
      autoComplete="off"
      pattern="\d{4,12}"
      maxLength={PIN_RULES.max}
      placeholder="• • • • • •"
      value={value}
      autoFocus={autoFocus}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))}
    />
  );
}

/** "Type it again" under a new PIN, so one slip of a finger can't lock anyone out. */
function PinAgain({ pin, again, onChange, id, error }: { pin: string; again: string; onChange: (v: string) => void; id?: string; /** Said when the form was sent as it is. */ error?: string | null }) {
  const mismatch = again.length > 0 && again.length >= pin.length && pin !== again;
  return (
    <Field label="Type it again" error={mismatch ? "Those PINs don't match" : error}>
      <PinInput id={id} value={again} onChange={onChange} invalid={mismatch || Boolean(error)} />
    </Field>
  );
}

/** The shortest PIN someone with this role may choose (grown-ups 6, children 4). */
export const minPin = (role: Role | undefined | null): number => (role === 'child' ? PIN_RULES.childMin : PIN_RULES.grownUpMin);
/** The rules, in plain words, for the hint under a PIN box. */
export const pinRulesText = (role: Role | undefined | null): string =>
  role === 'child'
    ? `${PIN_RULES.childMin} to ${PIN_RULES.max} digits.`
    : `${PIN_RULES.grownUpMin} to ${PIN_RULES.max} digits, not easy to guess.`;

const ROLE_WORD: Record<DemoGuide['people'][number]['role'], string> = { admin: 'Admin', adult: 'Grown-up', child: 'Child' };

/** "18:00 GMT", or "Tue 00:00 GMT" when it isn't today. */
function resetTime(iso: string, timeZone: string): string {
  const at = new Date(iso);
  const day = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone, dateStyle: 'short' }).format(d);
  const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', timeZoneName: 'short' }).format(at);
  return day(at) === day(new Date()) ? time : `${new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short' }).format(at)} ${time}`;
}

/**
 * Demo server only: who is who in the sample family and how to sign in as each of them, and when
 * the data resets. A real install never sends `demoGuide`, so this renders nothing there.
 */
function DemoGuideNote({ guide }: { guide: DemoGuide }) {
  const sample = guide.people.some(p => p.name === 'Kate' && p.role === 'admin')
    && guide.people.some(p => p.name === 'Maya' && p.role === 'child');
  return (
    <section className="auth__demo" aria-labelledby="auth-demo-title">
      <h2 id="auth-demo-title">{sample ? 'Meet the Robinsons' : 'Demo household: who’s who'}</h2>
      {sample && <p>Try Kate for a parent’s view, or Maya for a child’s.</p>}
      {guide.people.length > 0 ? (
        <ul className="auth__demo-people">
          {guide.people.map((p) => (
            <li key={p.memberId}>
              <div className="auth__demo-who">
                <strong>{p.name}</strong>
                <span className="auth__demo-role">{ROLE_WORD[p.role]}</span>
                <span className="auth__demo-pin">{p.pin ? <>PIN <code>{p.pin}</code></> : 'No PIN: tap to sign in'}</span>
              </div>
              <p>{p.about}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p>Set up a made-up household of your own.</p>
      )}
      {guide.people.some((p) => p.role === 'admin') && (
        <p>Wall display: sign in as the admin, then Settings → Wall display.</p>
      )}
      <p>
        A shared demo with made-up data. Please leave out personal details.{' '}
        {guide.resetEveryHours && guide.nextResetAt
          ? `Resets every ${guide.resetEveryHours === 1 ? 'hour' : `${guide.resetEveryHours} hours`}, next at ${resetTime(guide.nextResetAt, guide.timezone)}.`
          : 'Changes stay until the demo is reset.'}
      </p>
      <a href="https://homewick.app/pricing/">Back to plans</a>
    </section>
  );
}

/** The boxes of the first-run form that can be wrong, in the order they appear on the page (also their ids). */
const SETUP_BOXES = ['setup-code', 'setup-household', 'setup-name', 'setup-pin', 'setup-pin-again'] as const;
type SetupBox = (typeof SETUP_BOXES)[number];
/** Which box a refusal from the server is about; anything else is said above the button. */
const REFUSED_BOX: Record<string, SetupBox> = {
  setup_token: 'setup-code',
  too_many_requests: 'setup-code',
  pin_format: 'setup-pin',
  pin_too_short: 'setup-pin',
  weak_pin: 'setup-pin',
  pin_is_birthday: 'setup-pin',
  pin_is_date: 'setup-pin',
};

/** First run: name the household, create the first (admin) member, set the home location. */
export function SetupPage() {
  const { refresh, status } = useAuth();
  const [householdName, setHouseholdName] = useState('');
  const [name, setName] = useState('');
  const [avatar, setAvatar] = useState(AVATAR_OPTIONS[0]);
  const [color, setColor] = useState('#D9603B');
  const [pin, setPin] = useState('');
  const [pinAgain, setPinAgain] = useState('');
  // The weather location, once confirmed in the picker; null when skipped or not chosen yet.
  const [home, setHome] = useState<ConfirmedLocation | null>(null);
  const [skipped, setSkipped] = useState(false);
  const [busy, setBusy] = useState(false);
  // Only asked for when whoever installed Homewick set one (HOMEWICK_SETUP_TOKEN): the server says so.
  const [needsCode, setNeedsCode] = useState(Boolean(status.setupCodeRequired));
  const [setupToken, setSetupToken] = useState('');
  // Each problem is said under its own box (and anything else above the button), never in a message over the page.
  const [errors, setErrors] = useState<Partial<Record<SetupBox | 'form', string>>>({});
  const clear = (...boxes: SetupBox[]) => setErrors((was) => ({ ...was, form: undefined, ...Object.fromEntries(boxes.map((b) => [b, undefined])) }));

  /** Say what is wrong and take the person to the first box that needs them. */
  function refuse(problems: typeof errors) {
    setErrors(problems);
    const first = SETUP_BOXES.find((box) => problems[box]);
    if (first) document.getElementById(first)?.focus();
  }

  function problems(): typeof errors {
    const found: typeof errors = {};
    if (needsCode && !setupToken.trim()) found['setup-code'] = status.cloud ? 'Enter the setup code from your welcome email.' : 'Enter the setup code. It is in the server’s log.';
    if (!householdName.trim()) found['setup-household'] = 'Give your household a name.';
    if (!name.trim()) found['setup-name'] = 'Enter your name.';
    if (pin.length < minPin('admin')) found['setup-pin'] = pin ? `Use at least ${minPin('admin')} digits.` : `Choose a PIN of at least ${minPin('admin')} digits.`;
    else if (!pinAgain) found['setup-pin-again'] = 'Type the same PIN again.';
    else if (pin !== pinAgain) found['setup-pin-again'] = "Those PINs don't match";
    return found;
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const found = problems();
    if (Object.keys(found).length) return refuse(found);
    setErrors({});
    setBusy(true);
    try {
      const body: SetupInput = {
        householdName: householdName.trim(),
        member: { name: name.trim(), avatar, color, pin },
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        // Name and both coordinates go together, or none of them do: a place typed but not chosen is never sent.
        ...(home ? { locationName: home.locationName, latitude: home.latitude, longitude: home.longitude, ...(home.postcode ? { postcode: home.postcode } : {}) } : {}),
      };
      await api.post('/api/auth/setup', { ...body, ...(setupToken ? { setupToken: setupToken.trim() } : {}) });
      await refresh();
    } catch (err) {
      const code = err instanceof ApiRequestError ? err.code : '';
      // A server that did not ask for the code up front: show its box first, so there is somewhere to say so.
      if (code === 'setup_token') flushSync(() => setNeedsCode(true));
      const box = REFUSED_BOX[code];
      refuse({ [box && document.getElementById(box) ? box : 'form']: err instanceof Error ? err.message : 'Something went wrong' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame title="Welcome to Homewick">
      <form className="auth__form" onSubmit={submit} noValidate>
        {needsCode && (
          <Field
            label="Setup code"
            error={errors['setup-code']}
            hint={
              status.cloud
                ? 'It is in your Homewick Cloud welcome email.'
                : 'It is in the server’s log, printed when Homewick starts. Or ask whoever installed Homewick.'
            }
          >
            <TextInput id="setup-code" value={setupToken} onChange={(e) => (setSetupToken(e.target.value), clear('setup-code'))} autoComplete="off" required aria-invalid={Boolean(errors['setup-code']) || undefined} />
          </Field>
        )}
        <Field label="What should we call your household?" error={errors['setup-household']}>
          <TextInput id="setup-household" value={householdName} onChange={(e) => (setHouseholdName(e.target.value), clear('setup-household'))} placeholder="e.g. The Smiths" required maxLength={60} aria-invalid={Boolean(errors['setup-household']) || undefined} />
        </Field>
        <Field label="Your name" hint="You'll be the family admin." error={errors['setup-name']}>
          <TextInput id="setup-name" value={name} onChange={(e) => (setName(e.target.value), clear('setup-name'))} placeholder="e.g. Alex" required maxLength={40} aria-invalid={Boolean(errors['setup-name']) || undefined} />
        </Field>
        <Field label="Choose a PIN" hint={pinRulesText('admin')} error={errors['setup-pin']}>
          <PinInput id="setup-pin" value={pin} onChange={(v) => (setPin(v), clear('setup-pin', 'setup-pin-again'))} invalid={Boolean(errors['setup-pin'])} />
        </Field>
        <PinAgain id="setup-pin-again" pin={pin} again={pinAgain} onChange={(v) => (setPinAgain(v), clear('setup-pin-again'))} error={errors['setup-pin-again']} />
        <Field label="Pick your avatar">
          <EmojiPicker value={avatar} onChange={setAvatar} options={AVATAR_OPTIONS} />
        </Field>
        <Field label="…and your colour">
          <ColorPicker value={color} onChange={setColor} />
        </Field>
        <div className="auth__where">
          <strong>Where is home, for the weather?</strong>
          {home ? (
            <div className="auth__where-set" role="status">
              <MapPin size={18} aria-hidden />
              <span>
                Weather will be for <strong>{home.locationName}</strong>.
                {home.postcode ? ` Postcode ${home.postcode} will be saved.` : ''}
              </span>
              <button type="button" className="wl__link" onClick={() => setHome(null)}>
                Change
              </button>
            </div>
          ) : skipped ? (
            <div className="auth__where-set" role="status">
              <span>No weather for now. You can set it later in Settings → Household.</span>
              <button type="button" className="wl__link" onClick={() => setSkipped(false)}>
                Set it now
              </button>
            </div>
          ) : (
            <LocationPicker savedPostcode="" onConfirm={(loc) => setHome(loc)} onSkip={() => setSkipped(true)} />
          )}
        </div>
        {errors.form && (
          <p className="auth__formerror" role="alert">
            {errors.form}
          </p>
        )}
        <Button type="submit" variant="primary" size="lg" block loading={busy}>
          Create our hub
        </Button>
      </form>
    </AuthFrame>
  );
}

/** "Who are you?" — tap your face, enter your PIN if you have one. */
export function LoginPage() {
  const { status, refresh } = useAuth();
  const [selected, setSelected] = useState<AuthStatus['members'][number] | null>(null);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  // One message under the PIN box, replaced each try, rather than a pile of them over the buttons.
  const [error, setError] = useState<string | null>(null);

  async function login(memberId: string, withPin?: string) {
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/auth/login', { memberId, pin: withPin });
      await refresh();
    } catch (err) {
      if (withPin !== undefined && err instanceof ApiRequestError) setError(err.message);
      else toastError(err);
      setPin('');
    } finally {
      setBusy(false);
    }
  }

  if (selected) {
    const demoPin = status.demoGuide?.people.find((p) => p.memberId === selected.id)?.pin ?? null;
    return (
      <AuthFrame title={`Hi ${selected.name}`}>
        <form
          className="auth__form"
          onSubmit={(e) => {
            e.preventDefault();
            login(selected.id, pin);
          }}
        >
          <div className="auth__who">
            <Avatar member={selected} size={84} />
          </div>
          <Field label="Enter your PIN" error={error}>
            <PinInput value={pin} onChange={setPin} autoFocus />
          </Field>
          {demoPin && (
            <p className="muted auth__hint auth__demo-hint">
              Demo household: {selected.name}’s PIN is <code>{demoPin}</code>.
            </p>
          )}
          <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={pin.length < 4}>
            Sign in
          </Button>
          <Button variant="ghost" icon={<ArrowLeft size={18} />} onClick={() => { setSelected(null); setPin(''); setError(null); }}>
            Someone else
          </Button>
        </form>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame title={status.householdName} subtitle="Who's this?">
      <div className={status.members.length === 4 ? 'auth__members auth__members--four' : 'auth__members'}>
        {status.members.map((m) => {
          const blocked = m.canSignIn === false;
          return (
            <button
              key={m.id}
              className="auth__member"
              disabled={busy || blocked}
              aria-describedby={blocked ? 'auth-needs-link' : undefined}
              onClick={() => (m.hasPin ? setSelected(m) : login(m.id))}
            >
              <Avatar member={m} size={72} />
              <span>{m.name}</span>
              {blocked && <small>Needs a sign-in link</small>}
            </button>
          );
        })}
      </div>
      {status.members.some((m) => m.canSignIn === false) && (
        <p id="auth-needs-link" className="muted auth__hint">
          Greyed out? They need a sign-in link from a family admin.
        </p>
      )}
      {status.demoGuide && <DemoGuideNote guide={status.demoGuide} />}
    </AuthFrame>
  );
}

/** What `GET /api/auth/invites/:code` says about a link. */
interface InviteInfo {
  householdName: string;
  /** A PIN reset link, or an ordinary invite. */
  kind: 'invite' | 'reset';
  /** For a link to an existing member: what to ask for. */
  pin: 'new' | 'existing' | 'optional';
  childPinsRequired: boolean;
  /** This device is not trusted yet: a parent approves it after the link is used. */
  needsApproval?: boolean;
  member: (AuthStatus['members'][number] & { role?: string }) | null;
  /** "Someone new": the role an admin chose for them (older servers: absent). */
  newRole?: 'adult' | 'child' | null;
}

/** Opened from an invite link/QR, or a PIN reset link: /join?code=… */
export function JoinPage() {
  const { refresh, me } = useAuth();
  const navigate = useNavigate();
  const [code] = useState(() => readJoinCode() ?? '');
  const invite = useQuery({
    queryKey: ['invite', code],
    queryFn: () => api.get<InviteInfo>(`/api/auth/invites/${pathId(code)}`),
    enabled: code !== '',
    retry: false,
    // The server checks the code again when the form is sent.
    refetchOnWindowFocus: false,
  });
  const [name, setName] = useState('');
  const [avatar, setAvatar] = useState(AVATAR_OPTIONS[1]);
  const [color, setColor] = useState('#2F7F86');
  const [pin, setPin] = useState('');
  const [pinAgain, setPinAgain] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    document.title = 'Join · Homewick';
  }, []);

  // Already signed in here as someone else: ask before the invite can sign them out. Cancel goes back to the app.
  const signedOut = invite.data ? whoWouldBeSignedOut(me, invite.data.member?.id ?? null) : null;
  const [agreed, setAgreed] = useState<{ replaceSession?: true } | null>(null);
  const asked = useRef(false);
  useEffect(() => {
    if (!signedOut || asked.current) return;
    asked.current = true;
    void askBeforeReplacing(signedOut, confirmDialog).then((answer) => {
      if (answer) return setAgreed(answer);
      forgetJoinCode();
      navigate('/', { replace: true });
    });
  }, [signedOut, navigate]);

  if (invite.isLoading) return <LoadingBlock />;
  // Once the link has been checked the form stays, whatever a later check says.
  if (!invite.data) {
    const why = invite.error instanceof ApiRequestError ? invite.error.code : '';
    const leave = <Button onClick={() => { forgetJoinCode(); navigate('/'); }}>Go to sign in</Button>;
    // No code: the page was reloaded, and the code is not kept in the address. The link may well be good.
    if (!code) return <AuthFrame title="Open your link again" subtitle="Open the link you were sent once more.">{leave}</AuthFrame>;
    // Only the server's own answer says a link is spent. Anything else keeps the code, to try again.
    if (why !== 'invite_used' && why !== 'invite_expired') {
      return (
        <AuthFrame title="Can’t reach Homewick" subtitle="Check your connection, then try again. Your link has been kept.">
          <Button variant="primary" onClick={() => void invite.refetch()}>Try again</Button>
          {leave}
        </AuthFrame>
      );
    }
    const used = why === 'invite_used';
    return (
      <AuthFrame
        title={used ? 'This link has already been used' : 'This link has expired'}
        subtitle={used ? 'If that wasn’t you, tell a family admin.' : 'Ask a family admin for a fresh one.'}
      >
        {leave}
      </AuthFrame>
    );
  }
  if (signedOut && !agreed) return <LoadingBlock />;
  const existing = invite.data.member;
  const reset = invite.data.kind === 'reset';
  // Someone new joins as whatever the admin chose; the server decides it, this only shows it.
  const role: 'adult' | 'child' = invite.data.newRole === 'adult' ? 'adult' : 'child';
  // What to ask for: a PIN they choose now, the PIN they already have, or (children) an optional one.
  const ask: InviteInfo['pin'] = existing ? invite.data.pin : role === 'adult' || invite.data.childPinsRequired ? 'new' : 'optional';
  const whoRole: Role = (existing?.role as Role | undefined) ?? role;
  const least = ask === 'existing' ? PIN_RULES.childMin : minPin(whoRole);
  // A PIN chosen now is typed twice; one typed already (their existing PIN) once.
  const twice = ask !== 'existing' && pin.length > 0;
  const pinOk = (ask === 'optional' ? pin.length === 0 || pin.length >= PIN_RULES.childMin : pin.length >= least) && (!twice || pin === pinAgain);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const result = await api.post<JoinResult>('/api/auth/join', { ...(existing ? { code, ...(pin ? { pin } : {}) } : { code, member: { name: name.trim(), avatar, color, ...(pin ? { pin } : {}) } }), ...agreed });
      // On a device the household has not approved yet, the next page says a family admin has been asked. Every new
      // device is approved this way, whoever is joining, so the wording must not suggest the person is a child.
      if (!result.session) toast('Done. A family admin now needs to approve this phone.', 'success');
      forgetJoinCode();
      await refresh();
      navigate('/', { replace: true });
    } catch (err) {
      const limit = deviceLimitMessage(err);
      if (limit) toast(limit, 'error');
      else toastError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame
      title={reset ? 'Choose a new PIN' : `Join ${invite.data.householdName}`}
      subtitle={
        reset
          ? `For ${existing?.name ?? 'you'}. Your other devices will be signed out.`
          : existing
            ? `You're signing in as ${existing.name}.`
            : `You're joining as ${role === 'adult' ? 'a grown-up' : 'a child'}.`
      }
    >
      <form className="auth__form" onSubmit={submit}>
        {existing ? (
          <div className="auth__who">
            <Avatar member={existing} size={84} />
          </div>
        ) : (
          <>
            <Field label="Your name">
              <TextInput value={name} onChange={(e) => setName(e.target.value)} required maxLength={40} />
            </Field>
            <Field label="Pick your avatar">
              <EmojiPicker value={avatar} onChange={setAvatar} options={AVATAR_OPTIONS} />
            </Field>
            <Field label="…and your colour">
              <ColorPicker value={color} onChange={setColor} />
            </Field>
          </>
        )}
        <Field
          label={ask === 'existing' ? 'Your PIN' : ask === 'new' ? (reset ? 'New PIN' : 'Choose a PIN') : 'PIN (optional)'}
          hint={
            ask === 'existing' ? undefined : ask === 'new' ? pinRulesText(whoRole) : `${PIN_RULES.childMin} to ${PIN_RULES.max} digits.`
          }
        >
          <PinInput value={pin} onChange={setPin} />
        </Field>
        {twice && <PinAgain pin={pin} again={pinAgain} onChange={setPinAgain} />}
        {invite.data.needsApproval && (
          <p className="auth__notice">
            <ShieldCheck size={16} aria-hidden /> This device is new to the household, so a family admin then approves it. That’s the same for everyone.
          </p>
        )}
        <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={(!existing && !name.trim()) || !pinOk}>
          {reset ? 'Save my new PIN' : 'Join the family'}
        </Button>
      </form>
    </AuthFrame>
  );
}

/** Out of a PIN page without choosing one. Says so when it could not be done, as they are then still signed in. */
function SignOutInstead({ logout }: { logout: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="ghost"
      loading={busy}
      onClick={() => {
        setBusy(true);
        logout().catch((err: unknown) => {
          toastError(err);
          setBusy(false);
        });
      }}
    >
      Sign out instead
    </Button>
  );
}

/**
 * Signed in from before PINs were needed: a grown-up must choose one before doing anything else.
 * (The server refuses every change with `pin_required` until it is done.)
 */
export function SetPinPage() {
  const { me, refresh, logout, status } = useAuth();
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const least = minPin(me?.role);
  const mismatch = again.length >= least && pin !== again;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!me || pin !== again) return;
    setBusy(true);
    try {
      await api.patch(`/api/members/${pathId(me.id)}`, { pin });
      await refresh();
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame title="Set your PIN" subtitle={`${status.householdName} now asks ${me?.role === 'child' ? 'everyone' : 'every grown-up'} to have a PIN.`}>
      <form className="auth__form" onSubmit={submit}>
        <div className="auth__who">
          <Avatar member={me} size={72} />
        </div>
        <Field label="Choose a PIN" hint={pinRulesText(me?.role)}>
          <PinInput value={pin} onChange={setPin} autoFocus />
        </Field>
        <Field label="Type it again" error={mismatch ? "Those PINs don't match" : null}>
          <PinInput value={again} onChange={setAgain} />
        </Field>
        <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={pin.length < least || pin !== again}>
          Save my PIN
        </Button>
        <SignOutInstead logout={logout} />
      </form>
    </AuthFrame>
  );
}

/* ───────────────────────────── A device the household has not approved ───────────────────────────── */

const CODE_KEY = 'homewick-pair-code';

/** The pairing code this browser is showing, kept across a reload until it lapses (it is useless anywhere else). */
function savedCode(): string | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(CODE_KEY) ?? 'null') as { code: string; until: string } | null;
    return saved && Date.parse(saved.until) > Date.now() ? saved.code : null;
  } catch {
    return null;
  }
}
function saveCode(code: string | null, until?: string | null) {
  try {
    if (code && until) sessionStorage.setItem(CODE_KEY, JSON.stringify({ code, until }));
    else sessionStorage.removeItem(CODE_KEY);
  } catch {
    /* private mode: the code just isn't kept across a reload */
  }
}

function minutesLeft(iso: string | null | undefined): string {
  if (!iso) return '';
  const m = Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 60_000));
  if (m > 48 * 60) return `${Math.ceil(m / (24 * 60))} days`;
  if (m > 120) return `${Math.ceil(m / 60)} hours`;
  return m <= 1 ? 'less than a minute' : `${m} minutes`;
}

/**
 * Shown on any phone, tablet, computer or screen the household has not approved. It says nothing about
 * the household (the server sends nothing): it only explains how a parent lets this device in.
 */
export function NewDevicePage() {
  const { status, refresh } = useAuth();
  const device = status.device ?? { status: 'none' as const };
  const [mode, setMode] = useState<'choose' | 'sign-in'>('choose');
  const [code, setCode] = useState<string | null>(() => savedCode());
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [, tick] = useState(0);

  // While a parent decides: the moment they approve, this page moves on.
  useWaitForAnswer(device.status === 'pending', device.kind === 'display');
  // Only the minutes left on the page: nothing is asked for.
  useEffect(() => {
    if (device.status !== 'pending') return;
    const timer = setInterval(() => tick((n) => n + 1), 10_000);
    return () => clearInterval(timer);
  }, [device.status]);
  useEffect(() => {
    if (device.status !== 'pending') saveCode(null);
  }, [device.status]);

  async function ask(body: { via: 'code'; kind: 'member' | 'display' } | { via: 'sign-in'; name: string; pin: string }) {
    setBusy(true);
    try {
      const res = await api.post<DeviceRequestResult>('/api/auth/device/request', body);
      if (res.pairCode) {
        setCode(res.pairCode);
        saveCode(res.pairCode, res.device.expiresAt);
      }
      setPin('');
      await refresh();
    } catch (err) {
      const limit = deviceLimitMessage(err);
      if (limit) toast(limit, 'error');
      else toastError(err);
      setPin('');
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    setBusy(true);
    try {
      await api.delete('/api/auth/device/request');
      setCode(null);
      saveCode(null);
      setMode('choose');
      await refresh();
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  }

  if (device.status === 'approved') {
    // A trusted wall display whose settings were deleted: it has nothing to show until a parent pairs it again.
    return (
      <AuthFrame title="This wall display needs pairing again" subtitle="Its settings were removed. Remove it in Settings → Trusted devices, then pair it again.">
        <Button onClick={() => void refresh()}>Check again</Button>
      </AuthFrame>
    );
  }

  if (device.status === 'pending') {
    const isCode = device.via === 'code';
    const display = device.kind === 'display';
    if (isCode && code) {
      return (
        <AuthFrame title={display ? 'Pair this wall display' : 'Ask a family admin to approve this device'} subtitle="Show this code to a family admin.">
          <div className="auth__code" aria-label={`Pairing code ${code.split('').join(' ')}`}>
            {code}
          </div>
          <p className="muted auth__hint">
            Enter it in <strong>Settings → Trusted devices</strong>. Works once, for {minutesLeft(device.expiresAt)}.
          </p>
          <Button variant="ghost" onClick={() => void cancel()} loading={busy}>
            Cancel
          </Button>
        </AuthFrame>
      );
    }
    if (device.via === 'migrated') {
      // Signed in before trusted devices: kept for a while, but a family admin must approve it now.
      return (
        <AuthFrame title="This device needs approving" subtitle="A family admin can approve it in Settings → Trusted devices.">
          <p className="muted auth__hint">Approve within {minutesLeft(device.expiresAt)}.</p>
          <Button variant="ghost" onClick={() => void cancel()} loading={busy}>
            Ask a different way
          </Button>
        </AuthFrame>
      );
    }
    return (
      <AuthFrame title="Waiting for approval" subtitle={isCode ? 'Start again for a new code.' : 'A family admin has been asked to approve this device.'}>
        {!isCode && (
          <p className="muted auth__hint">
            Keep this page open: Homewick opens by itself once this device is approved. Every new phone, tablet or computer is approved once, whoever it belongs to. This request lasts {minutesLeft(device.expiresAt)}.
          </p>
        )}
        <Button variant="ghost" onClick={() => void cancel()} loading={busy}>
          {isCode ? 'Start again' : 'Cancel the request'}
        </Button>
      </AuthFrame>
    );
  }

  if (device.status === 'rejected' || device.status === 'expired' || device.status === 'revoked') {
    const title = device.status === 'rejected' ? 'A family admin did not approve this device' : device.status === 'expired' ? 'The request ran out' : 'This device was removed';
    return (
      <AuthFrame title={title} subtitle="Nothing on this device was shared.">
        <Button variant="primary" onClick={() => void refresh()}>
          Start again
        </Button>
      </AuthFrame>
    );
  }

  if (mode === 'sign-in') {
    return (
      <AuthFrame title="Ask with your name and PIN">
        <form
          className="auth__form"
          onSubmit={(e) => {
            e.preventDefault();
            void ask({ via: 'sign-in', name: name.trim(), pin });
          }}
        >
          <Field label="Your name">
            <TextInput value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" required maxLength={40} autoFocus />
          </Field>
          <Field label="Your PIN">
            <PinInput value={pin} onChange={setPin} />
          </Field>
          <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={!name.trim() || pin.length < PIN_RULES.childMin} aria-describedby="auth-no-pin">
            Ask a family admin
          </Button>
          <p id="auth-no-pin" className="muted auth__hint">
            No PIN? Go back and show a code instead.
          </p>
          <Button variant="ghost" icon={<ArrowLeft size={18} />} onClick={() => setMode('choose')}>
            Back
          </Button>
        </form>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame title="This device needs approval">
      <div className="auth__choices">
        <button className="auth__choice" disabled={busy} onClick={() => void ask({ via: 'code', kind: 'member' })}>
          <Smartphone size={24} aria-hidden />
          <span>
            <strong>Show a code for a family admin</strong>
            <small>Quickest when they are with you.</small>
          </span>
        </button>
        <button className="auth__choice" disabled={busy} onClick={() => setMode('sign-in')}>
          <KeyRound size={24} aria-hidden />
          <span>
            <strong>Ask with my name and PIN</strong>
            <small>The family admins get a notification.</small>
          </span>
        </button>
        <button className="auth__choice" disabled={busy} onClick={() => void ask({ via: 'code', kind: 'display' })}>
          <Tv size={24} aria-hidden />
          <span>
            <strong>Set up as a wall display</strong>
            <small>Shows the family dashboard only.</small>
          </span>
        </button>
      </div>
      <p className="muted auth__hint">
        Got an invite or PIN reset link? Open it on this device instead. Locked out? Ask a family admin for a PIN reset link. If no admin can get in, whoever looks after your Homewick can make a recovery link.
      </p>
    </AuthFrame>
  );
}

/* ───────────────────────────── PINs saved under older rules ───────────────────────────── */

/**
 * A grown-up whose PIN was chosen before the 6-digit rule: confirm it once; if it is too short or easy
 * to guess, choose a new one. Until then the server refuses parent features (`pin_update_required`).
 */
export function PinUpdatePage() {
  const { me, status, refresh, logout } = useAuth();
  const [step, setStep] = useState<'confirm' | 'change'>(status.session?.pinUpdate === 'change' ? 'change' : 'confirm');
  const [current, setCurrent] = useState('');
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const mismatch = again.length >= PIN_RULES.grownUpMin && pin !== again;
  // A browser kept from before trusted devices: the PIN may be fine; the server wants it typed once on this device.
  const keptDevice = step === 'confirm' && status.device.via === 'migrated';

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      if (step === 'confirm') {
        await api.post('/api/auth/pin-upgrade', { currentPin: current });
      } else {
        await api.post('/api/auth/pin-upgrade', { currentPin: current, newPin: pin });
        toast('PIN updated', 'success');
      }
      await refresh();
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === 'new_pin_needed') {
        setStep('change');
        await refresh();
      } else {
        toastError(err);
        if (err instanceof ApiRequestError && err.code === 'wrong_pin') setCurrent('');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame
      title={keptDevice ? 'Confirm it’s you' : 'Please update your PIN'}
      subtitle={
        keptDevice
          ? 'Type your PIN once to keep this device signed in.'
          : 'Grown-ups now need a stronger PIN.'
      }
    >
      <form className="auth__form" onSubmit={submit}>
        <div className="auth__who">
          <Avatar member={me} size={72} />
        </div>
        {!keptDevice && (
          <ul className="auth__rules">
            <li>{PIN_RULES.grownUpMin} to {PIN_RULES.max} digits.</li>
            <li>Not easy to guess, like 123456 or a birthday.</li>
          </ul>
        )}
        <Field label="Your PIN now">
          <PinInput value={current} onChange={setCurrent} autoFocus />
        </Field>
        {step === 'change' && (
          <>
            <Field label="New PIN">
              <PinInput value={pin} onChange={setPin} />
            </Field>
            <Field label="Type it again" error={mismatch ? "Those PINs don't match" : null}>
              <PinInput value={again} onChange={setAgain} />
            </Field>
          </>
        )}
        <Button
          type="submit"
          variant="primary"
          size="lg"
          block
          loading={busy}
          disabled={current.length < PIN_RULES.childMin || (step === 'change' && (pin.length < PIN_RULES.grownUpMin || pin !== again))}
        >
          {step === 'confirm' ? 'Continue' : 'Save my new PIN'}
        </Button>
        <SignOutInstead logout={logout} />
        <p className="muted auth__hint">Forgotten it? Ask another family admin for a reset link.</p>
      </form>
    </AuthFrame>
  );
}
