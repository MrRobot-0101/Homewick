/**
 * Step-up: on the wall display, a sensitive action (giving a pet its medicine, turning on a light scene)
 * needs to know who is doing it. The person picks themselves and enters their PIN,
 * which buys one request within two minutes. See "Sign-in, step-up and wall displays" in docs/ARCHITECTURE.md.
 *
 *   const stepUp = useStepUp();
 *   …
 *   const done = await stepUp.run({ title: 'Give Biscuit his tablet', adultsOnly: true }, (client) =>
 *     client.post(`/api/pets/${id}/doses`, body));
 *   if (done === undefined) return;          // they closed the dialog
 *   …
 *   return <>{…}{stepUp.dialog}</>;
 *
 * On a phone or browser `run` simply calls through with the ordinary `api` (the person is already known).
 */
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, LockKeyhole } from 'lucide-react';
import { PIN_RULES, type ApiError, type Member, type StepUpGrant } from '@homewick/shared';
import { api, ApiRequestError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { noteChange } from '../../lib/freshness';
import { useMembers } from '../../lib/hooks';
import { Avatar, Button, EmptyState, Field, Modal, TextInput } from '../../ui';
import { PinPad, hasTouch } from './PinPad';
import './auth.css';

export const STEP_UP_HEADER = 'X-Homewick-Step-Up';

/** Left alone this long, the dialog closes: the next person at the screen starts afresh. */
export const STEP_UP_IDLE_MS = 25_000;

/** The calls a step-up action may make: the same shape as `api`, with the one-time header added. */
export type StepUpClient = Pick<typeof api, 'post' | 'patch' | 'put' | 'delete'>;

async function send<T>(method: string, path: string, headers: Record<string, string>, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: { ...headers, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiRequestError(0, 'offline', "Can't reach Homewick — check your connection");
  }
  // Every call made this way is a change (see lib/freshness).
  if (res.ok) noteChange(path);
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const err = data as ApiError | undefined;
    throw new ApiRequestError(res.status, err?.error ?? 'error', err?.message ?? `Request failed (${res.status})`);
  }
  return data as T;
}

/** A client that sends the step-up token with its one request. */
export function stepUpClient(token: string): StepUpClient {
  const h = { [STEP_UP_HEADER]: token };
  return {
    post: <T,>(path: string, body?: unknown) => send<T>('POST', path, h, body ?? {}),
    patch: <T,>(path: string, body?: unknown) => send<T>('PATCH', path, h, body ?? {}),
    put: <T,>(path: string, body?: unknown) => send<T>('PUT', path, h, body ?? {}),
    delete: <T = { ok: true },>(path: string) => send<T>('DELETE', path, h),
  } as StepUpClient;
}

export interface StepUpOptions {
  /** What is being done, shown at the top: "Give Biscuit his tablet". */
  title: string;
  /** Only grown-ups may do it (children are not offered). */
  adultsOnly?: boolean;
  /** Only these people may do it (for example, the grown-ups and the children allowed to give this medicine). */
  memberIds?: string[];
}

interface Pending {
  id: number;
  opts: StepUpOptions;
  resolve: (grant: StepUpGrant | null) => void;
}

/** Ask someone at the display who they are, for one action. */
export function useStepUp(): {
  run<T>(opts: StepUpOptions, action: (client: StepUpClient) => Promise<T>): Promise<T | undefined>;
  dialog: ReactNode;
} {
  const { isDisplay } = useAuth();
  const [pending, setPending] = useState<Pending | null>(null);
  const pendingRef = useRef<Pending | null>(null);

  const asked = useRef(0);

  const ask = useCallback(
    (opts: StepUpOptions) =>
      new Promise<StepUpGrant | null>((resolve) => {
        pendingRef.current?.resolve(null);
        const p = { id: ++asked.current, opts, resolve };
        pendingRef.current = p;
        setPending(p);
      }),
    [],
  );

  // An answer counts only for the request whose dialog gave it: a PIN check that comes back after that dialog was
  // closed is dropped, and never confirms whatever has been asked for since.
  const finish = useCallback((p: Pending, grant: StepUpGrant | null) => {
    if (pendingRef.current !== p) return;
    pendingRef.current = null;
    setPending(null);
    p.resolve(grant);
  }, []);

  const run = useCallback(
    async <T,>(opts: StepUpOptions, action: (client: StepUpClient) => Promise<T>): Promise<T | undefined> => {
      if (!isDisplay) return action(api);
      for (let attempt = 0; attempt < 2; attempt++) {
        const grant = await ask(opts);
        if (!grant) return undefined;
        try {
          return await action(stepUpClient(grant.token));
        } catch (err) {
          // Took too long, or used already: ask once more.
          if (err instanceof ApiRequestError && err.code === 'step_up_required' && attempt === 0) continue;
          throw err;
        }
      }
      return undefined;
    },
    [isDisplay, ask],
  );

  const dialog = pending ? <StepUpDialog key={pending.id} {...pending.opts} onDone={(grant) => finish(pending, grant)} /> : null;
  return { run, dialog };
}

