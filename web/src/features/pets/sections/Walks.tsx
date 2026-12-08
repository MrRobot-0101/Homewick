import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Flame, Footprints, Plus } from 'lucide-react';
import type { PetProfile } from '@hearth/shared';
import { useAuth } from '../../../lib/auth';
import { useMemberMap, useTimeFormatter } from '../../../lib/hooks';
import { Avatar, Button, Card, SectionTitle } from '../../../ui';
import { dayLabel } from '../format';
import { Who } from '../parts';
import { RotaGrid } from '../RotaGrid';
import { WalkRow } from '../TodayBoard';
import { ExtraWalkSheet } from '../WalkSheets';

export function WalksSection({ profile }: { profile: PetProfile }) {
  const { isAdult, isDisplay } = useAuth();
  const clock = useTimeFormatter();
  const members = useMemberMap();
  const { pet, walksToday, walkSlots, walkRota, recentWalks, walkStats: stats } = profile;
  const [extra, setExtra] = useState(false);
  const mayWalk = !isDisplay && (isAdult || pet.childrenCan.walk) && !pet.archived;
  const slotName = (id: string | null) => walkSlots.find((s) => s.id === id)?.name ?? 'Extra walk';
  const top = stats.last30Days.filter((w) => w.memberId && members.has(w.memberId));

  return (
    <div className="pets-cols">
      <div className="pets-col">
        <div className="pets-stats">
          <div className="pets-stat">
            <span className="pets-stat__value">
              <Flame size={20} aria-hidden /> {stats.streakDays}
            </span>
            <span className="pets-stat__label">{stats.streakDays === 1 ? 'day in a row' : 'days in a row'}</span>
          </div>
          <div className="pets-stat">
            <span className="pets-stat__value">
              <Footprints size={20} aria-hidden /> {stats.walksThisWeek}
            </span>
            <span className="pets-stat__label">{stats.walksThisWeek === 1 ? 'walk in the last 7 days' : 'walks in the last 7 days'}</span>
          </div>
        </div>

        <SectionTitle
          action={
            mayWalk ? (
              <Button size="sm" icon={<Plus size={16} />} onClick={() => setExtra(true)}>
                Extra walk
              </Button>
            ) : undefined
          }
        >
          Today
        </SectionTitle>
        <Card>
          {walksToday.length ? (
            <ul className="pets-rows">
              {walksToday.map((w) => (
                <WalkRow key={`${w.slotId ?? w.walk?.id}`} walk={w} showPet={false} />
              ))}
            </ul>
          ) : (
            <p className="pets-quiet">No walks planned today. {isAdult ? 'Fill in the usual week and each day\'s walks appear here.' : ''}</p>
          )}
        </Card>

        {top.length > 0 && (
          <>
            <SectionTitle>Who walked, last 30 days</SectionTitle>
            <Card>
              <ul className="pets-tally">
                {top.map((w) => (
                  <li key={w.memberId}>
                    <Avatar member={members.get(w.memberId!)} size={28} />
                    <span>{members.get(w.memberId!)?.name}</span>
                    <strong className="tabular">{w.count}</strong>
                  </li>
                ))}
              </ul>
            </Card>
          </>
        )}
      </div>

      <div className="pets-col">
        <SectionTitle
          action={
            <Link to="/pets/walks" className="pets-link">
              This week's walks
            </Link>
          }
        >
          The usual week
        </SectionTitle>
        <Card>
          <RotaGrid petId={pet.id} petName={pet.name} slots={walkSlots} rota={walkRota} editable={isAdult} />
          <p className="pets-hint">{isAdult ? 'Tap a square to choose who walks. Whoever is down gets a reminder a quarter of an hour before.' : 'Whoever is down gets a reminder a quarter of an hour before.'}</p>
        </Card>

        {recentWalks.length > 0 && (
          <>
            <SectionTitle>Recent walks</SectionTitle>
            <Card>
              <ul className="pets-log">
                {recentWalks.slice(0, 12).map((w) => (
                  <li key={w.id}>
                    <span>
                      {dayLabel(w.date)} {clock(w.walkedAt)} · {slotName(w.slotId)} · <Who memberId={w.walkedBy} fallback="someone" />
                      {w.minutes ? ` · ${w.minutes} min` : ''}
                      {w.note ? ` · ${w.note}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          </>
        )}
      </div>
      {extra && <ExtraWalkSheet petId={pet.id} petName={pet.name} onClose={() => setExtra(false)} />}
    </div>
  );
}
