import type { CSSProperties, ReactNode } from 'react';
import clsx from 'clsx';
import type { Member } from '@homewick/shared';
import { Avatar } from '../../../ui';
import { useDisplay } from '../kiosk';

/** The card every content panel sits in: a serif title, a quiet meta note, and a body that never overflows. */
export function Panel({
  name,
  title,
  meta,
  children,
  className,
  style,
}: {
  name: string;
  title?: ReactNode;
  meta?: ReactNode;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <section className={clsx('wd-panel', `wd-panel--${name}`, className)} style={style}>
      {(title || meta) && (
        <header className="wd-panel__head">
          <h2 className="wd-panel__title">{title}</h2>
          {meta && <span className="wd-panel__meta">{meta}</span>}
        </header>
      )}
      <div className="wd-panel__body">{children}</div>
    </section>
  );
}

/** A calm one-liner for "nothing here" / "can't load this just now". */
export function Quiet({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <div className="wd-quiet">
      {icon && <span className="wd-quiet__icon">{icon}</span>}
      <p>{children}</p>
    </div>
  );
}

/** The UI kit's Avatar, sized in display units so it scales with the wall panel. */
export function Face({ member, size = 4, ring }: { member: Pick<Member, 'name' | 'color' | 'avatar'> | null | undefined; size?: number; ring?: boolean }) {
  const { u } = useDisplay();
  return <Avatar member={member} size={Math.max(18, Math.round(u * size))} ring={ring} />;
}

/** Overlapping faces for an event's people. */
export function Faces({ members, size = 4, max = 4 }: { members: Member[]; size?: number; max?: number }) {
  if (!members.length) return null;
  const shown = members.slice(0, members.length > max ? max - 1 : max);
  return (
    <span className="wd-faces">
      {shown.map((m) => (
        <Face key={m.id} member={m} size={size} />
      ))}
      {members.length > shown.length && <span className="wd-faces__more">+{members.length - shown.length}</span>}
    </span>
  );
}
