import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight, Lock, Settings2, X } from 'lucide-react';
import { api, isRefusal } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { useMembers } from '../../../lib/hooks';
import { homewickNative } from '../../../native';
import { Button, IconButton, LoadingBlock, toast, toastError } from '../../../ui';
import { SettingsSection } from '../SettingsSection';
import { GoogleCalendarConnected } from './GoogleCalendarConnected';
import { GoogleCalendarSetup } from './GoogleCalendarSetup';
import { useSettingsQuery } from '../HouseholdSection';
import { REDIRECT_PROBLEM_TEXT, redirectProblem, useGoogleStatus } from './googleData';
import { Callout, Panel, QueryError } from './parts';
import { PlusNotice } from '../../../lib/licence';

/** What to say when Google sends someone back without a connection. */
const PROBLEMS: Record<string, string> = {
  expired: 'That took too long, or was finished in another browser. Please press Connect again.',
  denied: "Access wasn't given, so nothing was connected.",
  permission: "Calendar permission wasn't given. Try again and leave the calendar box ticked.",
  no_refresh: "Google didn't grant lasting access. Please try again.",
  not_configured: "Google Calendar isn't set up yet.",
  unreachable: "Couldn't reach Google. Please try again.",
  exchange: "Google rejected the client ID or secret in Settings → Integrations.",
  google: 'Google reported a problem. Please try again.',
};

const formatNames = (names: string[]): string => (names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`);

/**
 * "Google Calendar": brings the signed-in adult's own Google calendars into
 * Homewick (which is also what Samsung Calendar shows), and sends Homewick changes
 * back only when they switch that on.
 */
/** `inGuide`: shown in the setup guide, so the one-time set-up appears in place and Google brings you back to the guide. */
export function GoogleCalendar({ inGuide = false }: { inGuide?: boolean } = {}) {
  const { isAdmin, isAdult } = useAuth();
  const qc = useQueryClient();
  const members = useMembers();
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
  const admins = members.filter((m) => m.role === 'admin').map((m) => m.name);
  const blocked = s ? redirectProblem(s.redirectUri) : null;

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
      ) : !s.configured ? (
        <Panel>
          <div className="hs-gintro">
            <span className="hs-tile hs-tile--accent" aria-hidden="true">
              <Settings2 size={22} />
            </span>
            <div className="hs-gintro__text">
              <strong>Not set up yet</strong>
              {!isAdmin && <span className="muted">Ask {admins.length ? formatNames(admins) : 'an admin'} to set it up.</span>}
            </div>
            {isAdmin && !inGuide && (
              <Link className="h-btn h-btn--primary h-btn--md hs-gintro__action" to="/settings/integrations">
                <span>Set up in Integrations</span>
              </Link>
            )}
          </div>
          {isAdmin && inGuide && <GoogleSetupInPlace />}
        </Panel>
      ) : !s.canConnect || !isAdult ? (
        <Callout tone="neutral" icon={<Lock size={16} />}>
          Adults only.
        </Callout>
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

/** The one-time Google set-up (normally in Settings → Integrations), shown in place in the setup guide. */
function GoogleSetupInPlace() {
  const settings = useSettingsQuery();
  if (!settings.data) return <LoadingBlock />;
  return <GoogleCalendarSetup clientId={settings.data.integrations.googleClientId} clientSecret={settings.data.integrations.googleClientSecret} />;
}
