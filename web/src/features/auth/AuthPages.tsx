import { useEffect, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, KeyRound, MapPin, ShieldCheck, Smartphone, Tv } from 'lucide-react';
import { PIN_RULES, PLACEHOLDERS, type AuthStatus, type DemoGuide, type DeviceRequestResult, type GeocodeResult, type JoinResult, type Role, type SetupInput } from '@hearth/shared';
import { api, ApiRequestError, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Avatar, Button, ColorPicker, EmojiPicker, Field, LoadingBlock, Logo, SegmentedControl, TextInput, toast, toastError } from '../../ui';
import { DemoBadge, SimulatedTag } from '../demo';
import './auth.css';

export const AVATAR_OPTIONS = ['🦊', '🐻', '🦉', '🐙', '🦁', '🐼', '🦄', '🐢', '🐸', '🐧', '🦖', '🐝', '🌻', '🚀', '⚽', '🎸'];

function AuthFrame({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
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

function PinInput({ value, onChange, autoFocus }: { value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  return (
    <TextInput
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

/** The shortest PIN someone with this role may choose (grown-ups 6, children 4). */
export const minPin = (role: Role | undefined | null): number => (role === 'child' ? PIN_RULES.childMin : PIN_RULES.grownUpMin);
/** The rules, in plain words, for the hint under a PIN box. */
export const pinRulesText = (role: Role | undefined | null): string =>
  role === 'child'
    ? `${PIN_RULES.childMin} to ${PIN_RULES.max} digits.`
    : `${PIN_RULES.grownUpMin} to ${PIN_RULES.max} digits that only you know. Not an easy one like 123456, 111111 or 121212, and not a birthday.`;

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
  return (
    <section className="auth__demo" aria-labelledby="auth-demo-title">
      <h2 id="auth-demo-title">Demo household: who’s who</h2>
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
        <p>This demo starts at the welcome screens: set up a made-up household of your own.</p>
      )}
      {guide.people.some((p) => p.role === 'admin') && (
        <p>To see the wall display, sign in as the admin and open Settings → Wall display.</p>
      )}
      <p>
        Everything here is made up and every outside service is simulated.{' '}
        {guide.resetEveryHours && guide.nextResetAt
          ? `Your changes are wiped and the sample family comes back every ${guide.resetEveryHours === 1 ? 'hour' : `${guide.resetEveryHours} hours`}: next at ${resetTime(guide.nextResetAt, guide.timezone)}.`
          : 'Changes you make stay until whoever runs this demo resets it.'}
      </p>
    </section>
  );
}

/** First run: name the household, create the first (admin) member, set the home location. */
export function SetupPage() {
  const { refresh, status } = useAuth();
  const [householdName, setHouseholdName] = useState('');
  const [name, setName] = useState('');
  const [avatar, setAvatar] = useState(AVATAR_OPTIONS[0]);
  const [color, setColor] = useState('#D9603B');
  const [pin, setPin] = useState('');
  const [place, setPlace] = useState('');
  const [picked, setPicked] = useState<GeocodeResult | null>(null);
  const [busy, setBusy] = useState(false);
  // Only asked for when whoever installed Homewick set one (HEARTH_SETUP_TOKEN): the server says so.
  const [needsCode, setNeedsCode] = useState(Boolean(status.setupCodeRequired));
  const [setupToken, setSetupToken] = useState('');

  const search = useQuery({
    queryKey: ['geocode', place],
    queryFn: () => api.get<GeocodeResult[]>(`/api/geocode${qs({ q: place })}`).catch(() => [] as GeocodeResult[]),
    enabled: place.trim().length >= 3 && place !== picked?.name,
    staleTime: 600_000,
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const body: SetupInput = {
        householdName: householdName.trim(),
        member: { name: name.trim(), avatar, color, pin },
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...(picked ? { locationName: picked.name, latitude: picked.latitude, longitude: picked.longitude } : place ? { locationName: place } : {}),
      };
      await api.post('/api/auth/setup', { ...body, ...(setupToken ? { setupToken: setupToken.trim() } : {}) });
      await refresh();
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === 'setup_token') setNeedsCode(true);
      toastError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame title="Welcome to Homewick" subtitle="Let's set up your family hub. It takes a minute.">
      <form className="auth__form" onSubmit={submit}>
        <Field label="What should we call your household?">
          <TextInput value={householdName} onChange={(e) => setHouseholdName(e.target.value)} placeholder="The Robinsons" required maxLength={60} />
        </Field>
        <Field label="Your name" hint="You'll be the family admin. You can invite everyone else next.">
          <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Alex" required maxLength={40} />
        </Field>
        <Field label="Pick your avatar">
          <EmojiPicker value={avatar} onChange={setAvatar} options={AVATAR_OPTIONS} />
        </Field>
        <Field label="…and your colour">
          <ColorPicker value={color} onChange={setColor} />
        </Field>
        <Field label="Choose a PIN" hint={`${pinRulesText('admin')} You'll type it to sign in and to confirm security changes, like approving a new device.`}>
          <PinInput value={pin} onChange={setPin} />
        </Field>
        <Field label="Where's home?" hint="Town or postcode — used for weather, bin days and things to do nearby.">
          <TextInput
            value={place}
            onChange={(e) => {
              setPlace(e.target.value);
              setPicked(null);
            }}
            placeholder={PLACEHOLDERS.town}
          />
        </Field>
        {!picked && (search.data?.length ?? 0) > 0 && (
          <ul className="auth__places">
            {search.data!.slice(0, 5).map((r) => (
              <li key={`${r.latitude},${r.longitude}`}>
                <button
                  type="button"
                  onClick={() => {
                    setPicked(r);
                    setPlace(r.name);
                  }}
                >
                  <MapPin size={16} /> {r.name}
                  {r.simulated && <SimulatedTag title="A made-up place: demo mode searches a few fictional places instead of going online." />}
                </button>
              </li>
            ))}
          </ul>
        )}
        {needsCode && (
          <Field
            label="Setup code"
            hint={
              status.cloud
                ? 'It is in your Homewick Cloud welcome email. It makes sure only your family can claim this new hub.'
                : 'Whoever installed Homewick set a setup code, so that only your family can claim this new hub. Ask them for it.'
            }
          >
            <TextInput value={setupToken} onChange={(e) => setSetupToken(e.target.value)} autoComplete="off" required />
          </Field>
        )}
        <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={!householdName.trim() || !name.trim() || pin.length < minPin('admin')}>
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

  async function login(memberId: string, withPin?: string) {
    setBusy(true);
    try {
      await api.post('/api/auth/login', { memberId, pin: withPin });
      await refresh();
    } catch (err) {
      toastError(err);
      setPin('');
    } finally {
      setBusy(false);
    }
  }

  if (selected) {
    const demoPin = status.demoGuide?.people.find((p) => p.memberId === selected.id)?.pin ?? null;
    return (
      <AuthFrame title={`Hi ${selected.name}`} subtitle="Enter your PIN">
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
          <PinInput value={pin} onChange={setPin} autoFocus />
          {demoPin && (
            <p className="muted auth__hint auth__demo-hint">
              Demo household: {selected.name}’s PIN is <code>{demoPin}</code>.
            </p>
          )}
          <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={pin.length < 4}>
            Sign in
          </Button>
          <Button variant="ghost" icon={<ArrowLeft size={18} />} onClick={() => { setSelected(null); setPin(''); }}>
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
          Greyed out? That person hasn't chosen a PIN yet. A family admin can send them a sign-in link from Settings → Family. If no admin can sign in either, whoever looks after the Homewick server can make one (see “Troubleshooting” in the install guide).
        </p>
      )}
      <p className="muted auth__hint">New phone? It needs a parent’s approval first: open Homewick on it and follow the steps.</p>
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
}

/** Opened from an invite link/QR, or a PIN reset link: /join?code=… */
export function JoinPage() {
  const { refresh } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const code = params.get('code') ?? '';
  const invite = useQuery({
    queryKey: ['invite', code],
    queryFn: () => api.get<InviteInfo>(`/api/auth/invites/${encodeURIComponent(code)}`),
    retry: false,
  });
  const [name, setName] = useState('');
  const [avatar, setAvatar] = useState(AVATAR_OPTIONS[1]);
  const [color, setColor] = useState('#2F7F86');
  const [role, setRole] = useState<'adult' | 'child'>('adult');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    document.title = 'Join · Homewick';
  }, []);

  if (invite.isLoading) return <LoadingBlock />;
  if (invite.isError || !invite.data) {
    return (
      <AuthFrame title="This link has expired" subtitle="Links work once and only for a short while. Ask a family admin to send you a fresh one from Settings → Family.">
        <Button onClick={() => navigate('/')}>Go to sign in</Button>
      </AuthFrame>
    );
  }
  const existing = invite.data.member;
  const reset = invite.data.kind === 'reset';
  // What to ask for: a PIN they choose now, the PIN they already have, or (children) an optional one.
  const ask: InviteInfo['pin'] = existing ? invite.data.pin : role === 'adult' || invite.data.childPinsRequired ? 'new' : 'optional';
  const whoRole: Role = (existing?.role as Role | undefined) ?? role;
  const least = ask === 'existing' ? PIN_RULES.childMin : minPin(whoRole);
  const pinOk = ask === 'optional' ? pin.length === 0 || pin.length >= PIN_RULES.childMin : pin.length >= least;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const result = await api.post<JoinResult>('/api/auth/join', existing ? { code, ...(pin ? { pin } : {}) } : { code, member: { name: name.trim(), avatar, color, role, ...(pin ? { pin } : {}) } });
      // On a device the household has not approved yet, the next page says a parent has been asked.
      if (!result.session) toast('Done. Now a parent needs to approve this device.', 'success');
      await refresh();
      navigate('/', { replace: true });
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame
      title={reset ? 'Choose a new PIN' : `Join ${invite.data.householdName}`}
      subtitle={reset ? `For ${existing?.name ?? 'you'}. Your other devices will be signed out.` : existing ? `You're signing in as ${existing.name}.` : 'Tell us a little about you.'}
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
            <Field label="I'm a…">
              <SegmentedControl value={role} onChange={setRole} options={[{ value: 'adult', label: 'Grown-up' }, { value: 'child', label: 'Kid' }]} />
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
            ask === 'existing'
              ? 'The PIN you use to sign in to Homewick.'
              : ask === 'new'
                ? pinRulesText(whoRole)
                : `${PIN_RULES.childMin} to ${PIN_RULES.max} digits. Kids can sign in without one.`
          }
        >
          <PinInput value={pin} onChange={setPin} />
        </Field>
        {invite.data.needsApproval && (
          <p className="auth__notice">
            <ShieldCheck size={16} aria-hidden /> This device is new to your household, so a parent will be asked to approve it before it can be used.
          </p>
        )}
        <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={(!existing && !name.trim()) || !pinOk}>
          {reset ? 'Save my new PIN' : 'Join the family'}
        </Button>
      </form>
    </AuthFrame>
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
      await api.patch(`/api/members/${me.id}`, { pin });
      await refresh();
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame title="Set your PIN" subtitle={`${status.householdName} now asks ${me?.role === 'child' ? 'everyone' : 'every grown-up'} to have a PIN, so nobody else can sign in as you.`}>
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
        <Button variant="ghost" onClick={() => void logout()}>
          Sign out instead
        </Button>
      </form>
    </AuthFrame>
  );
}

