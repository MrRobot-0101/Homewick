import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import clsx from 'clsx';
import { AlertTriangle, BadgeCheck, CalendarDays, ChefHat, Clock, Heart, HelpCircle, Minus, Plus, Refrigerator, ShieldAlert, ShoppingBasket, Star, Tag, Users, X } from 'lucide-react';
import type { AllergyInfo, DietWarning, RecipeSummary } from '@homewick/shared';
import { TextInput } from '../../ui';
import { mealEmoji, minutesText, pounds, type Tone } from './format';

/* ───────── Section tabs ───────── */

const TABS = [
  { to: '/meals', end: true, label: 'Plan', icon: CalendarDays },
  { to: '/meals/recipes', end: false, label: 'Recipes', icon: ChefHat },
  { to: '/meals/inventory', end: false, label: 'Kitchen', icon: Refrigerator },
  { to: '/meals/shopping', end: false, label: 'Shopping', icon: ShoppingBasket },
  { to: '/meals/people', end: false, label: 'Who eats what', icon: Users },
];

export function MealsTabs() {
  const { pathname } = useLocation();
  const ref = useRef<HTMLElement>(null);
  // On a phone the row scrolls sideways: keep the tab you are on in view.
  useEffect(() => {
    const active = ref.current?.querySelector<HTMLElement>('.is-active');
    const row = ref.current;
    if (active && row) row.scrollLeft = Math.max(0, active.offsetLeft - (row.clientWidth - active.offsetWidth) / 2);
  }, [pathname]);
  return (
    <nav className="meals-tabs" aria-label="Meals" ref={ref}>
      {TABS.map((t) => (
        <NavLink key={t.to} to={t.to} end={t.end} className={({ isActive }) => clsx('meals-tab', isActive && 'is-active')}>
          <t.icon size={18} aria-hidden />
          <span>{t.label}</span>
        </NavLink>
      ))}
    </nav>
  );
}

/* ───────── Small pieces ───────── */

export function Pill({ tone = 'muted', children, icon }: { tone?: Tone | 'accent'; children: ReactNode; icon?: ReactNode }) {
  return (
    <span className={clsx('meals-pill', `meals-pill--${tone}`)}>
      {icon}
      {children}
    </span>
  );
}

/**
 * A labelled group of buttons or chips. (The kit's Field is a <label>, so tapping its caption would
 * press the first button inside — not what anyone wants on a list of allergies.)
 */
export function Group({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="meals-group" role="group" aria-label={typeof label === 'string' ? label : undefined}>
      <span className="meals-group__label">{label}</span>
      {children}
      {hint && <span className="meals-group__hint">{hint}</span>}
    </div>
  );
}

/** A chip that is on or off (an allergy, a diet): says which to screen readers with aria-pressed. */
export function ToggleChip({ on, onToggle, children }: { on: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <button type="button" className={clsx('h-chip h-chip--clickable', on && 'is-selected')} aria-pressed={on} onClick={onToggle}>
      {children}
    </button>
  );
}

/** What is true about allergy checking, said wherever a warning (or the lack of one) is shown. */
export const LABEL_CAVEAT = 'Always check the label on jars and packets.';

/** "Check the label: pesto, stock cube" — shop-made foods whose contents depend on the brand. */
export function CheckLabel({ items, compact }: { items: string[]; compact?: boolean }) {
  if (!items.length) return null;
  return (
    <p className={clsx('meals-checklabel', compact && 'meals-checklabel--compact')}>
      <Tag size={compact ? 12 : 14} aria-hidden />
      <span>
        Shop-bought — check the label: <strong>{items.join(', ')}</strong>
      </span>
    </p>
  );
}

/**
 * Allergy and diet clashes, loudest first. Allergies are impossible to miss; "not checked" is just as
 * loud; dislikes are a quiet aside. Beside any serious warning: what to check on the label, and (full size only) the caveat.
 */
