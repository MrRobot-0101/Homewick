import type { CSSProperties, ReactNode } from 'react';
import clsx from 'clsx';
import { CloudOff, ExternalLink } from 'lucide-react';
import type { ID, RenewalKind, RenewalStage } from '@homewick/shared';
import { useMembers } from '../../lib/hooks';
import { Avatar, Button, EmptyState } from '../../ui';
import { kindMeta, stagePill, type StageTone } from './kinds';
import { safeHref } from '../../lib/safeLink';

/** The kind's emoji on a soft tile. */
export function KindIcon({ kind, size = 'md' }: { kind: RenewalKind; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span className={clsx('rnw-icon', `rnw-icon--${size}`)} aria-hidden>
      {kindMeta(kind).emoji}
    </span>
  );
}

export function Pill({ tone, children }: { tone: StageTone | 'good'; children: ReactNode }) {
  return <span className={clsx('rnw-pill', `rnw-pill--${tone}`)}>{children}</span>;
}

export function StagePill({ kind, stage, archived, autoRenews }: { kind: RenewalKind; stage: RenewalStage; archived?: boolean; autoRenews?: boolean }) {
  const { label, tone } = stagePill(kind, stage, archived, autoRenews);
  return <Pill tone={tone}>{label}</Pill>;
}

/** External links as big, tappable rows. Always a new tab, never passing the referrer on. */
export function LinkList({ links }: { links: { label: string; url: string }[] }) {
  return (
    <ul className="rnw-links">
      {links.map((link) => {
        let host = '';
        try {
          host = new URL(link.url).hostname.replace(/^www\./, '');
        } catch {
          return null; // not a usable address
        }
        return (
          <li key={link.url}>
            <a className="rnw-link" href={safeHref(link.url)} target="_blank" rel="noopener noreferrer">
              <span className="rnw-link__text">
                <strong>{link.label}</strong>
                <span>{host}</span>
              </span>
              <ExternalLink size={18} aria-hidden />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Pick which grown-ups look after something. The kit's MemberPicker lists the
 * whole family; bills are for adults only, so this shows just them (same look).
 * An empty selection means "all the grown-ups".
 */
export function AdultPicker({ value, onChange }: { value: ID[]; onChange: (ids: ID[]) => void }) {
  const adults = useMembers().filter((m) => m.role !== 'child');
  const toggle = (id: ID) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  return (
    <div className="h-memberpicker" role="group" aria-label="Who looks after it">
      {adults.map((m) => (
        <button
          key={m.id}
          type="button"
          aria-pressed={value.includes(m.id)}
          className={clsx('h-memberpicker__item', value.includes(m.id) && 'is-selected')}
          style={{ '--member-color': m.color } as CSSProperties}
          onClick={() => toggle(m.id)}
        >
          <Avatar member={m} size={36} />
          <span>{m.name}</span>
        </button>
      ))}
    </div>
  );
}

export function LoadError({ what, error, onRetry }: { what: string; error: unknown; onRetry: () => void }) {
  return (
    <EmptyState
      icon={<CloudOff size={40} aria-hidden="true" />}
      title={`Couldn't load ${what}`}
      body={error instanceof Error ? error.message : 'Something went wrong.'}
      action={<Button onClick={onRetry}>Try again</Button>}
    />
  );
}

/**
 * After a failed submit, bring the first problem into view and put the cursor
 * in it — on a long form in a bottom sheet the error is often scrolled away.
 */
export function revealFirstError(formId: string): void {
  requestAnimationFrame(() => {
    const error = document.querySelector(`#${formId} .h-field__error`);
    const field = error?.closest('.h-field');
    if (!field) return;
    field.scrollIntoView({ block: 'center', behavior: 'smooth' });
    field.querySelector<HTMLElement>('input, select, textarea')?.focus({ preventScroll: true });
  });
}
