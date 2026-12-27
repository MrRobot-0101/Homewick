import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight, X } from 'lucide-react';
import { api, isRefusal } from '../../../lib/api';
import { homewickNative } from '../../../native';
import { Button, IconButton, LoadingBlock, toast, toastError } from '../../../ui';
import { SettingsSection } from '../SettingsSection';
import { GoogleCalendarConnected } from './GoogleCalendarConnected';
import { REDIRECT_PROBLEM_TEXT, redirectProblem, useGoogleStatus } from './googleData';
import { Callout, Panel, QueryError } from './parts';
import { PlusNotice } from '../../../lib/licence';

/** What to say when Google sends someone back without a connection. */
const PROBLEMS: Record<string, string> = {
  expired: 'That took too long, or was finished in another browser. Please press Connect again.',
  denied: "Access wasn't given, so nothing was connected.",
  permission: "Calendar permission wasn't given. Try again and leave the calendar box ticked.",
  no_refresh: "Google didn't grant lasting access. Please try again.",
  not_configured: "Google Calendar isn't available on this Homewick.",
  unreachable: "Couldn't reach Google. Please try again.",
  exchange: "Google didn't accept the connection. Please try again later.",
  google: 'Google reported a problem. Please try again.',
};

/**
 * "Google Calendar": brings the signed-in adult's own Google calendars into
 * Homewick (which is also what Samsung Calendar shows), and sends Homewick changes
 * back only when they switch that on.
 */
/** `inGuide`: shown in the setup guide, so Google brings you back to the guide. */
export function GoogleCalendar({ inGuide = false }: { inGuide?: boolean } = {}) {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [problem, setProblem] = useState<string | null>(null);
  const handled = useRef<string | null>(null);
  const status = useGoogleStatus();

  // Arriving back from Google: ?google=connected, or ?google=error&reason=…
  useEffect(() => {
    const result = params.get('google');
    if (!result) return;
    const key = params.toString();
    if (handled.current !== key) {
      handled.current = key;
      if (result === 'connected') {
        setProblem(null);
        toast('Google Calendar connected — now choose which calendars to bring in', 'success');
      } else {
        setProblem(PROBLEMS[params.get('reason') ?? ''] ?? PROBLEMS.google);
      }
      qc.invalidateQueries({ queryKey: ['feeds'] });
    }
    const next = new URLSearchParams(params);
    next.delete('google');
    next.delete('reason');
    setParams(next, { replace: true });
  }, [params, setParams, qc]);

  const connect = useMutation({
    mutationFn: () => api.post<{ url: string }>('/api/gcal/connect', inGuide ? { page: 'setup' } : {}),
    onSuccess: ({ url }) => {
      // A copy of the old Android app cannot finish this: it has to be done in the browser where it starts.
      if (homewickNative()) {
        setProblem('To connect Google Calendar, open Homewick in a web browser and press Connect there.');
        return;
      }
      setProblem(null);
      window.location.href = url;
    },
    onError: toastError,
  });

  const s = status.data;
  const blocked = s?.redirectUri ? redirectProblem(s.redirectUri) : null;

  // Not on offer here (nothing set up on the server, or a child looking): no empty box, and nobody to ask.
  if (s && !s.connected && (!s.configured || !s.canConnect)) return null;

  return (
    <SettingsSection title="Google Calendar">
      <PlusNotice feature="calendar.googleSync" compact />
      {problem && (
        <Callout
          tone="danger"
          title="Google Calendar wasn't connected"
          action={
            <IconButton label="Dismiss" onClick={() => setProblem(null)}>
              <X size={18} />
            </IconButton>
          }
        >
          {problem}
        </Callout>
      )}

      {status.isPending ? (
        <Panel>
          <LoadingBlock label="Checking Google Calendar…" />
        </Panel>
      ) : !s || isRefusal(status.error) ? (
        <QueryError error={status.error} onRetry={() => status.refetch()} what="Google Calendar" />
      ) : s.connected ? (
        <GoogleCalendarConnected status={s} onReconnect={() => connect.mutate()} reconnecting={connect.isPending} />
      ) : (
        <>
          <Panel>
            <div className="hs-gintro">
              <span className="hs-tile hs-tile--accent" aria-hidden="true">
                <ArrowLeftRight size={22} />
              </span>
              <div className="hs-gintro__text">
                <strong>Connect your own Google account</strong>
              </div>
              <Button className="hs-gintro__action" variant="primary" onClick={() => connect.mutate()} loading={connect.isPending}>
                Connect Google Calendar
              </Button>
            </div>
          </Panel>
          {blocked && (
            <Callout tone="warning" title="Connecting won't work from this address">
              {REDIRECT_PROBLEM_TEXT[blocked]}
            </Callout>
          )}
        </>
      )}
    </SettingsSection>
  );
}