export function Warnings({ warnings, compact, checkLabel = [], caveat = true }: { warnings: DietWarning[]; compact?: boolean; checkLabel?: string[]; /** False where the page says it once already. */ caveat?: boolean }) {
  if (!warnings.length) return null;
  const serious = warnings.filter((w) => w.kind !== 'dislike');
  const mild = warnings.filter((w) => w.kind === 'dislike');
  const health = serious.some((w) => w.kind === 'allergy' || w.kind === 'unchecked');
  return (
    <div className={clsx('meals-warnings', compact && 'meals-warnings--compact')}>
      {serious.map((w, i) => (
        <p key={`s${i}`} className={clsx('meals-warning', `meals-warning--${w.kind}`)} role={w.kind === 'allergy' || w.kind === 'unchecked' ? 'alert' : undefined}>
          {w.kind === 'unchecked' ? <HelpCircle size={16} aria-hidden /> : <AlertTriangle size={16} aria-hidden />}
          <span>{w.message}</span>
        </p>
      ))}
      {health && caveat && <CheckLabel items={checkLabel} compact={compact} />}
      {health && caveat && !compact && <p className="meals-caveat">{LABEL_CAVEAT}</p>}
      {mild.length > 0 && <p className="meals-warning meals-warning--dislike">{mild.map((w) => w.message).join(' · ')}</p>}
    </div>
  );
}

/**
 * What is known about the ingredients, in plain words — never "safe":
 * label-checked by a grown-up, read from the recipe's list, or not known at all.
 */
export const ALLERGY_INFO_TEXT: Record<AllergyInfo, string> = {
  verified: 'A grown-up checked the ingredient labels',
  listed: 'Ingredients read from the recipe — labels not checked',
  unknown: 'Ingredients not known',
};

export function AllergyInfoLine({ info, checkedOn, checkedBy, compact }: { info: AllergyInfo | undefined; checkedOn?: string | null; checkedBy?: string | null; compact?: boolean }) {
  if (!info) return null;
  const Icon = info === 'verified' ? BadgeCheck : HelpCircle;
  const text = info === 'verified' && checkedOn ? `Labels checked${checkedBy ? ` by ${checkedBy}` : ''} on ${checkedOn}` : ALLERGY_INFO_TEXT[info];
  return (
    <p className={clsx('meals-checklabel', compact && 'meals-checklabel--compact')}>
      <Icon size={compact ? 12 : 14} aria-hidden />
      <span>{text}</span>
    </p>
  );
}

/** "Check ingredients before serving" — shown when someone eating has an allergy. Never says whose. */
export function SafetyNote({ text, compact }: { text: string | null | undefined; compact?: boolean }) {
  if (!text) return null;
  return (
    <p className={clsx('meals-warning', 'meals-warning--unchecked', compact && 'meals-warning--compact')}>
      <ShieldAlert size={compact ? 14 : 16} aria-hidden />
      <span>{text}</span>
    </p>
  );
}

/**
 * The same reminder as a small shield button, for the narrow week cards: tap it to show the text, tap again,
 * tap elsewhere or press Escape to hide it. Screen readers hear the text on the button itself.
 */