/* ───────────────────────────── A device the household has not approved ───────────────────────────── */

const CODE_KEY = 'hearth-pair-code';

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

  // While a parent decides, check every few seconds: the moment they approve, this page moves on.
  useEffect(() => {
    if (device.status !== 'pending') return;
    const timer = setInterval(() => {
      void refresh();
      tick((n) => n + 1);
    }, 4000);
    return () => clearInterval(timer);
  }, [device.status, refresh]);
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
      toastError(err);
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
      <AuthFrame title="This wall display needs pairing again" subtitle="Its display settings were removed. A parent can remove it in Settings → Trusted devices on their phone, then pair it again here.">
        <Button onClick={() => void refresh()}>Check again</Button>
      </AuthFrame>
    );
  }

  if (device.status === 'pending') {
    const isCode = device.via === 'code';
    const display = device.kind === 'display';
    if (isCode && code) {
      return (
        <AuthFrame title={display ? 'Pair this wall display' : 'Ask a parent to approve this device'} subtitle="Show this code to a parent.">
          <div className="auth__code" aria-label={`Pairing code ${code.split('').join(' ')}`}>
            {code}
          </div>
          <ol className="auth__steps">
            <li>On a phone or computer your family already uses, a parent opens <strong>Settings → Trusted devices</strong>.</li>
            <li>They choose <strong>{display ? 'Pair a wall display' : 'Add a device'}</strong>, type this code and confirm with their PIN.</li>
            <li>This page moves on by itself as soon as they do.</li>
          </ol>
          <p className="muted auth__hint">The code works once, for {minutesLeft(device.expiresAt)}.</p>
          <Button variant="ghost" onClick={() => void cancel()} loading={busy}>
            Cancel
          </Button>
        </AuthFrame>
      );
    }
    if (device.via === 'migrated') {
      // Signed in before trusted devices: kept for a while, but a family admin must approve it now.
      return (
        <AuthFrame title="This device needs approving" subtitle="Homewick now asks a family admin to approve each phone, computer and wall display. This one was signed in before that.">
          <ol className="auth__steps">
            <li>A family admin opens <strong>Settings → Trusted devices</strong> on their own phone or computer.</li>
            <li>They approve this {display ? 'wall display' : 'device'} under <strong>Waiting for you</strong>, with their PIN.</li>
            <li>This page moves on by itself once they do{display ? '' : '; then sign in as usual'}.</li>
          </ol>
          <p className="muted auth__hint">It can be approved for the next {minutesLeft(device.expiresAt)}. After that, ask again with a code.</p>
          <Button variant="ghost" onClick={() => void cancel()} loading={busy}>
            Ask a different way
          </Button>
        </AuthFrame>
      );
    }
    return (
      <AuthFrame title="Waiting for a parent" subtitle={isCode ? 'This code is no longer shown here. Start again for a new one.' : 'A parent has been asked to approve this device. They can do it from the notification, or in Settings → Trusted devices.'}>
        {!isCode && <p className="muted auth__hint">This request lasts {minutesLeft(device.expiresAt)}. This page moves on by itself once it is approved.</p>}
        <Button variant="ghost" onClick={() => void cancel()} loading={busy}>
          {isCode ? 'Start again' : 'Cancel the request'}
        </Button>
      </AuthFrame>
    );
  }

  if (device.status === 'rejected' || device.status === 'expired' || device.status === 'revoked') {
    const title = device.status === 'rejected' ? 'A parent did not approve this device' : device.status === 'expired' ? 'The request ran out' : 'This device was removed';
    return (
      <AuthFrame title={title} subtitle="Nothing on this device was shared. You can ask again if you need to.">
        <Button variant="primary" onClick={() => void refresh()}>
          Start again
        </Button>
      </AuthFrame>
    );
  }

  if (mode === 'sign-in') {
    return (
      <AuthFrame title="Ask with your name and PIN" subtitle="A parent will still need to approve this device before it can be used.">
        <form
          className="auth__form"
          onSubmit={(e) => {
            e.preventDefault();
            void ask({ via: 'sign-in', name: name.trim(), pin });
          }}
        >
          <Field label="Your name" hint="As it is in your family's Homewick.">
            <TextInput value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" required maxLength={40} autoFocus />
          </Field>
          <Field label="Your PIN">
            <PinInput value={pin} onChange={setPin} />
          </Field>
          <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={!name.trim() || pin.length < PIN_RULES.childMin}>
            Ask a parent
          </Button>
          <Button variant="ghost" icon={<ArrowLeft size={18} />} onClick={() => setMode('choose')}>
            Back
          </Button>
        </form>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame title="This device needs approval" subtitle="To keep your family’s things private, a parent approves every new phone, tablet, computer and wall display before it can be used.">
      <div className="auth__choices">
        <button className="auth__choice" disabled={busy} onClick={() => void ask({ via: 'code', kind: 'member' })}>
          <Smartphone size={24} aria-hidden />
          <span>
            <strong>Show a code for a parent</strong>
            <small>The quickest way when a parent is with you.</small>
          </span>
        </button>
        <button className="auth__choice" disabled={busy} onClick={() => setMode('sign-in')}>
          <KeyRound size={24} aria-hidden />
          <span>
            <strong>Ask with my name and PIN</strong>
            <small>A parent gets a notification to approve or turn it down.</small>
          </span>
        </button>
        <button className="auth__choice" disabled={busy} onClick={() => void ask({ via: 'code', kind: 'display' })}>
          <Tv size={24} aria-hidden />
          <span>
            <strong>Set up as a wall display</strong>
            <small>For a screen in the kitchen or hall. It shows the family dashboard only.</small>
          </span>
        </button>
      </div>
      <p className="muted auth__hint">
        Got an invite or PIN reset link? Open it on this device instead. If no parent can use any device any more, whoever looks after the Homewick server can make a recovery link (see “Troubleshooting” in the install guide).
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
          ? 'Homewick now asks a family admin to approve each device. This one was signed in before that: type your PIN once to keep it. Nothing else changes.'
          : 'Homewick now protects parent features, like approving new devices, with a stronger PIN. Nothing else changes: everything your family has saved stays as it is.'
      }
    >
      <form className="auth__form" onSubmit={submit}>
        <div className="auth__who">
          <Avatar member={me} size={72} />
        </div>
        {!keptDevice && (
          <ul className="auth__rules">
            <li>At least {PIN_RULES.grownUpMin} digits (up to {PIN_RULES.max}).</li>
            <li>Not easy to guess: no 123456, 111111, 121212 or similar.</li>
            <li>Not someone’s birthday in your family.</li>
          </ul>
        )}
        <Field label="Your PIN now" hint={step === 'confirm' ? 'First, type the PIN you use today.' : undefined}>
          <PinInput value={current} onChange={setCurrent} autoFocus />
        </Field>
        {step === 'change' && (
          <>
            <Field label="New PIN" hint="Your PIN now is too short or too easy to guess.">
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
        <Button variant="ghost" onClick={() => void logout()}>
          Sign out instead
        </Button>
        <p className="muted auth__hint">Forgotten it? Another parent can send you a PIN reset link from Settings → Family.</p>
      </form>
    </AuthFrame>
  );
}
