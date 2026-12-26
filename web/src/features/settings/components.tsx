/** Small building blocks shared by the settings sections. */
import { createContext, useContext, useEffect, useId, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import clsx from 'clsx';
import QRCode from 'qrcode';
import { Check, CircleAlert, Copy, Eye, EyeOff, Info, Lock, Share2 } from 'lucide-react';
import { Button, Card, IconButton, Spinner, TextInput, toast } from '../../ui';
import { rebase } from './draft';

/* ───────── Hooks ───────── */

/** True while the media query matches (re-renders on change). */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatches(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return matches;
}

export interface Draft<T> {
  value: T;
  /** Merge a partial change into the draft. */
  set(patch: Partial<T>): void;
  /** Replace the whole draft (e.g. with what the server just saved). */
  replace(next: T): void;
  /** Throw away edits and go back to the saved values. */
  reset(): void;
  dirty: boolean;
}

/**
 * Editable copy of server data. Each field follows `source` while untouched; the
 * user's own edits are kept if the data is refetched underneath them (realtime updates).
 */
export function useDraft<T extends object>(source: T): Draft<T> {
  const sourceKey = JSON.stringify(source);
  const [draft, setDraft] = useState(source);
  const [base, setBase] = useState(source);
  if (sourceKey !== JSON.stringify(base)) {
    setDraft((d) => rebase(d, base, source));
    setBase(source);
  }
  return {
    value: draft,
    set: (patch) => setDraft((d) => ({ ...d, ...patch })),
    replace: setDraft,
    reset: () => setDraft(source),
    dirty: JSON.stringify(draft) !== sourceKey,
  };
}

/**
 * A form on screen with changes not saved yet, for a page around it that moves on (Finish setting up):
 * `save` saves them and resolves true once they are saved.
 */
export interface UnsavedForm {
  dirty: boolean;
  save: () => Promise<boolean>;
}
export const UnsavedFormContext = createContext<MutableRefObject<UnsavedForm | null> | null>(null);

/** Tell the page around this form (if it asks) whether it has unsaved changes, and how to save them. */
export function useReportUnsaved(dirty: boolean, save: () => Promise<boolean>): void {
  const ref = useContext(UnsavedFormContext);
  useEffect(() => {
    if (!ref) return;
    const mine: UnsavedForm = { dirty, save };
    ref.current = mine;
    return () => {
      if (ref.current === mine) ref.current = null;
    };
  });
}

/* ───────── Surfaces ───────── */

/** The card a section's fields and rows sit on. `flush` drops the padding (for full-width link rows). */
export function Panel({ children, flush, className }: { children: ReactNode; flush?: boolean; className?: string }) {
  return (
    <Card padded={!flush} className={clsx('set-card', flush && 'set-card--flush', className)}>
      {children}
    </Card>
  );
}

/* ───────── Form bits ───────── */

/**
 * Like the UI kit's Field, but a plain group rather than a <label> — for
 * pickers and segmented controls, where a wrapping label would forward taps on
 * the caption to the first button inside.
 */
export function FormGroup({ label, hint, error, children }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <div className="h-field set-group" role="group" aria-labelledby={id}>
      <span className="h-field__label" id={id}>
        {label}
      </span>
      {children}
      {error ? <span className="h-field__error">{error}</span> : hint ? <span className="h-field__hint">{hint}</span> : null}
    </div>
  );
}

/** Digits-only PIN box. */
export function PinField({ value, onChange, placeholder = '4–12 digits', autoFocus, 'aria-label': ariaLabel }: { value: string; onChange: (v: string) => void; placeholder?: string; autoFocus?: boolean; 'aria-label'?: string }) {
  return (
    <TextInput
      className="set-pin"
      type="password"
      inputMode="numeric"
      autoComplete="new-password"
      maxLength={12}
      placeholder={placeholder}
      value={value}
      autoFocus={autoFocus}
      aria-label={ariaLabel}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))}
    />
  );
}

/**
 * Returns a message when the PIN is the wrong length, otherwise null. An empty PIN is fine (means "no PIN").
 * Grown-ups need 6 to 12 digits, children 4 to 12. (The server also refuses easy-to-guess grown-up PINs.)
 */
export function pinProblem(pin: string, grownUp = false): string | null {
  if (!pin) return null;
  const min = grownUp ? 6 : 4;
  return new RegExp(`^\\d{${min},12}$`).test(pin) ? null : `A PIN is ${min} to 12 digits.`;
}

/** Password-style input with a show/hide toggle, for API keys. */
export function SecretInput({ value, onChange, placeholder, disabled, id }: { value: string; onChange: (v: string) => void; placeholder?: string; disabled?: boolean; id?: string }) {
  const [shown, setShown] = useState(false);
  return (
    <span className="set-secret">
      <TextInput
        id={id}
        type={shown ? 'text' : 'password'}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
      />
      <IconButton label={shown ? 'Hide key' : 'Show key'} aria-pressed={shown} onClick={() => setShown((s) => !s)}>
        {shown ? <EyeOff size={18} /> : <Eye size={18} />}
      </IconButton>
    </span>
  );
}

