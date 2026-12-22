import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { ChevronRight } from 'lucide-react';
import type { Member, MemberLocation } from '@homewick/shared';
import { useMemberMap } from '../../lib/hooks';
import { Avatar, Card } from '../../ui';
import { timeAgo, useFamilyLocations, useNow } from './data';
import './location.css';

/** After this long without news, a position is shown as getting old. */
const GETTING_OLD_MS = 45 * 60_000;

interface Row {
  member: Member;
  location: MemberLocation;
}

/**
 * "Where is everyone" — who is sharing their location and where they were last
 * seen, as a label ("At School", "Near Home (0.8 km)"). `variant="card"` is the
 * Today-page card; `variant="display"` is the wall display strip: larger type
 * and nothing to tap. Renders nothing at all when nobody is sharing (or while
 * we do not know yet), so it never leaves an empty box behind.
 */
export function FamilyLocations({ variant = 'card', refetchInterval }: { variant?: 'card' | 'display'; refetchInterval?: number | (() => number) }) {
  const query = useFamilyLocations(refetchInterval);
  const members = useMemberMap();
  const now = useNow();

  const rows: Row[] = (query.data ?? []).flatMap((location) => {
    const member = members.get(location.memberId);
    return member ? [{ member, location }] : [];
  });
  if (!rows.length) return null;

  const list = (
    <ul className="loc-family__list">
      {rows.map(({ member, location }) => {
        const old = now - Date.parse(location.recordedAt) > GETTING_OLD_MS;
        return (
          <li key={member.id} className={clsx('loc-family__row', old && 'is-old')}>
            <Avatar member={member} size={variant === 'display' ? 56 : 40} />
            <div className="loc-family__text">
              <span className="loc-family__name">{member.name}</span>
              <span className="loc-family__label">{location.label}</span>
            </div>
            <time className="loc-family__ago tabular" dateTime={location.recordedAt}>
              {timeAgo(location.recordedAt, now)}
            </time>
          </li>
        );
      })}
    </ul>
  );

  if (variant === 'display') {
    return (
      <section className="loc-family loc-family--display" aria-label="Where everyone is">
        <h2 className="loc-family__heading">Where everyone is</h2>
        {list}
      </section>
    );
  }

  return (
    <Card className="loc-family loc-family--card">
      <header className="loc-family__head">
        <h2 className="loc-family__title">Where everyone is</h2>
        <Link to="/settings/location" className="loc-family__link">
          Sharing
          <ChevronRight size={16} aria-hidden />
        </Link>
      </header>
      {list}
    </Card>
  );
}
