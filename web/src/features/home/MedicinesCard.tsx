import type { MedicineDoseDue } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap } from '../../lib/hooks';
import { useMedicinesToday } from '../medicines/api';
import { useLogDose } from '../medicines/doses';
import { PersonToday } from '../medicines/TodayList';
import '../pets/pets.css';
import '../medicines/medicines.css';
import { HomeCard } from './parts';

/** Still to log, or logged moments ago (so it can be undone from here). */
const onCard = (d: MedicineDoseDue) => d.state === 'due' || d.state === 'late' || Boolean(d.log?.canUndo);

/**
 * "Medicines due": today's doses still to log for the viewer and the people they look after, one tap each.
 * Only what the server sends this person; nothing at all on a wall display (the area never answers one).
 */
export function MedicinesCard() {
  const { me, isDisplay } = useAuth();
  const members = useMemberMap();
  const q = useMedicinesToday(!isDisplay);
  const logger = useLogDose();
  const data = q.data;
  if (isDisplay || !data || !Array.isArray(data.people)) return null;
  const people = data.people.filter((p) => p.doses.some(onCard));
  const upcoming = data.people.reduce((n, p) => n + p.doses.filter((d) => d.state === 'upcoming').length, 0);
  return (
    <HomeCard
      title="Medicines due"
      meta={data.outstanding ? `${data.outstanding} to log` : upcoming ? `${upcoming} later today` : 'Nothing due'}
      link={{ to: '/medicines', label: 'Medicines' }}
      className="home-meds"
    >
      {people.length === 0 ? (
        <p className="pets-quiet">{data.people.length ? 'Nothing to log right now.' : 'No medicines today.'}</p>
      ) : (
        people.map((p) => (
          <div key={p.memberId} className="home-meds__person">
            {data.people.length > 1 || p.memberId !== me?.id ? <h3 className="home-meds__who">{p.memberId === me?.id ? 'You' : (members.get(p.memberId)?.name ?? 'Someone')}</h3> : null}
            <PersonToday person={p} date={data.date} logger={logger} showAsNeeded={false} only={onCard} />
          </div>
        ))
      )}
      {logger.ui}
    </HomeCard>
  );
}