/** Footer of an explicitly-saved form: Save on the right, with an unsaved-changes hint. */
export function SaveRow({ dirty, saving, disabled, onDiscard, label = 'Save', children }: { dirty: boolean; saving: boolean; disabled?: boolean; onDiscard?: () => void; label?: string; children?: ReactNode }) {
  return (
    <div className="set-save">
      <div className="set-save__note">{children ?? (dirty ? <span className="muted">You have unsaved changes.</span> : null)}</div>
      {dirty && onDiscard && (
        <Button variant="ghost" onClick={onDiscard} disabled={saving}>
          Discard
        </Button>
      )}
      <Button type="submit" variant="primary" loading={saving} disabled={!dirty || disabled}>
        {label}
      </Button>
    </div>
  );
}

/* ───────── Status and notes ───────── */

export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info';

export function Pill({ tone = 'neutral', icon, children }: { tone?: Tone; icon?: ReactNode; children: ReactNode }) {
  return (
    <span className={clsx('set-pill', `set-pill--${tone}`)}>
      {icon}
      {children}
    </span>
  );
}

export function Notice({ tone = 'info', icon, title, children }: { tone?: Tone; icon?: ReactNode; title?: ReactNode; children?: ReactNode }) {
  return (
    <div className={clsx('set-notice', `set-notice--${tone}`)}>
      <span className="set-notice__icon">{icon ?? (tone === 'warning' || tone === 'danger' ? <CircleAlert size={18} /> : <Info size={18} />)}</span>
      <div className="set-notice__text">
        {title && <strong>{title}</strong>}
        {children && <span>{children}</span>}
      </div>
    </div>
  );
}

/** "Only an admin can change this" explanation, naming who to ask. */
export function AdminOnlyNotice({ admins, what }: { admins: string[]; what: string }) {
  const who = admins.length ? formatList(admins) : 'a family admin';
  return (
    <Notice tone="neutral" icon={<Lock size={18} />} title="Admins only">
      Only a family admin can {what}. Ask {who}.
    </Notice>
  );
}

/** Small "Saving… / Saved" marker for sections that save as you go. */
export function AutosaveStatus({ state }: { state: 'idle' | 'saving' | 'saved' }) {
  if (state === 'idle') return null;
  return (
    <span className="set-autosave" role="status">
      {state === 'saving' ? <Spinner size={14} /> : <Check size={16} />}
      {state === 'saving' ? 'Saving…' : 'Saved'}
    </span>
  );
}

export function ErrorNote({ message, onRetry }: { message?: string; onRetry?: () => void }) {
  return (
    <div className="set-error">
      <Notice tone="danger" title="That didn't load">
        {message ?? 'Something went wrong.'}
      </Notice>
      {onRetry && (
        <Button size="sm" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

/** "Sam", "Sam and Alex", "Sam, Alex and Jo". */
export function formatList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/* ───────── Links to hand to another device ───────── */

/** Copy text: the Clipboard API where it exists, else the older copy command (plain http, the Android app). */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/** A read-only link with a Copy button. Selecting the text by hand always works too. */
export function CopyLink({ url, label = 'Link' }: { url: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number>();
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy() {
    if (await copyText(url)) {
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 2000);
    } else {
      toast('Could not copy — press and hold the link to copy it instead', 'error');
    }
  }

  return (
    <div className="set-copy">
      <input className="h-input set-copy__url" readOnly value={url} aria-label={label} onFocus={(e) => e.currentTarget.select()} />
      <Button variant={copied ? 'secondary' : 'primary'} icon={copied ? <Check size={18} /> : <Copy size={18} />} onClick={copy}>
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}

/** QR code for a URL, drawn locally with the `qrcode` package (always dark-on-white so cameras can read it). */
export function QrCode({ value, size = 220, label }: { value: string; size?: number; label: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setSrc(null);
    setFailed(false);
    QRCode.toDataURL(value, { width: size * 2, margin: 2, errorCorrectionLevel: 'M' })
      .then((url) => live && setSrc(url))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [value, size]);

  return (
    <div className="set-qr" style={{ width: size, height: size }}>
      {src ? <img src={src} width={size} height={size} alt={label} /> : failed ? <span className="muted">Couldn't draw the QR code — use the link instead.</span> : <Spinner />}
    </div>
  );
}

/** QR + copyable link + native share (where the browser offers it). */
export function LinkHandover({ url, qrLabel, shareTitle, shareText, children }: { url: string; qrLabel: string; shareTitle: string; shareText: string; children?: ReactNode }) {
  const canShare = typeof navigator.share === 'function';

  async function share() {
    try {
      await navigator.share({ title: shareTitle, text: shareText, url });
    } catch (err) {
      // Closing the share sheet rejects with AbortError — that's not a failure.
      if (!(err instanceof DOMException && err.name === 'AbortError')) toast("Couldn't open sharing — copy the link instead", 'error');
    }
  }

  return (
    <div className="set-handover">
      <QrCode value={url} label={qrLabel} />
      <div className="set-handover__side">
        {children}
        <CopyLink url={url} />
        {canShare && (
          <Button icon={<Share2 size={18} />} onClick={share} block>
            Share link…
          </Button>
        )}
      </div>
    </div>
  );
}
