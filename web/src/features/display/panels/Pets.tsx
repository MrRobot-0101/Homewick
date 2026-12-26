import { useMemo, useState, type CSSProperties } from 'react';
import { Check } from 'lucide-react';
import clsx from 'clsx';
import { useQueryClient } from '@tanstack/react-query';
import type { ID, IsoDate, Member, PetDoseDue, PetMedication, PetsToday } from '@homewick/shared';
import { ApiRequestError } from '../../../lib/api';
import { useMembers, useSettings, useTimeFormatter } from '../../../lib/hooks';
import { useStepUp } from '../../auth/StepUpDialog';
import { confirmDoseDay } from '../../pets/doses';
import { doseSlot } from '../../pets/format';
import { usePetTick, type PetTick } from '../data';
import { useFitSteps } from '../fit';
import { showNotice } from '../kiosk';
import { Face, Panel } from './Panel';
import { pathId } from '../../../lib/apiPath';

/** One tick on the wall: a feed, a walk or a dose of medicine. */
interface Item {
  key: string;
  petId: ID;
  label: string;
  /** "07:30": open ticks latest in the day are the first to give way when space is short. */
  time: string;
  done: boolean;
  late: boolean;
  /** Who did it, or who is down to walk. */
  by: ID | null;
  /** The server's word on whether this screen may tick it (or take the tick back). */
  canMark: boolean;
  /** Feeds and walks tick straight away; a dose asks who is giving it (their PIN) first. */
  tick: ((done: boolean) => PetTick) | null;
  dose?: PetDoseDue;
}

interface Group {
  petId: ID;
  name: string;
  emoji: string;
  color: string | null;
  items: Item[];
}

/** Feeds, walks and doses. A dose given from the wall needs the giver's PIN; no medical notes are shown here. */
export const petsItemCount = (data: PetsToday | null | undefined): number => (data ? data.feeds.length + data.walks.length + (data.doses?.length ?? 0) : 0);

/**
 * Today's feeding, medicine and walks, pet by pet. A tap ticks a feed or walk off (or takes the tick back)
 * where the pets area lets a wall display do it. A dose asks for the giver's PIN, and the server applies
 * the vet's limits and the one-record-per-dose rule; a given dose cannot be taken back from the wall.
 */
