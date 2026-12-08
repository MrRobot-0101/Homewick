import { Component, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { ChevronRight } from 'lucide-react';
import { Card } from '../../ui';

/**
 * Keeps one misbehaving section (ours or another feature's embedded card) from
 * taking the whole Today page down: on a render error it simply disappears.
 */
export class Safe extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

interface HomeCardProps {
  title?: ReactNode;
  /** Small text beside the title, e.g. "2 of 3 done". */
  meta?: ReactNode;
  /** Header link on the right: `{ to: '/calendar', label: 'Calendar' }`. */
  link?: { to: string; label: string };
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

/** The standard Today card: display-font title, optional meta and a quiet "go there" link. */
export function HomeCard({ title, meta, link, className, style, children }: HomeCardProps) {
  return (
    <Card className={clsx('home-card', className)} style={style}>
      {(title || link) && (
        <header className="home-card__head">
          <div className="home-card__titles">
            {title && <h2 className="home-card__title">{title}</h2>}
            {meta && <span className="home-card__meta">{meta}</span>}
          </div>
          {link && (
            <Link to={link.to} className="home-card__link">
              {link.label}
              <ChevronRight size={16} aria-hidden />
            </Link>
          )}
        </header>
      )}
      {children}
    </Card>
  );
}

/** A shimmering placeholder block. Width/height accept any CSS length. */
export function Skeleton({ width = '100%', height = 14, radius, className }: { width?: number | string; height?: number | string; radius?: number | string; className?: string }) {
  return <span className={clsx('home-skel', className)} style={{ width, height, borderRadius: radius }} aria-hidden />;
}

/** Skeleton for a card made of rows (agenda, chores, ideas). */
export function SkeletonCard({ rows = 3, titleWidth = 96, className }: { rows?: number; titleWidth?: number; className?: string }) {
  return (
    <Card className={clsx('home-card', className)}>
      <div className="home-skel-card" role="status" aria-label="Loading">
        <Skeleton width={titleWidth} height={20} />
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="home-skel-row">
            <Skeleton width={40} height={40} radius="var(--radius-md)" />
            <div className="home-skel-row__lines">
              <Skeleton width={`${72 - i * 12}%`} />
              <Skeleton width={`${44 - i * 6}%`} height={11} />
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}
