import { useEffect, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, MapPin } from 'lucide-react';
import { PLACEHOLDERS, type AuthStatus, type DemoGuide, type GeocodeResult, type SetupInput } from '@hearth/shared';
import { api, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Avatar, Button, ColorPicker, EmojiPicker, Field, LoadingBlock, Logo, SegmentedControl, TextInput, toastError } from '../../ui';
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
      pattern="\d{4,8}"
      maxLength={8}
      placeholder="• • • •"
      value={value}
      autoFocus={autoFocus}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))}
    />
  );
}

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
  const { refresh } = useAuth();
  const [householdName, setHouseholdName] = useState('');
  const [name, setName] = useState('');
  const [avatar, setAvatar] = useState(AVATAR_OPTIONS[0]);
  const [color, setColor] = useState('#D9603B');
  const [pin, setPin] = useState('');
  const [place, setPlace] = useState('');
  const [picked, setPicked] = useState<GeocodeResult | null>(null);
  const [busy, setBusy] = useState(false);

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
      await api.post('/api/auth/setup', body);
      await refresh();
    } catch (err) {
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
        <Field label="Choose a PIN" hint="4 to 8 digits. You'll type it when you sign in, so nobody else can sign in as you. Avoid easy ones like 1234.">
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
        <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={!householdName.trim() || !name.trim() || pin.length < 4}>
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
      <p className="muted auth__hint">New phone? Ask a family admin for an invite link from Settings → Family.</p>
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
  const pinOk = ask === 'optional' ? pin.length === 0 || pin.length >= 4 : pin.length >= 4;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post('/api/auth/join', existing ? { code, ...(pin ? { pin } : {}) } : { code, member: { name: name.trim(), avatar, color, role, ...(pin ? { pin } : {}) } });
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
                ? '4 to 8 digits that only you know. Avoid easy ones like 1234 or 1111.'
                : '4 to 8 digits. Kids can sign in without one.'
          }
        >
          <PinInput value={pin} onChange={setPin} />
        </Field>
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
  const mismatch = again.length >= 4 && pin !== again;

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
        <Field label="Choose a PIN" hint="4 to 8 digits. Avoid easy ones like 1234, 1111 or 2580.">
          <PinInput value={pin} onChange={setPin} autoFocus />
        </Field>
        <Field label="Type it again" error={mismatch ? "Those PINs don't match" : null}>
          <PinInput value={again} onChange={setAgain} />
        </Field>
        <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={pin.length < 4 || pin !== again}>
          Save my PIN
        </Button>
        <Button variant="ghost" onClick={() => void logout()}>
          Sign out instead
        </Button>
      </form>
    </AuthFrame>
  );
}