export function PetsPanel({ day, data }: { day: IsoDate; data: PetsToday }) {
  const members = useMembers();
  const fmt = useTimeFormatter();
  const memberMap = useMemo(() => new Map<ID, Member>(members.map((m) => [m.id, m])), [members]);
  const tick = usePetTick(day);
  // A look-only screen draws feeds and walks without a tick; a dose still asks for a PIN, which it allows.
  const settings = useSettings();
  const lookOnly = settings?.display.lookOnly === true;
  const qc = useQueryClient();
  const stepUp = useStepUp();
  const [giving, setGiving] = useState<string | null>(null);

  const groups = useMemo<Group[]>(() => {
    const out = new Map<ID, Group>();
    const pets = Array.isArray(data.pets) ? data.pets : [];
    for (const p of pets) out.set(p.id, { petId: p.id, name: p.name, emoji: p.emoji, color: p.color ?? null, items: [] });
    const groupOf = (petId: ID, name: string, emoji: string): Group => {
      let g = out.get(petId);
      if (!g) out.set(petId, (g = { petId, name, emoji, color: null, items: [] }));
      return g;
    };
    for (const f of data.feeds) {
      groupOf(f.petId, f.petName, f.petEmoji).items.push({
        key: `f:${f.mealId}:${f.date}`,
        petId: f.petId,
        label: f.name || 'Feed',
        time: f.time || '',
        done: f.state === 'fed',
        late: f.state === 'late',
        by: f.fedBy,
        canMark: f.canMark,
        tick: (done) => ({ kind: 'feed', feed: f, done, memberId: null }),
      });
    }
    for (const d of data.doses ?? []) {
      groupOf(d.petId, d.petName, d.petEmoji).items.push({
        key: `d:${d.medicationId}:${d.date}:${d.time ?? ''}`,
        petId: d.petId,
        label: d.name,
        time: d.time || '',
        done: d.state === 'given',
        late: d.state === 'late' || d.state === 'overdue',
        by: d.givenBy,
        canMark: d.canMark && d.state !== 'given',
        tick: null,
        dose: d,
      });
    }
    for (const w of data.walks) {
      groupOf(w.petId, w.petName, w.petEmoji).items.push({
        key: `w:${w.petId}:${w.date}:${w.slotId ?? w.walk?.id ?? ''}`,
        petId: w.petId,
        label: !w.slotName ? 'Walk' : /walk/i.test(w.slotName) ? w.slotName : `${w.slotName} walk`,
        time: w.time || '',
        done: w.state === 'walked',
        late: w.state === 'late',
        by: w.walk ? w.walk.walkedBy : w.walkerId,
        // An extra walk (no slot) is a record of something done, not something to tick.
        canMark: w.canMark && (w.slotId !== null || !!w.walk),
        tick: (done) => ({ kind: 'walk', walk: w, done, memberId: done ? w.walkerId : null }),
      });
    }
    return [...out.values()].filter((g) => g.items.length > 0);
  }, [data]);

  const all = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const doneCount = all.filter((i) => i.done).length;

  /*
   * Fitting: with room to spare (a tall portrait card), each pet gets its own heading and every tick a full
   * line with its time; then the compact side-by-side layout; then finished ticks fold away first (the header
   * still counts them), then outstanding ones, with "+N more".
   */
  const maxStep = 1 + Math.min(30, Math.max(0, all.length - 1));
  const { ref, step: rawStep } = useFitSteps<HTMLDivElement>(maxStep, `${day}|${all.length}|${doneCount}`);
  const roomy = rawStep === 0;
  const step = Math.max(0, rawStep - 1);
  const { hidden, hiddenOpen } = useMemo(() => {
    const done = all.filter((i) => i.done).reverse();
    const open = all.filter((i) => !i.done).sort((a, b) => b.time.localeCompare(a.time));
    const cut = [...done, ...open].slice(0, step);
    return { hidden: new Set(cut.map((i) => i.key)), hiddenOpen: cut.filter((i) => !i.done).length };
  }, [all, step]);

  const give = async (item: Item, d: PetDoseDue) => {
    if (!(await confirmDoseDay(d, settings?.timezone))) {
      void qc.invalidateQueries({ queryKey: ['pets'] });
      return;
    }
    setGiving(item.key);
    try {
      // Only the grown-ups and the children named for this pet are offered (the server checks again).
      await stepUp.run({ title: `Give ${d.petName} ${d.name}`, memberIds: d.giverIds }, (client) =>
        client.post<PetMedication>(`/api/pets/medications/${pathId(d.medicationId)}/given`, doseSlot(d)),
      );
    } catch (err) {
      // The server's own words: "Given by Sam at 08:02", "Not yet: the next dose is allowed from 14:00", ...
      showNotice(err instanceof ApiRequestError && err.message ? err.message : 'Couldn’t record that dose — try again in a moment');
    } finally {
      setGiving(null);
      void qc.invalidateQueries({ queryKey: ['pets'] });
    }
  };

  const onTap = (item: Item) => {
    if (item.dose) {
      if (item.canMark && !giving) void give(item, item.dose);
      return;
    }
    if (!item.canMark || tick.isPending || !item.tick) return;
    const done = !item.done;
    tick.mutate(item.tick(done), { onError: () => showNotice(done ? 'Couldn’t tick that off — try again in a moment' : 'Couldn’t undo that — try again in a moment') });
  };

  return (
    <Panel
      name="pets"
      title="Pets"
      meta={
        doneCount === all.length ? (
          <span className="wd-chores__alldone">
            <Check aria-hidden /> All done
          </span>
        ) : (
          `${doneCount} of ${all.length} done`
        )
      }
    >
      <div className={clsx('wd-pets', roomy && 'wd-pets--roomy')} ref={ref}>
        {groups.map((g) => {
          // Roomy: in the order of the day ("07:30 Breakfast" before "18:00 Supper"); untimed ticks last.
          const visible = g.items.filter((i) => !hidden.has(i.key));
          const items = roomy ? [...visible].sort((a, b) => (a.time || '99').localeCompare(b.time || '99')) : visible;
          if (items.length === 0) return null;
          return (
            <div className="wd-pets__pet" key={g.petId} style={{ '--m': g.color ?? 'var(--accent)' } as CSSProperties}>
              <div className="wd-pets__who">
                <span className="wd-pets__emoji" aria-hidden>
                  {g.emoji || '🐾'}
                </span>
                <span className="wd-pets__name">{g.name}</span>
              </div>
              <ul className="wd-chores__list">
                {items.map((item) => {
                  const by = item.by ? memberMap.get(item.by) : undefined;
                  const content = (
                    <>
                      <span className="wd-chore__tick">{item.done && <Check aria-hidden strokeWidth={3} />}</span>
                      <span className="wd-chore__title">{item.label}</span>
                      {by && <Face member={by} size={3.2} />}
                      {roomy && /^\d{1,2}:\d{2}$/.test(item.time) && <span className="wd-chore__time">{fmt(`${day}T${item.time.padStart(5, '0')}`)}</span>}
                    </>
                  );
                  return (
                    <li key={item.key}>
                      {item.canMark && (item.dose || !lookOnly) ? (
                        <button
                          type="button"
                          className={clsx('wd-chore', item.done && 'is-done', item.late && 'is-late')}
                          aria-pressed={item.done}
                          aria-label={item.dose ? `${g.name}: ${item.label} — give it (asks for a PIN)` : `${g.name}: ${item.label}`}
                          aria-busy={giving === item.key}
                          onClick={() => onTap(item)}
                        >
                          {content}
                        </button>
                      ) : (
                        <span className={clsx('wd-chore', 'is-static', item.done && 'is-done', item.late && 'is-late')}>{content}</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
        {hiddenOpen > 0 && <p className="wd-more wd-chores__more">+{hiddenOpen} more</p>}
      </div>
      {stepUp.dialog}
    </Panel>
  );
}
