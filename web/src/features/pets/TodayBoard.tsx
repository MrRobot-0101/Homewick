import { useState } from 'react';
import { ArrowLeftRight, Check, Clock, Undo2 } from 'lucide-react';
import type { PetDoseDue, PetFeed, PetWalkDue } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { useSettings, useTimeFormatter } from '../../lib/hooks';
import { Button, IconButton, toast, useHeadingTag } from '../../ui';
import { petsApi, useFeedTick, usePetsAction } from './api';
import { DoseGiver, useGiveDose } from './doses';
import { quantityText, relativeDays, daysFromToday, timeLabel } from './format';
import { Pill, Row, useMemberName, Who } from './parts';
import { SwapSheet, WalkSheet } from './WalkSheets';

interface Props {
  feeds: PetFeed[];
  doses: PetDoseDue[];
  walks: PetWalkDue[];
  /** Name the pet on each row (the all-pets view); off on a pet's own page. */
  showPet?: boolean;
}

/**
 * Today's ticks: every meal, dose and walk with one big button each. The whole point is that
 * anyone can see at a glance what has been done and by whom — so nobody feeds the dog twice.
 */
export function TodayBoard({ feeds, doses, walks, showPet = false }: Props) {
  // It sits under a "Today" section title, so its own headings are one level below that.
  const Head = useHeadingTag(1);
  return (
    <div className="pets-today">
      {feeds.length > 0 && (
        <section aria-label="Feeding">
          <Head className="pets-today__head">Feeding</Head>
          <ul className="pets-rows">
            {feeds.map((f) => (
              <FeedRow key={`${f.mealId}:${f.date}`} feed={f} showPet={showPet} />
            ))}
          </ul>
        </section>
      )}
      {doses.length > 0 && (
        <section aria-label="Medicine">
          <Head className="pets-today__head">Medicine</Head>
          <ul className="pets-rows">
            {doses.map((d) => (
              <DoseRow key={`${d.medicationId}:${d.date}:${d.time ?? ''}`} dose={d} showPet={showPet} />
            ))}
          </ul>
        </section>
      )}
      {walks.length > 0 && (
        <section aria-label="Walks">
          <Head className="pets-today__head">Walks</Head>
          <ul className="pets-rows">
            {walks.map((w) => (
              <WalkRow key={`${w.petId}:${w.date}:${w.slotId ?? w.walk?.id}`} walk={w} showPet={showPet} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

const stateTone = { late: 'warning', overdue: 'danger', due: 'accent' } as const;

export function FeedRow({ feed, showPet }: { feed: PetFeed; showPet: boolean }) {
  const { me } = useAuth();
  const tf = useSettings()?.timeFormat;
  const clock = useTimeFormatter();
  const nameOf = useMemberName();
  const tick = useFeedTick(me?.id ?? null);
  const fed = feed.state === 'fed';
  const what = [feed.food, feed.amount].filter(Boolean).join(' · ');

  const mark = () =>
    tick.mutate(
      { feed, fed: true },
      {
        onSuccess: (now) => {
          // Somebody got there first: say so, loudly enough to stop a second breakfast.
          if (now && now.fedBy !== (me?.id ?? null) && now.fedAt && Date.now() - Date.parse(now.fedAt) > 15_000) {
            toast(`${feed.petName} was already fed by ${nameOf(now.fedBy)} at ${clock(now.fedAt)} — no need to feed again`, 'info');
          }
        },
      },
    );

  return (
    <Row
      tone={fed ? 'good' : feed.state === 'late' ? 'warning' : undefined}
      icon={showPet ? feed.petEmoji : '🥣'}
      title={
        <>
          {showPet ? `${feed.petName} · ` : ''}
          {feed.name} <span className="pets-row__time">{timeLabel(feed.time, tf)}</span>
          {feed.state === 'late' && <Pill tone="warning">Not fed yet</Pill>}
        </>
      }
      sub={
        fed ? (
          <>
            Fed by <Who memberId={feed.fedBy} fallback="someone" /> {feed.fedAt ? `at ${clock(feed.fedAt)}` : ''}
          </>
        ) : (
          what || (feed.state === 'upcoming' ? 'Not time yet' : 'Waiting to be fed')
        )
      }
      right={
        fed ? (
          <span className="pets-done">
            <span className="pets-done__mark">
              <Check size={18} strokeWidth={3} aria-hidden /> Fed
            </span>
            {feed.canMark && (
              <Button size="sm" variant="ghost" className="pets-undo" icon={<Undo2 size={16} />} aria-label={`Undo: mark ${feed.petName}'s ${feed.name.toLowerCase()} as not fed`} onClick={() => tick.mutate({ feed, fed: false })}>
                Undo
              </Button>
            )}
          </span>
        ) : feed.canMark ? (
          <Button variant={feed.state === 'upcoming' ? 'secondary' : 'primary'} onClick={mark} aria-label={`Mark as fed: ${feed.petName}'s ${feed.name.toLowerCase()}`}>
            Mark as fed
          </Button>
        ) : (
          <span className="pets-row__note">Ask a grown-up</span>
        )
      }
    />
  );
}

export function DoseRow({ dose, showPet }: { dose: PetDoseDue; showPet: boolean }) {
  const { me, isAdult } = useAuth();
  const tf = useSettings()?.timeFormat;
  const clock = useTimeFormatter();
  const act = usePetsAction();
  const giveDose = useGiveDose();
  const given = dose.state === 'given';
  const tone = given ? 'good' : dose.state === 'late' ? 'warning' : dose.state === 'overdue' ? 'danger' : undefined;
  const what = [dose.dose, dose.instructions].filter(Boolean).join(' · ');
  // A grown-up puts a dose right from the medicine card (with a reason); a child may take back their own tick.
  const mayUndo = given && dose.doseId && !isAdult && dose.givenBy !== null && dose.givenBy === me?.id;

  return (
    <>
      <Row
        tone={tone}
        icon={showPet ? dose.petEmoji : '💊'}
        title={
          <>
            {showPet ? `${dose.petName} · ` : ''}
            {dose.name} {dose.time && <span className="pets-row__time">{timeLabel(dose.time, tf)}</span>}
            {dose.state === 'late' && <Pill tone={stateTone.late}>Not given yet</Pill>}
            {dose.state === 'overdue' && <Pill tone={stateTone.overdue}>Due {relativeDays(daysFromToday(dose.date))}</Pill>}
          </>
        }
        sub={
          given ? (
            <>
              Given by <DoseGiver givenBy={dose.givenBy} former={dose.givenByFormer} /> {dose.givenAt ? `at ${clock(dose.givenAt)}` : ''}
              {dose.quantity !== null ? ` · ${quantityText(dose.quantity, dose.unit)}` : ''}
            </>
          ) : (
            <>
              {what || 'Due today'}
              {dose.giverId && (
                <>
                  {' · '}
                  <Who memberId={dose.giverId} /> usually gives it
                </>
              )}
            </>
          )
        }
        right={
          given ? (
            <span className="pets-done">
              <span className="pets-done__mark">
                <Check size={18} strokeWidth={3} aria-hidden /> Given
              </span>
              {mayUndo && (
                <Button size="sm" variant="ghost" className="pets-undo" icon={<Undo2 size={16} />} aria-label={`Undo: mark ${dose.petName}'s ${dose.name} as not given`} onClick={() => act.mutate(() => petsApi.undoGiven(dose.doseId!))}>
                  Undo
                </Button>
              )}
            </span>
          ) : dose.canMark ? (
            <Button
              variant={dose.state === 'upcoming' ? 'secondary' : 'primary'}
              loading={giveDose.busy}
              aria-label={`Mark as given: ${dose.petName}'s ${dose.name}`}
              onClick={() =>
                giveDose.give({
                  medicationId: dose.medicationId,
                  name: dose.name,
                  petName: dose.petName,
                  time: dose.time,
                  date: dose.date,
                  unit: dose.unit,
                  doseQuantity: dose.doseQuantity,
                  askQuantity: dose.askQuantity,
                  giverIds: dose.giverIds,
                })
              }
            >
              Mark as given
            </Button>
          ) : (
            <span className="pets-row__note">Grown-ups only</span>
          )
        }
      />
      {giveDose.ui}
    </>
  );
}

export function WalkRow({ walk, showPet, showDate = false }: { walk: PetWalkDue; showPet: boolean; showDate?: boolean }) {
  const { me, isDisplay } = useAuth();
  const tf = useSettings()?.timeFormat;
  const clock = useTimeFormatter();
  const act = usePetsAction();
  const [sheet, setSheet] = useState<'walk' | 'swap' | null>(null);
  const walked = walk.state === 'walked';
  const mine = walk.walkerId !== null && walk.walkerId === me?.id;
  const future = daysFromToday(walk.date) > 0;

  return (
    <>
      <Row
        tone={walked ? 'good' : walk.state === 'late' ? 'warning' : undefined}
        icon={showPet ? walk.petEmoji : '🦮'}
        title={
          <>
            {showPet ? `${walk.petName} · ` : ''}
            {walk.slotName} <span className="pets-row__time">{timeLabel(walk.time, tf)}</span>
            {mine && !walked && <Pill tone="accent">Your turn</Pill>}
            {walk.state === 'late' && !showDate && <Pill tone="warning">Not walked yet</Pill>}
          </>
        }
        sub={
          walked && walk.walk ? (
            <>
              Walked by <Who memberId={walk.walk.walkedBy} fallback="someone" /> at {clock(walk.walk.walkedAt)}
              {walk.walk.minutes ? ` · ${walk.walk.minutes} min` : ''}
              {walk.walk.note ? ` · ${walk.walk.note}` : ''}
            </>
          ) : walk.walkerId ? (
            <>
              <Who memberId={walk.walkerId} />
              {walk.swapped ? ' (swapped in)' : ''}
            </>
          ) : (
            'Nobody yet — can someone take it?'
          )
        }
        right={
          walked ? (
            <span className="pets-done">
              <span className="pets-done__mark">
                <Check size={18} strokeWidth={3} aria-hidden /> Walked
              </span>
              {walk.canMark && !isDisplay && (
                <IconButton label="Add how long, or undo" onClick={() => setSheet('walk')}>
                  <Clock size={18} />
                </IconButton>
              )}
            </span>
          ) : (
            <span className="pets-row__actions">
              {!isDisplay && walk.slotId && (
                <IconButton label={`Swap who walks ${walk.petName}`} onClick={() => setSheet('swap')}>
                  <ArrowLeftRight size={18} />
                </IconButton>
              )}
              {!future &&
                (walk.canMark ? (
                  <Button
                    variant={walk.state === 'upcoming' ? 'secondary' : 'primary'}
                    loading={act.isPending}
                    aria-label={`Mark as walked: ${walk.petName}'s ${walk.slotName.toLowerCase()} walk`}
                    onClick={() => act.mutate(() => petsApi.markWalked(walk.petId, { date: walk.date, slotId: walk.slotId }))}
                  >
                    Mark as walked
                  </Button>
                ) : (
                  <span className="pets-row__note">Ask a grown-up</span>
                ))}
            </span>
          )
        }
      />
      {sheet === 'walk' && walk.walk && <WalkSheet walk={walk.walk} petName={walk.petName} onClose={() => setSheet(null)} />}
      {sheet === 'swap' && <SwapSheet walk={walk} onClose={() => setSheet(null)} />}
    </>
  );
}
