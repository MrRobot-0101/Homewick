import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, CloudOff, RefreshCw } from 'lucide-react';
import clsx from 'clsx';
import type { EditConflictField } from '@hearth/shared';
import { useMemberMap } from '../lib/hooks';
import { canReapply, outbox, problemReason, problemText, useOutbox, waitingText, type OutboxEntry } from '../lib/outbox';
import { Button, Modal } from '../ui';

/** A change that goes straight through is not worth mentioning; one still waiting after this long is. */
const SHOW_AFTER_MS = 1500;
const ALL_SENT_FOR_MS = 4000;

/**
 * The outbox, in a sentence: "You're offline. 2 changes waiting to send." with "Send now" when there is a
 * connection again, "All changes sent" once they have gone, and "1 change wasn't saved — Review" when the
 * server kept someone else's version. Screen readers hear the same through one polite status message.
 */
export function OutboxStatus({ variant = 'bar' }: { variant?: 'bar' | 'display' }) {
  const { waiting, problems, online, sending } = useOutbox();
  const [reviewing, setReviewing] = useState(false);
  const [settled, setSettled] = useState(false);
  const [allSent, setAllSent] = useState(false);
  const hadWaiting = useRef(false);

  // Only mention waiting changes that are still waiting after a moment (or when clearly offline).
  useEffect(() => {
    if (!waiting) {
      setSettled(false);
      return;
    }
    if (!online) {
      setSettled(true);
      return;
    }
    const t = setTimeout(() => setSettled(true), SHOW_AFTER_MS);
    return () => clearTimeout(t);
  }, [waiting, online]);

  // "All changes sent", briefly, after something had been waiting.
  useEffect(() => {
    if (waiting && settled) hadWaiting.current = true;
    if (waiting || !hadWaiting.current) return;
    hadWaiting.current = false;
    setAllSent(true);
    const t = setTimeout(() => setAllSent(false), ALL_SENT_FOR_MS);
    return () => clearTimeout(t);
  }, [waiting, settled]);

  useEffect(() => {
    if (!problems.length) setReviewing(false);
  }, [problems.length]);

  const showWaiting = waiting > 0 && settled;
  // Offline with nothing waiting still deserves a word, so nobody wonders why the page stopped updating.
  const showOffline = !online && !showWaiting && variant === 'bar'; // the wall has its own offline mark
  const offlineLine = "You're offline. Changes will be sent once you're back.";
  const waitingLine = online ? `${waitingText(waiting)}.` : `You're offline. ${waitingText(waiting)}.`;
  const problemLine = `${problemText(problems.length)}.`;
  const spoken = [showOffline && offlineLine, showWaiting && waitingLine, problems.length > 0 && problemLine, !showWaiting && allSent && 'All changes sent.'].filter(Boolean).join(' ');

  return (
    <>
      <div className="sr-only" role="status">
        {spoken}
      </div>
      {(showOffline || showWaiting || problems.length > 0 || allSent) && (
        <div className={clsx('outbox', `outbox--${variant}`)}>
          {showOffline && (
            <p className="outbox__line">
              <CloudOff size={18} aria-hidden />
              <span>{offlineLine}</span>
            </p>
          )}
          {showWaiting && (
            <p className="outbox__line">
              {online ? <RefreshCw size={18} aria-hidden /> : <CloudOff size={18} aria-hidden />}
              <span>{waitingLine}</span>
              {online && (
                <button type="button" className="outbox__action" onClick={() => void outbox.retry()} disabled={sending}>
                  {sending ? 'Sending…' : 'Send now'}
                </button>
              )}
            </p>
          )}
          {problems.length > 0 && (
            <p className="outbox__line outbox__line--problem">
              <AlertTriangle size={18} aria-hidden />
              <span>{problemLine}</span>
              <button type="button" className="outbox__action" onClick={() => setReviewing(true)} aria-haspopup="dialog">
                Review
              </button>
            </p>
          )}
          {!showWaiting && !showOffline && !problems.length && allSent && (
            <p className="outbox__line outbox__line--done">
              <CheckCircle2 size={18} aria-hidden />
              <span>All changes sent.</span>
            </p>
          )}
        </div>
      )}
      <OutboxReview open={reviewing} problems={problems} onClose={() => setReviewing(false)} />
    </>
  );
}

const FIELD_NAMES: Record<string, string> = {
  text: 'Name',
  quantity: 'Amount',
  section: 'Aisle or section',
  notes: 'Notes',
  assigneeId: 'Who it’s for',
  dueDate: 'Due',
};

function OutboxReview({ open, problems, onClose }: { open: boolean; problems: OutboxEntry[]; onClose(): void }) {
  return (
    <Modal open={open} onClose={onClose} title="Changes that weren't saved" footer={<Button onClick={onClose}>Close</Button>}>
      <p className="outbox-review__intro">Nothing has been overwritten. Choose which version to keep for each one.</p>
      <ul className="outbox-review">
        {problems.map((e) => (
          <Problem key={e.id} entry={e} />
        ))}
      </ul>
    </Modal>
  );
}

function Problem({ entry }: { entry: OutboxEntry }) {
  const members = useMemberMap();
  const [busy, setBusy] = useState(false);
  const show = (field: string, v: unknown): string => {
    if (v === null || v === undefined || v === '') return 'nothing';
    if (field === 'assigneeId') return members.get(String(v))?.name ?? 'someone who has left';
    return String(v);
  };
  const reapplyLabel = entry.state === 'conflict' ? 'Use mine instead' : entry.state === 'gone' ? 'Add it back' : 'Try again';
  const discardLabel = entry.state === 'conflict' ? 'Keep theirs' : 'Dismiss';
  const act = (fn: () => Promise<void>) => {
    setBusy(true);
    void fn().finally(() => setBusy(false));
  };
  const fields: EditConflictField[] = entry.conflict?.fields ?? [];

  return (
    <li className="outbox-problem">
      <h3 className="outbox-problem__title">{entry.label}</h3>
      <p className="outbox-problem__why">{problemReason(entry)}</p>
      {fields.length > 0 && (
        <dl className="outbox-problem__fields">
          {fields.map((f) => (
            <div key={f.field} className="outbox-problem__field">
              <dt>{FIELD_NAMES[f.field] ?? f.field}</dt>
              <dd>
                <span className="outbox-problem__tag">Now</span> {show(f.field, f.theirs)}
              </dd>
              <dd>
                <span className="outbox-problem__tag">Yours</span> {show(f.field, f.yours)}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <div className="outbox-problem__actions">
        <Button variant="ghost" disabled={busy} onClick={() => act(() => outbox.discard(entry.id))}>
          {discardLabel}
        </Button>
        {canReapply(entry) && (
          <Button variant="primary" disabled={busy} onClick={() => act(() => outbox.reapply(entry.id))}>
            {reapplyLabel}
          </Button>
        )}
      </div>
    </li>
  );
}
