/**
 * Homewick UI kit. Import everything from '../../ui' (or '@/ui' is NOT configured — use relative paths).
 * Keep feature CSS in the feature folder and build on these primitives + tokens.
 */
import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { Check, Plus, X } from 'lucide-react';
import { contrastRatio, type ID, type Member } from '@homewick/shared';
import { useMembers } from '../lib/hooks';
import { onSessionOwner, sessionOwner } from '../lib/sessionOwner';
import { ColorWheel } from './ColorWheel';
import './ui.css';

export { Logo, type LogoProps } from './Logo';

/* ───────── Buttons ───────── */

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  icon?: ReactNode;
  loading?: boolean;
  block?: boolean;
}
export function Button({ variant = 'secondary', size = 'md', icon, loading, block, className, children, disabled, type = 'button', ...rest }: ButtonProps) {
  return (
    <button type={type} className={clsx('h-btn', `h-btn--${variant}`, `h-btn--${size}`, block && 'h-btn--block', className)} disabled={disabled || loading} {...rest}>
      {loading ? <Spinner size={16} /> : icon}
      {children && <span>{children}</span>}
    </button>
  );
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Accessible name (required). */
  label: string;
  variant?: 'ghost' | 'solid' | 'accent';
  size?: 'sm' | 'md' | 'lg';
}
export function IconButton({ label, variant = 'ghost', size = 'md', className, children, type = 'button', ...rest }: IconButtonProps) {
  return (
    <button type={type} aria-label={label} title={label} className={clsx('h-iconbtn', `h-iconbtn--${variant}`, `h-iconbtn--${size}`, className)} {...rest}>
      {children}
    </button>
  );
}

/* ───────── Layout ───────── */

export function Card({ className, children, onClick, style, padded = true }: { className?: string; children: ReactNode; onClick?: () => void; style?: CSSProperties; padded?: boolean }) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag className={clsx('h-card', padded && 'h-card--padded', onClick && 'h-card--clickable', className)} onClick={onClick} style={style}>
      {children}
    </Tag>
  );
}

/** Standard page wrapper: title row + scrolling content, centred to --content-max. */
export function Page({ title, subtitle, actions, children, className, wide }: { title?: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; wide?: boolean }) {
  return (
    <div className={clsx('h-page', wide && 'h-page--wide', className)}>
      {(title || actions) && (
        <header className="h-page__header">
          <div className="h-page__titles">
            {title && <h1>{title}</h1>}
            {subtitle && <p className="muted">{subtitle}</p>}
          </div>
          {actions && <div className="h-page__actions">{actions}</div>}
        </header>
      )}
      <HeadingLevel level={2}>{children}</HeadingLevel>
    </div>
  );
}

/* ───────── Headings ─────────
 * One h1 per page, then no skipped levels. Section titles and empty states take their level from where they
 * sit: h2 on a page (under its h1), h3 in a dialog (under its h2 title). Their look stays the same at any level. */

export type HeadingLevelValue = 1 | 2 | 3 | 4;
const HeadingLevelCtx = createContext<HeadingLevelValue>(3);

/** Sets the level for section titles and empty states inside it. */
export function HeadingLevel({ level, children }: { level: HeadingLevelValue; children: ReactNode }) {
  return <HeadingLevelCtx.Provider value={level}>{children}</HeadingLevelCtx.Provider>;
}

/** The heading level for a section title at this point of the page. */
export const useHeadingLevel = () => useContext(HeadingLevelCtx);

