import { useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Check, ChevronDown, Undo2 } from 'lucide-react';
import clsx from 'clsx';
import type { ID, PetDoseDue, PetFeed, PetWalkDue } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap, useSettings, useTimeFormatter } from '../../lib/hooks';
import { Button, IconButton, toast } from '../../ui';
import { petsApi, useFeedTick, usePetsAction, usePetsToday } from '../pets/api';
import { confirmDoseDay } from '../pets/doses';
import { doseSlot } from '../pets/format';
import { HomeCard } from './parts';

/** Things not due for a while are folded away behind "later today" so the card stays short. */
const SOON_MINUTES = 180;

interface Row {
  key: string;
  /** "HH:mm", or null for a dose with no time of day. */
  time: string | null;
  emoji: string;
  title: string;
  /** What to do, while it is still to do. */
  detail: string;
  state: 'done' | 'late' | 'due' | 'upcoming';
  /** The word on the button, and for what was done: "Fed", "Walked", "Given". */
  word: string;
  doneBy: ID | null;
  doneAt: string | null;
  canMark: boolean;
  /** Why not, when this person may not tick it. */
  locked: string;
  mark: () => void;
  undo: (() => void) | null;
}

const minutesOf = (time: string | null): number => {
  if (!time) return -1;
  const [h, m] = time.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/**
 * Today's pet care with one tap each: fed, walked, medicine given — and who did it, so nobody
 * feeds the dog twice. Uses the pets area's own ticks, so what a person may do is the same here.
 */
export function PetsCard({ now }: { now: Date }) {
  const { me } = useAuth();
  const members = useMemberMap();
  const clock = useTimeFormatter();
  const q = usePetsToday();
  const feedTick = useFeedTick(me?.id ?? null);
  const act = usePetsAction();
  const qc = useQueryClient();
  const zone = useSettings()?.timezone;
  const [showLater, setShowLater] = useState(false);

  const data = q.data;
  if (!data || !Array.isArray(data.feeds) || !Array.isArray(data.walks) || !Array.isArray(data.doses)) return null;
  const appointments = (Array.isArray(data.appointments) ? data.appointments : []).filter((a) => !a.done);
  if (data.feeds.length + data.walks.length + data.doses.length + appointments.length === 0) return null;

  const hhmm = (time: string) => clock(new Date(`${data.date}T${time}:00`));
  const nameOf = (id: ID | null) => (id ? (id === me?.id ? 'you' : (members.get(id)?.name ?? 'someone')) : null);

  const feedRow = (f: PetFeed): Row => ({
    key: `feed:${f.mealId}`,
    time: f.time,
    emoji: f.petEmoji,
    title: `${f.petName} · ${f.name}`,
    detail: [f.food, f.amount].filter(Boolean).join(', '),
    state: f.state === 'fed' ? 'done' : f.state,
    word: 'Fed',
    doneBy: f.fedBy,
    doneAt: f.fedAt,
    canMark: f.canMark,
    locked: 'Ask a grown-up',
    mark: () =>
      feedTick.mutate(
        { feed: f, fed: true },
        {
          onSuccess: (after) => {
            // Somebody got there first: say so, before the dog gets a second breakfast. (Null: kept until back online.)
            if (after && after.fedBy !== (me?.id ?? null) && after.fedAt && Date.now() - Date.parse(after.fedAt) > 15_000) {
              toast(`${f.petName} was already fed by ${nameOf(after.fedBy) ?? 'someone'} at ${clock(after.fedAt)} — no need to feed again`, 'info');
            }
          },
        },
      ),
    undo: f.canMark ? () => feedTick.mutate({ feed: f, fed: false }) : null,
  });

  const walkRow = (w: PetWalkDue): Row => {
    const walker = w.walkerId === me?.id ? 'Your turn' : w.walkerId ? `${members.get(w.walkerId)?.name ?? 'Someone'}’s turn` : '';
    return {
      key: `walk:${w.petId}:${w.slotId ?? w.walk?.id}`,
      time: w.time,
      emoji: w.petEmoji,
      title: `${w.petName} · ${w.slotName ? `${w.slotName} walk` : 'Walk'}`,
      detail: walker,
      state: w.state === 'walked' ? 'done' : w.state,
      word: 'Walked',
      doneBy: w.walk?.walkedBy ?? null,
      doneAt: w.walk?.walkedAt ?? null,
      canMark: w.canMark,
      locked: 'Ask a grown-up',
      mark: () => act.mutate(() => petsApi.markWalked(w.petId, { date: w.date, slotId: w.slotId })),
      undo: w.canMark && w.walk ? () => act.mutate(() => petsApi.undoWalked(w.walk!.id)) : null,
    };
  };

  const doseRow = (d: PetDoseDue): Row => ({
    key: `dose:${d.medicationId}:${d.date}:${d.time ?? ''}`,
    time: d.time,
    emoji: d.petEmoji,
    title: `${d.petName} · ${d.name}`,
    detail: [d.dose, d.instructions].filter(Boolean).join(', '),
    state: d.state === 'given' ? 'done' : d.state === 'overdue' ? 'late' : d.state,
    word: 'Given',
    doneBy: d.givenBy,
    doneAt: d.givenAt,
    canMark: d.canMark,
    locked: 'Grown-ups only',
    mark: () =>
      void confirmDoseDay(d, zone).then((ok) => {
        if (ok) act.mutate(() => petsApi.markGiven(d.medicationId, doseSlot(d)));
        else void qc.invalidateQueries({ queryKey: ['pets'] });
      }),
    undo: d.canMark && d.doseId ? () => act.mutate(() => petsApi.undoGiven(d.doseId!)) : null,
  });

  const rows = [...data.feeds.map(feedRow), ...data.walks.map(walkRow), ...data.doses.map(doseRow)].sort(
    (a, b) => minutesOf(a.time) - minutesOf(b.time) || a.title.localeCompare(b.title),
  );

  // Done, due now and due soon are shown; the rest of the day waits behind one line (the next thing is never hidden).
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const isSoon = (r: Row) => r.state !== 'upcoming' || minutesOf(r.time) - nowMinutes <= SOON_MINUTES;
  const firstLater = rows.find((r) => !isSoon(r));
  const nothingSoon = !rows.some((r) => r.state !== 'done' && isSoon(r));
  const visible = (r: Row) => showLater || isSoon(r) || (nothingSoon && firstLater !== undefined && r.time === firstLater.time);
  const later = rows.filter((r) => !visible(r));
  const todo = rows.filter((r) => r.state !== 'done').length;

  const right = (r: Row): ReactNode => {
    if (r.state === 'done') {
      return r.undo ? (
        <IconButton label={`Undo: ${r.title} — not ${r.word.toLowerCase()} after all`} onClick={r.undo}>
          <Undo2 size={18} />
        </IconButton>
      ) : null;
    }
    if (!r.canMark) return <span className="home-pets__locked">{r.locked}</span>;
    return (
      <Button
        variant={r.state === 'upcoming' ? 'secondary' : 'primary'}
        icon={<Check size={18} />}
        disabled={act.isPending}
        aria-label={`${r.title}: mark as ${r.word.toLowerCase()}`}
        onClick={r.mark}
      >
        {r.word}
      </Button>
    );
  };

  return (
    <HomeCard title="Pets" meta={rows.length ? (todo === 0 ? 'All done for today' : `${todo} to do`) : undefined} link={{ to: '/pets', label: 'Pets' }} className="home-pets">
      {rows.length > 0 && (
        <ul className="home-pets__list">
          {rows.filter(visible).map((r) => {
            const who = nameOf(r.doneBy);
            return (
              <li key={r.key} className={clsx('home-pet', `is-${r.state}`)}>
                <span className="home-pet__icon" aria-hidden>
                  {r.state === 'done' ? <Check size={18} strokeWidth={3} /> : r.emoji}
                </span>
                <span className="home-pet__text">
                  <strong>{r.title}</strong>
                  {r.state === 'done' ? (
                    <span>
                      {r.word}
                      {who ? ` by ${who}` : ''}
                      {r.doneAt ? ` at ${clock(r.doneAt)}` : ''}
                    </span>
                  ) : (
                    <span>
                      {r.state === 'late' && <em>Not {r.word.toLowerCase()} yet · </em>}
                      {[r.time ? hhmm(r.time) : null, r.detail].filter(Boolean).join(' · ') || 'Due today'}
                    </span>
                  )}
                </span>
                <span className="home-pet__action">{right(r)}</span>
              </li>
            );
          })}
        </ul>
      )}

      {later.length > 0 && (
        <button type="button" className="home-pets__later" onClick={() => setShowLater(true)}>
          <ChevronDown size={16} aria-hidden />
          {later.length} more later today
          {later[0]?.time ? `, from ${hhmm(later[0].time)}` : ''}
        </button>
      )}

      {appointments.map((a) => (
        <Link key={a.id} to={`/pets/${encodeURIComponent(a.petId)}/vet`} className="home-pets__vet">
          <span aria-hidden>🩺</span>
          <span>
            <strong>{a.petName} is at the vet today</strong>
            {[a.time ? hhmm(a.time) : null, a.reason, a.vet].filter(Boolean).join(' · ')}
          </span>
        </Link>
      ))}
    </HomeCard>
  );
}
