import type { ReactNode } from 'react';
import { CircleAlert } from 'lucide-react';
import { Button } from '../../ui';

/** A short message with an icon; `tone` picks the colour. */
export function LocNote({ tone = 'info', icon, title, children, action }: { tone?: 'info' | 'warning' | 'success'; icon?: ReactNode; title?: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className={`loc-note loc-note--${tone}`} role={tone === 'warning' ? 'alert' : undefined}>
      <span className="loc-note__icon">{icon ?? <CircleAlert size={18} />}</span>
      <div className="loc-note__text">
        {title && <strong>{title}</strong>}
        {children && <span>{children}</span>}
        {action && <div className="loc-note__action">{action}</div>}
      </div>
    </div>
  );
}

/** Inline "couldn't load" with a retry, for each block on this page. */
export function LoadProblem({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <LocNote tone="warning" title={`Couldn't load ${what}`} action={<Button size="sm" onClick={onRetry}>Try again</Button>}>
      Check your connection and have another go.
    </LocNote>
  );
}