export function SafetyTip({ text, className }: { text: string | null | undefined; className?: string }) {
  const [open, setOpen] = useState(false);
  const [shift, setShift] = useState(0);
  const ref = useRef<HTMLSpanElement>(null);
  const pop = useRef<HTMLSpanElement>(null);
  const id = useId();
  // Keep the bubble on screen: nudge it sideways if it would run off either edge.
  useLayoutEffect(() => {
    if (!open || !pop.current) return setShift(0);
    const r = pop.current.getBoundingClientRect();
    const margin = 8;
    if (r.left < margin) setShift(margin - r.left);
    else if (r.right > window.innerWidth - margin) setShift(window.innerWidth - margin - r.right);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  if (!text) return null;
  return (
    <span ref={ref} className={clsx('meals-tip', className)}>
      <button type="button" className="meals-tip__btn" aria-expanded={open} aria-controls={open ? id : undefined} title={text} onClick={() => setOpen((o) => !o)}>
        <ShieldAlert size={16} aria-hidden />
        <span>Check labels</span>
      </button>
      {open && (
        <span id={id} ref={pop} className="meals-tip__pop" style={shift ? { transform: `translateX(${shift}px)` } : undefined}>
          {text}
        </span>
      )}
    </span>
  );
}

export function Stepper({ value, onChange, min = 1, max = 40, label }: { value: number; onChange: (n: number) => void; min?: number; max?: number; label: string }) {
  return (
    <div className="meals-stepper" role="group" aria-label={label}>
      <button type="button" aria-label={`Fewer ${label.toLowerCase()}`} disabled={value <= min} onClick={() => onChange(Math.max(min, value - 1))}>
        <Minus size={18} />
      </button>
      <output aria-live="polite">{value}</output>
      <button type="button" aria-label={`More ${label.toLowerCase()}`} disabled={value >= max} onClick={() => onChange(Math.min(max, value + 1))}>
        <Plus size={18} />
      </button>
    </div>
  );
}

/** A list of short words or phrases: type one and press Enter (or comma). */
export function WordList({ value, onChange, placeholder, tone }: { value: string[]; onChange: (next: string[]) => void; placeholder: string; tone?: 'danger' }) {
  const [draft, setDraft] = useState('');
  const commit = () => {
    const words = draft
      .split(',')
      .map((w) => w.trim())
      .filter(Boolean);
    if (words.length) onChange([...value, ...words.filter((w) => !value.some((v) => v.toLowerCase() === w.toLowerCase()))]);
    setDraft('');
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      commit();
    } else if (e.key === 'Backspace' && !draft && value.length) onChange(value.slice(0, -1));
  };
  return (
    <div className="meals-words">
      {/* The box comes first so that tapping the field's label lands in it, not on a remove button. */}
      <TextInput value={draft} placeholder={placeholder} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey} onBlur={commit} enterKeyHint="done" />
      {value.length > 0 && (
        <div className="meals-words__chips">
          {value.map((w) => (
            <span key={w} className={clsx('meals-word', tone && `meals-word--${tone}`)}>
              {w}
              <button type="button" aria-label={`Remove ${w}`} onClick={() => onChange(value.filter((v) => v !== w))}>
                <X size={14} />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export function Stars({ value, onChange }: { value: number | null; onChange?: (n: number | null) => void }) {
  if (!onChange) {
    if (!value) return null;
    return (
      <span className="meals-stars" aria-label={`Rated ${value} out of 5`}>
        {Array.from({ length: 5 }, (_v, i) => (
          <Star key={i} size={14} className={clsx(i < value && 'is-on')} aria-hidden />
        ))}
      </span>
    );
  }
  return (
    <div className="meals-stars meals-stars--input" role="radiogroup" aria-label="Rating">
      {Array.from({ length: 5 }, (_v, i) => (
        <button key={i} type="button" role="radio" aria-checked={value === i + 1} aria-label={`${i + 1} out of 5`} onClick={() => onChange(value === i + 1 ? null : i + 1)}>
          <Star size={26} className={clsx(value !== null && i < value && 'is-on')} />
        </button>
      ))}
    </div>
  );
}

/** One recipe as a tappable row: picture, title, time, cost, hearts — and a warning mark if it does not suit someone. */
export function RecipeRow({ recipe, warnings, onClick, trailing, detail }: { recipe: RecipeSummary; warnings?: DietWarning[]; onClick?: () => void; trailing?: ReactNode; detail?: ReactNode }) {
  const serious = warnings?.filter((w) => w.kind !== 'dislike') ?? [];
  const body = (
    <>
      <span className="meals-recipe__emoji" aria-hidden>
        {mealEmoji(recipe.title)}
      </span>
      <span className="meals-recipe__text">
        <strong>{recipe.title}</strong>
        <span className="meals-recipe__meta">
          {recipe.totalMinutes !== null && (
            <span>
              <Clock size={13} aria-hidden /> {minutesText(recipe.totalMinutes)}
            </span>
          )}
          {recipe.cost.perServing !== null && <span>about {pounds(recipe.cost.perServing)} each</span>}
          {(recipe.favourite || recipe.favouriteOf.length > 0) && (
            <span className="meals-recipe__fav">
              <Heart size={13} aria-hidden /> {recipe.favourite ? 'Family favourite' : 'Favourite'}
            </span>
          )}
        </span>
        {detail}
        {serious.length > 0 && (
          <span className="meals-recipe__warn">
            <AlertTriangle size={13} aria-hidden /> {serious[0].message}
            {serious.length > 1 ? ` (+${serious.length - 1} more)` : ''}
          </span>
        )}
      </span>
    </>
  );
  return (
    <div className={clsx('meals-recipe', serious.some((w) => w.kind === 'allergy' || w.kind === 'unchecked') && 'meals-recipe--allergy')}>
      {onClick ? (
        <button type="button" className="meals-recipe__main" onClick={onClick}>
          {body}
        </button>
      ) : (
        <div className="meals-recipe__main">{body}</div>
      )}
      {trailing && <div className="meals-recipe__trailing">{trailing}</div>}
    </div>
  );
}
