import { useState } from 'react';
import { ChevronDown, Undo2 } from 'lucide-react';
import clsx from 'clsx';
import type { MoneyMergeEntry } from '@hearth/shared';
import { useMemberMap } from '../../lib/hooks';
import { Button, Card, SectionTitle, confirmDialog, toast, toastError } from '../../ui';
import { useMerges, useUndoMerge } from './api';
import { dayLabel } from './format';
import { PersonName } from './parts';

const WORDS: Record<MoneyMergeEntry['action'], string> = {
  merged: 'Counted once',
  separated: 'Said they are different',
  unmerged: 'Counted on its own again',
};

/**
 * "Same bill?" decisions: who decided what, when, and a way to undo the latest one for each cost.
 * Hidden until there is at least one; the full list is behind "Show all".
 */
export function SameBillHistory() {
  const merges = useMerges();
  const undo = useUndoMerge();
  const members = useMemberMap();
  const [all, setAll] = useState(false);
  const list = merges.data ?? [];
  if (list.length === 0) return null;
  const shown = all ? list : list.slice(0, 3);

  const doUndo = async (m: MoneyMergeEntry) => {
    const ok = await confirmDialog({
      title: 'Undo this decision?',
      body: m.action === 'merged' ? `${m.label} will be counted on its own again, as well as ${m.otherLabel ?? 'the other cost'}.` : `${m.label} goes back to how it was before.`,
      confirmLabel: 'Undo',
    });
    if (!ok) return;
    undo.mutate(m.id, { onSuccess: () => toast('Undone', 'success'), onError: toastError });
  };

  return (
    <section aria-label="Same bill decisions">
      <SectionTitle>Same bill? Your decisions</SectionTitle>
      <Card padded={false}>
        <ul className="money-rows money-rows--padded">
          {shown.map((m) => (
            <li key={m.id}>
              <div className="money-row">
                <span className="money-row__main">
                  <strong>
                    {WORDS[m.action]}: {m.label}
                    {m.otherLabel && m.action !== 'unmerged' ? ` and ${m.otherLabel}` : ''}
                  </strong>
                  <span>
                    <PersonName member={m.memberId ? members.get(m.memberId) : undefined} /> · {dayLabel(m.at.slice(0, 10))}
                    {m.undoneAt && (
                      <>
                        {' '}
                        · undone by <PersonName member={m.undoneBy ? members.get(m.undoneBy) : undefined} /> {dayLabel(m.undoneAt.slice(0, 10))}
                      </>
                    )}
                  </span>
                </span>
                {m.canUndo && (
                  <Button size="sm" variant="ghost" icon={<Undo2 size={16} />} disabled={undo.isPending} onClick={() => void doUndo(m)}>
                    Undo
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </Card>
      {list.length > 3 && (
        <button type="button" className="money-more" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          <ChevronDown size={18} aria-hidden className={clsx(all && 'is-open')} />
          {all ? 'Show fewer' : `Show all ${list.length}`}
        </button>
      )}
    </section>
  );
}
