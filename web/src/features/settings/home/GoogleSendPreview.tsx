import { useQuery } from '@tanstack/react-query';
import { format, parseISO } from 'date-fns';
import type { GoogleSendPreview } from '@homewick/shared';
import { api, isRefusal } from '../../../lib/api';
import { Button, LoadingBlock, Modal } from '../../../ui';
import { Callout } from './parts';
import { plural } from './util';

/** What is being asked: switching sending on, or a calendar newly taking new (and maybe whole-family) Homewick events. */
export type SendAsk = { kind: 'switch-on' } | { kind: 'calendar'; googleCalendarId: string; name: string; wholeFamily: boolean };

const previewUrl = (ask: SendAsk): string =>
  ask.kind === 'switch-on' ? '/api/gcal/send-preview' : `/api/gcal/send-preview?calendar=${encodeURIComponent(ask.googleCalendarId)}&family=${ask.wholeFamily ? 1 : 0}`;

/** "Sat 9 Jan" or "Sat 9 Jan, 10:00" */
function whenText(start: string, allDay: boolean): string {
  try {
    return format(parseISO(start), allDay ? 'EEE d MMM' : 'EEE d MMM, HH:mm');
  } catch {
    return start;
  }
}

const listText = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/**
 * Before anything can leave the household for Google: the rule in words, the upcoming events it matches right now
 * (the server applies the sync's own rule), and an explicit confirm. The server refuses the change without it.
 */
export function SendPreviewModal({ ask, busy, onConfirm, onClose }: { ask: SendAsk; busy: boolean; onConfirm: () => void; onClose: () => void }) {
  const q = useQuery({ queryKey: ['feeds', 'gcal', 'send-preview', previewUrl(ask)], queryFn: () => api.get<GoogleSendPreview>(previewUrl(ask)), staleTime: 0, gcTime: 0 });
  const p = q.data;
  const title = ask.kind === 'switch-on' ? 'Send Homewick changes to Google?' : `Send Homewick events to “${ask.name}”?`;

  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={onConfirm} loading={busy} disabled={!p}>
            {ask.kind === 'switch-on' ? 'Turn on' : 'Send them'}
          </Button>
        </>
      }
    >
      {q.isLoading ? (
        <LoadingBlock label="Checking which events would go…" />
      ) : !p || isRefusal(q.error) ? (
        <Callout tone="warning" title="Couldn't check which events would go">
          {q.error instanceof Error ? q.error.message : 'Try again in a moment.'}
        </Callout>
      ) : (
        <div className="gc-send">
          <p className="gc-send__lead">These leave your household and are kept by Google under your Google account.</p>
          <ul className="gc-send__rule">
            {p.target ? (
              <>
                <li>
                  Events that include you go to “{p.target.name}”, <strong>even when they also include other family members</strong>, so
                  their plans can end up in your Google calendar.
                </li>
                {p.target.wholeFamily && <li>Whole-family events (nobody picked) go there too.</li>}
              </>
            ) : (
              <li>No calendar takes new Homewick events yet, so events made in Homewick stay here. You'll see this again before you choose one.</li>
            )}
            {p.twoWayCalendars.length > 0 && <li>Changes made in Homewick to events from {listText(p.twoWayCalendars.map((n) => `“${n}”`))} go back to Google.</li>}
            <li>What goes: the title, time, place, notes and how it repeats. Not who it is for.</li>
            <li>Each event goes when it is next added or changed in Homewick.</li>
          </ul>
          {p.target && (
            <>
              <p className="gc-send__count">
                <strong>{p.total === 0 ? 'No upcoming events match right now.' : `${plural(p.total, 'upcoming event')} ${p.total === 1 ? 'matches' : 'match'} right now`}</strong>
                {p.total > 0 && <span className="muted"> (next {plural(p.months, 'month')}):</span>}
              </p>
              {p.events.length > 0 && (
                <ul className="gc-send__list" aria-label="Upcoming events that would go to Google">
                  {p.events.map((e) => (
                    <li key={e.id}>
                      <span className="gc-send__title">{e.title || 'Untitled'}</span>
                      <span className="muted">
                        {' '}
                        · {whenText(e.start, e.allDay)}
                        {e.repeats ? ' · repeats' : ''}
                        {e.others > 0 ? ` · with ${plural(e.others, 'other person', 'other people')}` : ''}
                      </span>
                    </li>
                  ))}
                  {p.total > p.events.length && <li className="muted">…and {p.total - p.events.length} more</li>}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
