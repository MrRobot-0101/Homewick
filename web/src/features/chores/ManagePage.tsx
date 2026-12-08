import { useCallback, useEffect, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { format, parseISO } from 'date-fns';
import { ArrowLeft, Pencil, Plus, Trash2, Wand2 } from 'lucide-react';
import clsx from 'clsx';
import type { Chore } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap } from '../../lib/hooks';
import { AvatarStack, Button, EmptyState, IconButton, LoadingBlock, Page, Switch, confirmDialog, toast, toastError } from '../../ui';
import { useChoreList, useDeleteChore, useUpdateChore } from './api';
import { PointsPill } from './ChoreCard';
import { ChoreEditor } from './ChoreEditor';
import { LoadError } from './LoadError';
import { QuickStart } from './QuickStart';
import { describeRepeat, joinWords } from './recurrence';
import { useToday } from './util';

type Dialog = { kind: 'edit'; chore: Chore | null } | { kind: 'quick' } | null;

export function ManagePage() {
  const { isAdult } = useAuth();
  const today = useToday();
  const memberMap = useMemberMap();
  const chores = useChoreList();
  const update = useUpdateChore();
  const remove = useDeleteChore();
  const [params, setParams] = useSearchParams();
  const [dialog, setDialog] = useState<Dialog>(null);
  const closeDialog = useCallback(() => setDialog(null), []);

  // Deep links from the empty state: /chores/manage?quick=1 and ?new=1.
  useEffect(() => {
    if (params.has('quick')) setDialog({ kind: 'quick' });
    else if (params.has('new')) setDialog({ kind: 'edit', chore: null });
    else return;
    setParams({}, { replace: true });
  }, [params, setParams]);

  if (!isAdult) return <Navigate to="/chores" replace />;

  const who = (c: Chore): string => {
    if (c.rotation === 'anyone') return 'Anyone';
    const names = c.assigneeIds.map((id) => memberMap.get(id)?.name).filter((n): n is string => Boolean(n));
    if (!names.length) return 'Nobody assigned';
    if (c.rotation === 'rotate' && names.length > 1) return `${joinWords(names)} take turns`;
    return joinWords(names);
  };

  const setActive = (c: Chore, active: boolean) =>
    update.mutate(
      { id: c.id, patch: { active } },
      { onSuccess: () => toast(active ? `${c.title} is back on the rota` : `${c.title} paused`), onError: toastError },
    );

  const askDelete = async (c: Chore) => {
    const ok = await confirmDialog({
      title: `Delete “${c.title}”?`,
      body: 'It comes off the rota for good. To give it a rest instead, switch it off.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (ok) remove.mutate(c.id, { onSuccess: () => toast(`${c.title} deleted`) });
  };

  const list = chores.data ?? [];
  const sorted = [...list].sort((a, b) => Number(b.active) - Number(a.active) || a.title.localeCompare(b.title));

  let body;
  if (chores.isPending) body = <LoadingBlock label="Fetching chores…" />;
  else if (chores.isError) body = <LoadError error={chores.error} onRetry={() => chores.refetch()} />;
  else if (!list.length) {
    body = (
      <EmptyState
        icon="🧽"
        title="No chores yet"
        body="Start with a few common jobs, or add your own. Homewick shares them out and keeps score."
        action={
          <div className="chores-manage__emptyactions">
            <Button variant="primary" icon={<Wand2 size={18} />} onClick={() => setDialog({ kind: 'quick' })}>
              Quick start
            </Button>
            <Button icon={<Plus size={18} />} onClick={() => setDialog({ kind: 'edit', chore: null })}>
              Add your own
            </Button>
          </div>
        }
      />
    );
  } else {
    body = (
      <ul className="chores-manage">
        {sorted.map((c) => (
          <li key={c.id} className={clsx('chores-manage__row', !c.active && 'is-paused')}>
            <span className="chore-card__icon" aria-hidden="true">
              {c.icon}
            </span>
            <div className="chores-manage__text">
              <div className="chores-manage__title">
                <strong>{c.title}</strong>
                <PointsPill value={c.points} />
              </div>
              <span className="chores-manage__summary muted">
                {describeRepeat(c.rrule, c.startDate)}
                {c.rrule && c.startDate > today ? `, from ${format(parseISO(c.startDate), 'd MMM')}` : ''} · {who(c)}
              </span>
            </div>
            {c.rotation !== 'anyone' && c.assigneeIds.length > 0 && (
              <span className="chores-manage__people">
                <AvatarStack memberIds={c.assigneeIds} size={28} />
              </span>
            )}
            <div className="chores-manage__controls">
              <Switch checked={c.active} onChange={(v) => setActive(c, v)} label={<span className="chores-manage__switchlabel">{c.active ? 'On the rota' : 'Paused'}</span>} />
              <span className="chores-manage__buttons">
                <IconButton label={`Edit ${c.title}`} onClick={() => setDialog({ kind: 'edit', chore: c })}>
                  <Pencil size={18} />
                </IconButton>
                <IconButton label={`Delete ${c.title}`} onClick={() => askDelete(c)}>
                  <Trash2 size={18} />
                </IconButton>
              </span>
            </div>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <Page
      title="Manage chores"
      subtitle={list.length ? `${list.filter((c) => c.active).length} on the rota${list.some((c) => !c.active) ? `, ${list.filter((c) => !c.active).length} paused` : ''}` : 'Set up the family rota'}
      actions={
        <>
          <Button icon={<Wand2 size={18} />} onClick={() => setDialog({ kind: 'quick' })}>
            Quick start
          </Button>
          <Button variant="primary" icon={<Plus size={18} />} onClick={() => setDialog({ kind: 'edit', chore: null })}>
            Add chore
          </Button>
        </>
      }
    >
      <Link to="/chores" className="chores-back">
        <ArrowLeft size={18} aria-hidden="true" /> Back to chores
      </Link>
      {body}
      {dialog?.kind === 'edit' && <ChoreEditor key={dialog.chore?.id ?? 'new'} chore={dialog.chore} today={today} onClose={closeDialog} />}
      {dialog?.kind === 'quick' && <QuickStart existing={list} today={today} onClose={closeDialog} />}
    </Page>
  );
}
