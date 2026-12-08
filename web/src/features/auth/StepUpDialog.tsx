/**
 * Step-up: on the wall display, a sensitive action (giving a medicine, anything with money, a restricted
 * smart-home control) needs to know who is doing it. The person picks themselves and enters their PIN,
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
import { useCallback, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, LockKeyhole } from 'lucide-react';
import type { ApiError, Member, StepUpGrant } from '@hearth/shared';
import { api, ApiRequestError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useMembers } from '../../lib/hooks';
import { Avatar, Button, EmptyState, Field, Modal, TextInput } from '../../ui';
import './auth.css';

export const STEP_UP_HEADER = 'X-Hearth-Step-Up';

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

  const ask = useCallback(
    (opts: StepUpOptions) =>
      new Promise<StepUpGrant | null>((resolve) => {
        const p = { opts, resolve };
        pendingRef.current = p;
        setPending(p);
      }),
    [],
  );

  const finish = useCallback((grant: StepUpGrant | null) => {
    const p = pendingRef.current;
    pendingRef.current = null;
    setPending(null);
    p?.resolve(grant);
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

  const dialog = pending ? <StepUpDialog key={pending.opts.title} {...pending.opts} onDone={finish} /> : null;
  return { run, dialog };
}

/** Pick a person, enter their PIN. Calls `onDone` with the grant, or null when closed. */
export function StepUpDialog({ title, adultsOnly, memberIds, onDone }: StepUpOptions & { onDone: (grant: StepUpGrant | null) => void }) {
  const members = useMembers();
  const [who, setWho] = useState<Member | null>(null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const allowed = members.filter((m) => (!adultsOnly || m.role !== 'child') && (!memberIds || memberIds.includes(m.id)));
  const choosable = allowed.filter((m) => m.hasPin);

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
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={() => onDone(null)} title={title} size="sm">
      {!who ? (
        <div className="stepup">
          <p className="muted">{adultsOnly ? 'A grown-up needs to do this. Who are you?' : 'Who is doing this?'}</p>
          {choosable.length === 0 ? (
            <EmptyState
              icon={<LockKeyhole size={28} />}
              title="Nobody here can do this yet"
              body="It needs someone with a PIN. Set one on your phone in Settings → Profile."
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
        <form className="stepup" onSubmit={submit}>
          <div className="auth__who">
            <Avatar member={who} size={64} />
          </div>
          <Field label={`${who.name}, enter your PIN`} error={error}>
            <TextInput
              className="auth__pin"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={8}
              placeholder="• • • •"
              value={pin}
              autoFocus
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            />
          </Field>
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
