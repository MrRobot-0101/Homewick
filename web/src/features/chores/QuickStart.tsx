import { useCallback, useState } from 'react';
import { Check } from 'lucide-react';
import clsx from 'clsx';
import type { Chore, ChoreInput, IsoDate } from '@homewick/shared';
import { Button, Modal, toast, toastError } from '../../ui';
import { useCreateChore } from './api';
import { PointsPill } from './ChoreCard';
import { CHORE_PRESETS, type ChorePreset } from './presets';
import { buildRRule, defaultRepeat, describeRepeat } from './recurrence';

function presetInput(p: ChorePreset, today: IsoDate): ChoreInput {
  const repeat = defaultRepeat(p.kind, today);
  if (p.days) repeat.days = p.days;
  return { title: p.title, icon: p.icon, points: p.points, rotation: 'anyone', assigneeIds: [], rrule: buildRRule(repeat), startDate: today, active: true };
}

/** Pick a handful of common chores to add in one go. Mount only while open. */
export function QuickStart({ existing, today, onClose }: { existing: Chore[]; today: IsoDate; onClose: () => void }) {
  const create = useCreateChore();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const have = new Set(existing.map((c) => c.title.trim().toLowerCase()));
  const close = useCallback(() => onClose(), [onClose]);

  const toggle = (title: string) =>
    setPicked((s) => {
      const next = new Set(s);
      if (!next.delete(title)) next.add(title);
      return next;
    });

  // Picked and not on the rota already: one saved while its answer was lost shows up there and is not sent again.
  const chosen = CHORE_PRESETS.filter((p) => picked.has(p.title) && !have.has(p.title.toLowerCase()));

  const add = async () => {
    if (!chosen.length) return;
    setSaving(true);
    const results = await Promise.allSettled(chosen.map((p) => create.mutateAsync(presetInput(p, today))));
    setSaving(false);
    // What was saved is no longer picked, so pressing again only retries the rest.
    const saved = new Set(chosen.filter((_p, i) => results[i]!.status === 'fulfilled').map((p) => p.title));
    setPicked((s) => new Set([...s].filter((title) => !saved.has(title))));
    const added = results.filter((r) => r.status === 'fulfilled').length;
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (added) toast(added === 1 ? 'Added 1 chore' : `Added ${added} chores`, 'success');
    if (failed) toastError(failed.reason);
    else onClose();
  };

  return (
    <Modal
      open
      onClose={close}
      title="Quick start"
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" disabled={chosen.length === 0} loading={saving} onClick={add}>
            {chosen.length === 0 ? 'Add chores' : chosen.length === 1 ? 'Add 1 chore' : `Add ${chosen.length} chores`}
          </Button>
        </>
      }
    >
      <ul className="chores-presets">
        {CHORE_PRESETS.map((p) => {
          const added = have.has(p.title.toLowerCase());
          const on = !added && picked.has(p.title);
          const input = presetInput(p, today);
          return (
            <li key={p.title}>
              <button type="button" className={clsx('chores-preset', on && 'is-selected')} aria-pressed={on} disabled={added} onClick={() => toggle(p.title)}>
                <span className="chores-preset__icon" aria-hidden="true">
                  {p.icon}
                </span>
                <span className="chores-preset__text">
                  <strong>{p.title}</strong>
                  <small className="muted">{added ? 'Already added' : describeRepeat(input.rrule ?? null, today)}</small>
                </span>
                {on ? (
                  <span className="chores-preset__check">
                    <Check size={16} strokeWidth={3} aria-hidden="true" />
                  </span>
                ) : (
                  !added && <PointsPill value={p.points} />
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}