/** The element for a heading here: a section title's level, or `below` levels under it (a card inside a section). */
export function useHeadingTag(below = 0): 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' {
  const level = Math.min(6, useHeadingLevel() + below);
  return `h${level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
}

const HEADING_TAGS = { 1: 'h1', 2: 'h2', 3: 'h3', 4: 'h4' } as const;

export function SectionTitle({ children, action, level }: { children: ReactNode; action?: ReactNode; level?: HeadingLevelValue }) {
  const inherited = useHeadingLevel();
  const Tag = HEADING_TAGS[level ?? inherited];
  return (
    <div className="h-section-title">
      <Tag>{children}</Tag>
      {action}
    </div>
  );
}

export function EmptyState({ icon, title, body, action, level }: { icon?: ReactNode; title: string; body?: ReactNode; action?: ReactNode; level?: HeadingLevelValue }) {
  const inherited = useHeadingLevel();
  const Tag = HEADING_TAGS[level ?? inherited];
  return (
    <div className="h-empty">
      {icon && <div className="h-empty__icon">{icon}</div>}
      <Tag className="h-empty__title">{title}</Tag>
      {body && <p className="muted">{body}</p>}
      {action}
    </div>
  );
}

export function Spinner({ size = 22 }: { size?: number }) {
  return <span className="h-spinner" style={{ width: size, height: size }} role="status" aria-label="Loading" />;
}

export function LoadingBlock({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="h-loading">
      <Spinner />
      <span className="muted">{label}</span>
    </div>
  );
}

/* ───────── Modal (bottom sheet on phones, dialog on larger screens) ───────── */

let scrollLocks = 0;
let overflowBefore = '';

/**
 * Stop the page behind from scrolling while something covers it. Returns the release. Counted, so that things closing
 * in any order (a question over an editor, both at once) leave the page as it was before the first one opened.
 */
export function lockScroll(): () => void {
  if (scrollLocks++ === 0) {
    overflowBefore = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    if (--scrollLocks === 0) document.body.style.overflow = overflowBefore;
  };
}

export function Modal({ open, onClose, title, children, footer, size = 'md' }: { open: boolean; onClose: () => void; title?: ReactNode; children: ReactNode; footer?: ReactNode; size?: 'sm' | 'md' | 'lg' }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // Keep the latest onClose without re-running the effect: callers often pass an inline
  // function, and re-focusing the dialog on every render would steal focus from inputs.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // A layout effect, so focus is handed back in the same step that removes the dialog. After a paint is too late:
  // on a slow device the keyboard was left on nothing for up to a third of a second.
  useLayoutEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      const dialog = ref.current;
      if (!dialog) return;
      // Only the top-most dialog reacts (a confirm can sit over an editor).
      const all = document.querySelectorAll('.h-modal');
      if (all[all.length - 1] !== dialog) return;
      if (e.key === 'Escape') {
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      // Keep Tab inside the dialog.
      const items = Array.from(
        dialog.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'),
      ).filter((el) => el.offsetParent !== null);
      if (!items.length) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === dialog)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      } else if (!dialog.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    const unlock = lockScroll();
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      unlock();
      // Hand focus back to whatever opened the dialog. A dialog opened by a link from another page (Today's
      // "Add event") has no opener left: start from the page's own content rather than the top of the menus.
      if (opener && opener !== document.body && document.contains(opener)) opener.focus({ preventScroll: true });
      else document.getElementById('main')?.focus({ preventScroll: true });
    };
  }, [open]);
  if (!open) return null;
  // A <div>, not <header>/<footer>: inside a dialog those would read as extra page-wide banner landmarks.
  return createPortal(
    <div className="h-modal__backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={clsx('h-modal', `h-modal--${size}`)} role="dialog" aria-modal="true" aria-labelledby={title ? titleId : undefined} aria-label={title ? undefined : 'Dialog'} tabIndex={-1} ref={ref}>
        <div className="h-modal__header">
          <h2 id={titleId}>{title}</h2>
          <IconButton label="Close" onClick={onClose}>
            <X size={20} />
          </IconButton>
        </div>
        <div className="h-modal__body">
          <HeadingLevel level={3}>{children}</HeadingLevel>
        </div>
        {footer && <div className="h-modal__footer">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/* ───────── Form controls ───────── */

export function Field({ label, hint, error, children }: { label?: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode }) {
  return (
    <label className="h-field">
      {label && <span className="h-field__label">{label}</span>}
      {children}
      {!error && hint ? <span className="h-field__hint">{hint}</span> : null}
      {/* Always there, so a screen reader hears an error as soon as it appears. */}
      <span className="h-field__live" aria-live="polite">
        {error ? <span className="h-field__error">{error}</span> : null}
      </span>
    </label>
  );
}
export const TextInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function TextInput({ className, ...p }, ref) {
  return <input ref={ref} className={clsx('h-input', className)} {...p} />;
});
export const TextArea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function TextArea({ className, ...p }, ref) {
  return <textarea ref={ref} className={clsx('h-input h-textarea', className)} {...p} />;
});
export const Select = ({ className, children, ...p }: SelectHTMLAttributes<HTMLSelectElement>) => (
  <select className={clsx('h-input h-select', className)} {...p}>
    {children}
  </select>
);

export function Switch({ checked, onChange, label, description, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; description?: ReactNode; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="h-switch">
      <div className="h-switch__text">
        <label htmlFor={id}>{label}</label>
        {description && <span className="muted">{description}</span>}
      </div>
      <button id={id} type="button" role="switch" aria-checked={checked} disabled={disabled} className={clsx('h-switch__track', checked && 'is-on')} onClick={() => onChange(!checked)}>
        <span className="h-switch__thumb" />
      </button>
    </div>
  );
}

export function Checkbox({ checked, onChange, label, color, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; color?: string; disabled?: boolean }) {
  return (
    <label className={clsx('h-check', checked && 'is-on')} style={color ? ({ '--check-color': color, '--check-ink': '#fff' } as CSSProperties) : undefined}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="h-check__box">{checked && <Check size={14} strokeWidth={3} />}</span>
      {label && <span className="h-check__label">{label}</span>}
    </label>
  );
}

export function SegmentedControl<T extends string>({ options, value, onChange, size = 'md' }: { options: { value: T; label: ReactNode }[]; value: T; onChange: (v: T) => void; size?: 'sm' | 'md' }) {
  return (
    <div className={clsx('h-segmented', `h-segmented--${size}`)} role="tablist">
      {options.map((o) => (
        <button key={o.value} type="button" role="tab" aria-selected={o.value === value} className={clsx(o.value === value && 'is-active')} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Chip({ children, selected, color, onClick, icon }: { children: ReactNode; selected?: boolean; color?: string; onClick?: () => void; icon?: ReactNode }) {
  const Tag = onClick ? 'button' : 'span';
  return (
    <Tag type={onClick ? 'button' : undefined} className={clsx('h-chip', selected && 'is-selected', onClick && 'h-chip--clickable')} style={color ? ({ '--chip-color': color } as CSSProperties) : undefined} onClick={onClick}>
      {color && <span className="h-chip__dot" />}
      {icon}
      {children}
    </Tag>
  );
}

/**
 * The colours offered for categories, people, trips and the like. The first ten are the originals and keep their order
 * (new people and categories take the first one not in use); the rest were added in 0.9.7. All are mid-tones, so they
 * show as a dot or bar on light and dark screens alike. Anything else can be chosen on the colour wheel.
 */
export const SWATCHES = [
  '#D9603B', '#C2912B', '#3E8E5A', '#2F7F86', '#4A6FC4', '#8A5CB8', '#C74B7A', '#7A6A58', '#1E2430', '#6B8E23',
  '#C93B3B', '#E5735F', '#E39B2D', '#8DB33A', '#3FB28A', '#2E6B3F', '#3D9BD6', '#2C3E7A', '#5B4FC4', '#A98BD9',
  '#B53FA0', '#E07A9A', '#5E6B7A', '#B59A6D',
];
/** What a screen reader says for each colour, instead of a hex code. */
const SWATCH_NAMES: Record<string, string> = {
  '#d9603b': 'Orange',
  '#c2912b': 'Gold',
  '#3e8e5a': 'Green',
  '#2f7f86': 'Teal',
  '#4a6fc4': 'Blue',
  '#8a5cb8': 'Purple',
  '#c74b7a': 'Pink',
  '#7a6a58': 'Brown',
  '#1e2430': 'Charcoal',
  '#6b8e23': 'Olive',
  '#c93b3b': 'Red',
  '#e5735f': 'Coral',
  '#e39b2d': 'Amber',
  '#8db33a': 'Lime',
  '#3fb28a': 'Mint',
  '#2e6b3f': 'Forest green',
  '#3d9bd6': 'Sky blue',
  '#2c3e7a': 'Navy',
  '#5b4fc4': 'Indigo',
  '#a98bd9': 'Lavender',
  '#b53fa0': 'Magenta',
  '#e07a9a': 'Rose',
  '#5e6b7a': 'Slate',
  '#b59a6d': 'Sand',
  // Bin colours (Settings → Bins).
  '#2b2f36': 'Black',
  '#6b7280': 'Grey',
  '#2f6fb5': 'Blue',
  '#7a5230': 'Brown',
  '#c23b3b': 'Red',
  '#e0a21a': 'Yellow',
};
export const colourName = (c: string) => SWATCH_NAMES[c.toLowerCase()] ?? 'Custom colour';

/** White on dark colours, near-black on light ones, for the tick on a chosen swatch. */
const tickOn = (c: string) => (contrastRatio(c, '#ffffff') >= 2.6 ? '#fff' : '#1e2430');

/**
 * Swatches plus a colour wheel for anything else. A colour that isn't one of the swatches (chosen on the wheel
 * earlier) is shown first, chosen, so it can be kept.
 */
export function ColorPicker({ value, onChange, colors = SWATCHES, custom = true }: { value: string; onChange: (c: string) => void; colors?: string[]; custom?: boolean }) {
  const [wheel, setWheel] = useState(false);
  const current = value?.toLowerCase() ?? '';
  const shown = current && !colors.some((c) => c.toLowerCase() === current) ? [value, ...colors] : colors;
  return (
    <div className="h-colorpicker">
      <div className="h-swatches" role="radiogroup" aria-label="Colour">
        {shown.map((c) => {
          const on = c.toLowerCase() === current;
          return (
            <button key={c} type="button" role="radio" aria-checked={on} aria-label={colourName(c)} title={colourName(c)} className="h-swatch" style={{ background: c }} onClick={() => onChange(c)}>
              {on && <Check size={16} color={tickOn(c)} strokeWidth={3} />}
            </button>
          );
        })}
        {custom && (
          <button type="button" className="h-swatch h-swatch--wheel" aria-label="Choose any colour" title="Choose any colour" aria-expanded={wheel} onClick={() => setWheel((w) => !w)}>
            <Plus size={16} strokeWidth={3} aria-hidden="true" />
          </button>
        )}
      </div>
      {custom && wheel && (
        <ColorWheel
          value={value}
          onCancel={() => setWheel(false)}
          onPick={(c) => {
            onChange(c.toUpperCase());
            setWheel(false);
          }}
        />
      )}
    </div>
  );
}

export function EmojiPicker({ value, onChange, options }: { value: string; onChange: (e: string) => void; options: string[] }) {
  return (
    <div className="h-emojis" role="radiogroup" aria-label="Icon">
      {options.map((e) => (
        <button key={e} type="button" role="radio" aria-checked={e === value} className={clsx('h-emoji', e === value && 'is-selected')} onClick={() => onChange(e)}>
          {e}
        </button>
      ))}
    </div>
  );
}

/* ───────── People ───────── */

export function Avatar({ member, size = 32, ring }: { member: Pick<Member, 'name' | 'color' | 'avatar'> | null | undefined; size?: number; ring?: boolean }) {
  if (!member) return <span className="h-avatar h-avatar--empty" style={{ width: size, height: size, fontSize: size * 0.5 }}>👪</span>;
  return (
    <span className={clsx('h-avatar', ring && 'h-avatar--ring')} title={member.name} style={{ width: size, height: size, fontSize: size * 0.56, background: `color-mix(in srgb, ${member.color} 22%, var(--surface))`, borderColor: member.color }}>
      {member.avatar}
    </span>
  );
}

export function AvatarStack({ memberIds, size = 24, max = 4 }: { memberIds: ID[]; size?: number; max?: number }) {
  const members = useMembers().filter((m) => memberIds.includes(m.id));
  if (!members.length) return null;
  return (
    <span className="h-avatar-stack">
      {members.slice(0, max).map((m) => (
        <Avatar key={m.id} member={m} size={size} />
      ))}
      {members.length > max && <span className="h-avatar-stack__more" style={{ height: size, minWidth: size }}>+{members.length - max}</span>}
    </span>
  );
}

/** Pick one or several family members. With `multiple`, an empty selection means "everyone". `grownUpsOnly` offers only the grown-ups. */
export function MemberPicker(
  props: ({ multiple: true; value: ID[]; onChange: (ids: ID[]) => void; allowNone?: never } | { multiple?: false; value: ID | null; onChange: (id: ID | null) => void; allowNone?: boolean }) & { grownUpsOnly?: boolean },
) {
  const all = useMembers();
  const members = props.grownUpsOnly ? all.filter((m) => m.role !== 'child') : all;
  const selected = props.multiple ? props.value : props.value ? [props.value] : [];
  const toggle = (id: ID) => {
    if (props.multiple) props.onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
    else props.onChange(props.value === id && props.allowNone !== false ? null : id);
  };
  return (
    <div className="h-memberpicker">
      {members.map((m) => (
        <button key={m.id} type="button" aria-pressed={selected.includes(m.id)} className={clsx('h-memberpicker__item', selected.includes(m.id) && 'is-selected')} style={{ '--member-color': m.color } as CSSProperties} onClick={() => toggle(m.id)}>
          <Avatar member={m} size={36} />
          <span>{m.name}</span>
        </button>
      ))}
    </div>
  );
}

/* ───────── Toasts & confirm ───────── */

type ToastKind = 'info' | 'success' | 'error';
interface ToastItem { id: number; message: string; kind: ToastKind }
interface ConfirmOptions { title: string; body?: ReactNode; confirmLabel?: string; cancelLabel?: string; danger?: boolean }

let pushToast: (message: string, kind?: ToastKind) => void = () => {};
let askConfirm: (o: ConfirmOptions) => Promise<boolean> = async () => false;

/** Show a transient message from anywhere: `toast('Saved', 'success')`. */
export const toast = (message: string, kind: ToastKind = 'info') => pushToast(message, kind);
/** Promise-based confirm dialog: `if (await confirmDialog({ title: 'Delete event?', danger: true })) …`. */
export const confirmDialog = (o: ConfirmOptions) => askConfirm(o);
/** Convenience for mutation onError handlers. */
export const toastError = (err: unknown) => toast(err instanceof Error ? err.message : 'Something went wrong', 'error');

const UiCtx = createContext(true);
export const useUiReady = () => useContext(UiCtx);

export function UiProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirm, setConfirm] = useState<(ConfirmOptions & { resolve: (v: boolean) => void }) | null>(null);
  const nextId = useRef(1);

  pushToast = useCallback((message: string, kind: ToastKind = 'info') => {
    const id = nextId.current++;
    // The same message again takes the place of the one on screen instead of piling up beside it.
    setToasts((t) => [...t.filter((x) => x.message !== message || x.kind !== kind).slice(-2), { id, message, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 6000 : 3200);
  }, []);
  askConfirm = useCallback((o: ConfirmOptions) => new Promise<boolean>((resolve) => setConfirm({ ...o, resolve })), []);

  // This sits above the sign-in screen. When a session ends or passes to someone else, a question left open (it may
  // name something private) is answered "no", and messages still showing go.
  useEffect(() => {
    const reset = () => {
      setConfirm((c) => {
        c?.resolve(false);
        return null;
      });
      setToasts([]);
    };
    const off = onSessionOwner((_next, previous) => previous !== null && reset());
    const ended = () => sessionOwner() !== null && reset();
    window.addEventListener('homewick:unauthenticated', ended);
    return () => {
      off();
      window.removeEventListener('homewick:unauthenticated', ended);
    };
  }, []);

  const settle = (v: boolean) => {
    confirm?.resolve(v);
    setConfirm(null);
  };

  return (
    <UiCtx.Provider value={true}>
      {children}
      <div className="h-toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={clsx('h-toast', `h-toast--${t.kind}`)}>
            {t.message}
          </div>
        ))}
      </div>
      <Modal
        open={Boolean(confirm)}
        onClose={() => settle(false)}
        title={confirm?.title}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => settle(false)}>
              {confirm?.cancelLabel ?? 'Cancel'}
            </Button>
            <Button variant={confirm?.danger ? 'danger' : 'primary'} onClick={() => settle(true)}>
              {confirm?.confirmLabel ?? 'OK'}
            </Button>
          </>
        }
      >
        {confirm?.body && <p className="muted">{confirm.body}</p>}
      </Modal>
    </UiCtx.Provider>
  );
}
