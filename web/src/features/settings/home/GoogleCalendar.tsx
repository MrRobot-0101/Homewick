import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight, Lock, Settings2, X } from 'lucide-react';
import { api } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { useMembers } from '../../../lib/hooks';
import { homewickNative } from '../../../native';
import { openExternal } from '../../../native/shell';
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
  expired: 'That took too long, or the page had already been used. Nothing was connected — please try again.',
  denied: 'You chose not to give Homewick access, so nothing was connected.',
  permission: "Homewick wasn't given permission to see and change your calendars. Try again, and on Google's screen leave the calendar box ticked.",
  no_refresh: "Google didn't give Homewick lasting access. Please try again.",
  not_configured: "Google Calendar hasn't been set up on this Homewick yet.",
  unreachable: "Homewick couldn't reach Google. Check the internet connection and try again.",
  exchange: "Google turned down this Homewick's details. Whoever runs Homewick should check the client ID and client secret in Settings → Integrations.",
  google: 'Google reported a problem and nothing was connected. Please try again.',
};

const formatNames = (names: string[]): string => (names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`);

/**
 * "Google Calendar": brings the signed-in adult's own Google calendars into
 * Hearth (which is also what Samsung Calendar shows), and sends Hearth changes
 * back only when they switch that on.
 */
/** `inGuide`: shown in the setup guide, so the one-time set-up appears in place and Google brings you back to the guide. */
export function GoogleCalendar({ inGuide = false }: { inGuide?: boolean } = {}) {
  const { isAdmin, isAdult } = useAuth();
  const qc = useQueryClient();
  const members = useMembers();
  const [params, setParams] = useSearchParams();
  const [problem, setProblem] = useState<string | null>(null);
  /** Inside the Android app the Google screen opens in the phone's browser; this is "we're waiting for you to come back". */
  const [waiting, setWaiting] = useState(false);
  const handled = useRef<string | null>(null);
  const status = useGoogleStatus();

  // Arriving back from Google: ?google=connected, or ?google=error&reason=…
  useEffect(() => {
    const result = params.get('google');
    if (!result) return;
    const key = params.toString();
    if (handled.current !== key) {
      handled.current = key;
      setWaiting(false);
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

  // Coming back to the app from the browser without the hand-back link: look again.
  useEffect(() => {
    if (!waiting) return;
    const look = () => {
      if (document.visibilityState === 'visible') qc.invalidateQueries({ queryKey: ['feeds'] });
    };
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, [waiting, qc]);

  const connect = useMutation({
    mutationFn: () => api.post<{ url: string }>('/api/gcal/connect', { returnTo: homewickNative() ? 'app' : 'web', ...(inGuide ? { page: 'setup' } : {}) }),
    onSuccess: ({ url }) => {
      setProblem(null);
      if (homewickNative()) {
        // Google refuses to sign people in inside an app's own web view: use the phone's browser.
        setWaiting(true);
        openExternal(url);
      } else {
        window.location.href = url;
      }
    },
    onError: toastError,
  });

  const s = status.data;
  const admins = members.filter((m) => m.role === 'admin').map((m) => m.name);
  const blocked = s ? redirectProblem(s.redirectUri) : null;

  return (
    <SettingsSection title="Google Calendar" description="Brings the events from your Google calendars into Homewick and keeps them up to date. Homewick only changes your Google Calendar if you switch that on. Samsung Calendar shows the same Google calendars, so it follows along too.">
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
      ) : status.isError || !s ? (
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
              <strong>Not set up on this Homewick yet</strong>
              {isAdmin ? (
                <span className="muted">Google needs to know about your Homewick before anyone can connect. It's free and takes about ten minutes, once — after that each adult connects with a couple of taps.</span>
              ) : (
                <span className="muted">
                  It needs switching on once for the whole household. Ask {admins.length ? formatNames(admins) : 'whoever runs Homewick'} to set up Google Calendar in Settings → Integrations.
                </span>
              )}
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
          Adults can each connect their own Google Calendar here. Events they bring in show up on the family calendar for everyone.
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
                <span className="muted">You'll sign in with Google and choose which of your calendars to bring into Homewick. Nothing is changed in Google unless you ask. Each adult connects their own account; you can disconnect at any time.</span>
              </div>
              <Button className="hs-gintro__action" variant="primary" onClick={() => connect.mutate()} loading={connect.isPending} disabled={waiting}>
                Connect Google Calendar
              </Button>
            </div>
          </Panel>
          {waiting && (
            <Callout tone="info" title="Finish in your browser">
              Google's sign-in has opened in your phone's browser. When it's done, tap <strong>Back to Homewick</strong> there — or just come back to this screen.
            </Callout>
          )}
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
