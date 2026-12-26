/**
 * "Confirm with your PIN": every security action (approving or removing a device, adding someone,
 * invites, PIN resets, children's PINs, roles, security settings) sends the admin's PIN with the
 * request itself. The server checks it every time; this only asks for it.
 *
 *   const done = await withParentPin({ title: 'Approve this phone?' }, (parentPin) => api.post(url, { parentPin }));
 *   if (done === null) return; // cancelled
 */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ShieldCheck } from 'lucide-react';
import { PIN_RULES } from '@homewick/shared';
import { ApiRequestError } from '../../lib/api';
import './auth.css';
import { Button, Field, Modal, TextInput } from '../../ui';

export interface ParentPinOptions {
  title: string;
  body?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
}

interface Pending extends ParentPinOptions {
  /** Tells one request's form from the next, so that each starts with the cursor in an empty box. */
  id: number;
  run: (pin: string) => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
}

let show: ((p: Pending) => void) | null = null;
let asked = 0;

/** With no answer for this long, the box can be closed again. */
export const PIN_WAIT_MS = 20_000;

/** Ask for the signed-in admin's PIN, then run `run` with it. Resolves to null if they cancel. */
export function withParentPin<T>(opts: ParentPinOptions, run: (parentPin: string) => Promise<T>): Promise<T | null> {
  return new Promise<T | null>((resolve, reject) => {
    if (!show) {
      reject(new Error('The PIN prompt is not ready yet. Try again.'));
      return;
    }
    show({ ...opts, id: ++asked, run, resolve: resolve as (v: unknown) => void, reject });
  });
}

/** For a change that only sometimes needs the PIN: send it, and ask only when the server says it needs one. */
export async function withParentPinIfAsked<T>(opts: ParentPinOptions, run: (parentPin?: string) => Promise<T>): Promise<T | null> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof ApiRequestError && err.code === 'parent_pin_required') return withParentPin(opts, run);
    throw err;
  }
}

/** Mounted once near the top of the app. */
export function ParentPinHost() {
  const [pending, setPending] = useState<Pending | null>(null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);
  /** The request the box on screen is for: an answer to any other one leaves the box alone. */
  const current = useRef<Pending | null>(null);
  /** Requests made while the box was taken, asked one after another. */
  const waiting = useRef<Pending[]>([]);
  const open = (p: Pending | null) => {
    current.current = p;
    setPin('');
    setError(null);
    setBusy(false);
    setPending(p);
  };
  show = (p) => {
    if (current.current) waiting.current.push(p);
    else open(p);
  };

  useEffect(() => {
    setSlow(false);
    if (!busy) return;
    const timer = window.setTimeout(() => setSlow(true), PIN_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [busy]);

  const done = () => open(waiting.current.shift() ?? null);

  // Once sent, the change cannot be called back. The box stays until the answer comes, and if none does, closing it
  // says that the change may still happen.
  const close = () => {
    if (!pending || (busy && !slow)) return;
    if (busy) pending.reject(new Error('No answer yet. It may still go through, so check before you try again.'));
    else pending.resolve(null);
    done();
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    const sent = pending;
    if (!sent || !pin || busy) return;
    setBusy(true);
    try {
      const result = await sent.run(pin);
      sent.resolve(result);
      if (current.current === sent) done();
    } catch (err) {
      if (current.current !== sent) return sent.reject(err);
      // A wrong PIN (or a pause after several) is answered here, so they can try again.
      if (err instanceof ApiRequestError && (err.code === 'wrong_pin' || err.code === 'locked' || err.code === 'parent_pin_required')) {
        setError(err.message);
        setPin('');
        setBusy(false);
      } else {
        sent.reject(err);
        done();
      }
    }
  }

  return (
    <Modal open={Boolean(pending)} onClose={close} title={pending?.title} size="sm">
      <form key={pending?.id} className="h-form parent-pin" onSubmit={submit}>
        <p className="parent-pin__why">
          <ShieldCheck size={18} aria-hidden /> {pending?.body ?? 'Confirm it’s you.'}
        </p>
        <Field label="Your PIN" error={error}>
          <TextInput
            type="password"
            inputMode="numeric"
            autoComplete="off"
            maxLength={PIN_RULES.max}
            value={pin}
            autoFocus
            aria-label="Your PIN"
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
          />
        </Field>
        <div className="parent-pin__actions">
          <Button onClick={close} disabled={busy && !slow}>
            Cancel
          </Button>
          <Button type="submit" variant={pending?.danger ? 'danger' : 'primary'} loading={busy} disabled={pin.length < 4}>
            {pending?.confirmLabel ?? 'Confirm'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
