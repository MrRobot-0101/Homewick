/**
 * "Confirm with your PIN": every security action (approving or removing a device, adding someone,
 * invites, PIN resets, children's PINs, roles, security settings) sends the admin's PIN with the
 * request itself. The server checks it every time; this only asks for it.
 *
 *   const done = await withParentPin({ title: 'Approve this phone?' }, (parentPin) => api.post(url, { parentPin }));
 *   if (done === null) return; // cancelled
 */
import { useState, type FormEvent, type ReactNode } from 'react';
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
  run: (pin: string) => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
}

let show: ((p: Pending) => void) | null = null;

/** Ask for the signed-in admin's PIN, then run `run` with it. Resolves to null if they cancel. */
export function withParentPin<T>(opts: ParentPinOptions, run: (parentPin: string) => Promise<T>): Promise<T | null> {
  return new Promise<T | null>((resolve, reject) => {
    if (!show) {
      reject(new Error('The PIN prompt is not ready yet. Try again.'));
      return;
    }
    show({ ...opts, run, resolve: resolve as (v: unknown) => void, reject });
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
  show = (p) => {
    setPin('');
    setError(null);
    setPending(p);
  };

  const close = (value: unknown) => {
    pending?.resolve(value);
    setPending(null);
    setPin('');
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!pending || !pin) return;
    setBusy(true);
    try {
      const result = await pending.run(pin);
      pending.resolve(result);
      setPending(null);
      setPin('');
    } catch (err) {
      // A wrong PIN (or a pause after several) is answered here, so they can try again.
      if (err instanceof ApiRequestError && (err.code === 'wrong_pin' || err.code === 'locked' || err.code === 'parent_pin_required')) {
        setError(err.message);
        setPin('');
      } else {
        pending.reject(err);
        setPending(null);
        setPin('');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={Boolean(pending)} onClose={() => close(null)} title={pending?.title} size="sm">
      <form className="h-form parent-pin" onSubmit={submit}>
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
          <Button onClick={() => close(null)}>Cancel</Button>
          <Button type="submit" variant={pending?.danger ? 'danger' : 'primary'} loading={busy} disabled={pin.length < 4}>
            {pending?.confirmLabel ?? 'Confirm'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