/** Pick a person, enter their PIN. Calls `onDone` with the grant, or null when closed. */
export function StepUpDialog({ title, adultsOnly, memberIds, onDone }: StepUpOptions & { onDone: (grant: StepUpGrant | null) => void }) {
  const members = useMembers();
  const [who, setWho] = useState<Member | null>(null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pad] = useState(hasTouch);
  const pinBox = useRef<HTMLInputElement>(null);

  const allowed = members.filter((m) => (!adultsOnly || m.role !== 'child') && (!memberIds || memberIds.includes(m.id)));
  const choosable = allowed.filter((m) => m.hasPin);

  // A chosen person and typed digits do not wait for whoever walks past next. Every tap or keystroke starts the time again.
  const close = useRef(onDone);
  close.current = onDone;
  useEffect(() => {
    if (busy) return;
    const timer = window.setTimeout(() => close.current(null), STEP_UP_IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [who, pin, busy]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!who) return;
    setBusy(true);
    setError(null);
    try {
      const grant = await api.post<StepUpGrant>('/api/auth/step-up', { memberId: who.id, pin });
      onDone(grant);
    } catch (err) {
      setPin('');
      setError(err instanceof Error ? err.message : 'That did not work');
      // Pressing Confirm took the keyboard out of the box: put it back for the next try.
      pinBox.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={() => onDone(null)} title={title} size={pad && who ? 'md' : 'sm'}>
      {!who ? (
        <div className="stepup">
          <p className="muted">{adultsOnly ? 'A grown-up needs to do this. Who are you?' : 'Who is doing this?'}</p>
          {choosable.length === 0 ? (
            <EmptyState
              icon={<LockKeyhole size={28} />}
              title="Nobody here can do this yet"
              body="Set a PIN in Settings → Me first."
            />
          ) : (
            <div className="auth__members stepup__members">
              {choosable.map((m) => (
                <button key={m.id} type="button" className="auth__member" onClick={() => setWho(m)}>
                  <Avatar member={m} size={56} />
                  <span>{m.name}</span>
                </button>
              ))}
            </div>
          )}
          {allowed.length > choosable.length && choosable.length > 0 && <p className="muted stepup__note">Only people with a PIN are shown.</p>}
        </div>
      ) : (
        <form className={pad ? 'stepup stepup--pad' : 'stepup'} onSubmit={submit}>
          <div className="auth__who">
            <Avatar member={who} size={64} />
          </div>
          <Field label={`${who.name}, enter your PIN`} error={error}>
            <TextInput
              ref={pinBox}
              className="auth__pin"
              type="password"
              // With the pad up, the screen's own keyboard stays down. A real one still types here.
              inputMode={pad ? 'none' : 'numeric'}
              autoComplete="off"
              maxLength={PIN_RULES.max}
              placeholder="• • • •"
              value={pin}
              autoFocus
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            />
          </Field>
          {pad && <PinPad entered={pin.length} change={setPin} />}
          <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={pin.length < 4}>
            Confirm
          </Button>
          <Button
            variant="ghost"
            icon={<ArrowLeft size={18} />}
            onClick={() => {
              setWho(null);
              setPin('');
              setError(null);
            }}
          >
            Someone else
          </Button>
        </form>
      )}
    </Modal>
  );
}
