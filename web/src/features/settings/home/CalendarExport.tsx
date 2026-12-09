import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, Check, Copy, ExternalLink, Link2, RotateCcw, ShieldAlert, Trash2 } from 'lucide-react';
import type { CalendarExportInfo } from '@hearth/shared';
import { api, apiRequest } from '../../../lib/api';
import { withParentPin } from '../../auth/ParentPin';
import { useAuth } from '../../../lib/auth';
import { Button, LoadingBlock, SegmentedControl, toast, toastError } from '../../../ui';
import { SettingsSection } from '../SettingsSection';
import { Callout, Panel, QueryError } from './parts';
import { QrCode } from './QrCode';
import { copyText, isPrivateUrl } from './util';

type Guide = 'google' | 'apple' | 'other';
const EXPORT_KEY = ['feeds', 'export'] as const;
const GOOGLE_ADD_BY_URL = 'https://calendar.google.com/calendar/u/0/r/settings/addbyurl';

/** "Show Hearth in another calendar app": the household's secret ICS link, QR code and how to subscribe. */
export function CalendarExport() {
  const { isAdmin } = useAuth();
  const qc = useQueryClient();
  const [guide, setGuide] = useState<Guide>('google');
  const [copied, setCopied] = useState(false);

  // The link is a credential: the server only gives it to admins, so nobody else asks.
  const q = useQuery({ queryKey: EXPORT_KEY, queryFn: () => api.get<CalendarExportInfo>('/api/calendar/export'), staleTime: 5 * 60_000, enabled: isAdmin });

  // The link is a lasting key to the whole calendar: replacing it or switching it off takes an admin's PIN (checked by the server).
  const rotate = useMutation({
    mutationFn: (turnOn: boolean) =>
      withParentPin(
        turnOn
          ? { title: 'Make a calendar link?', body: 'A new link for calendar apps to subscribe with. Keep it private.', confirmLabel: 'Make the link' }
          : {
              title: 'Reset the calendar link?',
              body: 'The current link stops working straight away. Every phone or calendar app that subscribed with it will need setting up again with the new link.',
              confirmLabel: 'Reset link',
              danger: true,
            },
        (parentPin) => api.post<CalendarExportInfo>('/api/calendar/export/rotate', { parentPin }),
      ),
    onSuccess: (data) => {
      if (!data) return;
      qc.setQueryData(EXPORT_KEY, data);
      toast('New link ready — any old one no longer works', 'success');
    },
    onError: toastError,
  });

  const switchOff = useMutation({
    mutationFn: () =>
      withParentPin(
        { title: 'Switch the calendar link off?', body: 'The link stops working straight away and calendar apps stop updating. You can make a new link later.', confirmLabel: 'Switch off', danger: true },
        (parentPin) => apiRequest<CalendarExportInfo>('DELETE', '/api/calendar/export', { parentPin }),
      ),
    onSuccess: (data) => {
      if (!data) return;
      qc.setQueryData(EXPORT_KEY, data);
      toast('Calendar link switched off', 'success');
    },
    onError: toastError,
  });

  const copy = async (text: string) => {
    if (await copyText(text)) {
      setCopied(true);
      toast('Link copied', 'success');
      window.setTimeout(() => setCopied(false), 2000);
    } else {
      toast("Couldn't copy — press and hold the link to copy it instead", 'error');
    }
  };

  const info = q.data;

  if (!isAdmin) {
    return (
      <SettingsSection title="Show Homewick in another calendar app" description="Read-only. Subscribe to the family calendar from any calendar app.">
        <Panel>
          <p className="muted">The family calendar's subscription link is private: only a family admin can see or share it. Ask an admin to add the family calendar to your calendar app for you.</p>
        </Panel>
      </SettingsSection>
    );
  }

  return (
    <SettingsSection title="Show Homewick in another calendar app" description="Read-only. Subscribe to the family calendar from any calendar app and Homewick events sit alongside your own there — to change them, come back to Homewick.">
      {q.isPending ? (
        <Panel>
          <LoadingBlock label="Fetching your calendar link…" />
        </Panel>
      ) : q.isError || !info ? (
        <QueryError error={q.error} onRetry={() => q.refetch()} what="the calendar link" />
      ) : !info.icsUrl || !info.webcalUrl ? (
        <Panel>
          <p className="muted">{isAdmin ? 'The calendar link is switched off: no calendar app can read the family calendar.' : 'The calendar link has been switched off by a family admin.'}</p>
          {isAdmin && (
            <Button variant="primary" icon={<Link2 size={18} />} onClick={() => rotate.mutate(true)} loading={rotate.isPending}>
              Make a new link
            </Button>
          )}
        </Panel>
      ) : (
        <>
          <Panel flush className="hs-export">
            <div className="hs-export__main">
              <div className="hs-group">
                <label className="hs-group__label" htmlFor="hs-ics-url">
                  Your family calendar link
                </label>
                <div className="hs-linkrow">
                  <input id="hs-ics-url" className="h-input hs-linkrow__input" readOnly value={info.icsUrl} onFocus={(e) => e.currentTarget.select()} spellCheck={false} />
                  <Button variant="primary" icon={copied ? <Check size={18} /> : <Copy size={18} />} onClick={() => copy(info.icsUrl ?? '')}>
                    {copied ? 'Copied' : 'Copy'}
                  </Button>
                </div>
              </div>
              <div className="hs-export__actions">
                <a className="h-btn h-btn--secondary h-btn--md" href={info.webcalUrl}>
                  <CalendarPlus size={18} />
                  <span>Open in calendar app</span>
                </a>
                {isAdmin && (
                  <>
                    <Button variant="ghost" icon={<RotateCcw size={18} />} onClick={() => rotate.mutate(false)} loading={rotate.isPending}>
                      Reset link
                    </Button>
                    <Button variant="ghost" icon={<Trash2 size={18} />} onClick={() => switchOff.mutate()} loading={switchOff.isPending}>
                      Switch off
                    </Button>
                  </>
                )}
              </div>
              <Callout tone="warning" icon={<ShieldAlert size={18} />} title="Keep this link private">
                Anyone who has it can read the whole family calendar, without signing in. {isAdmin ? 'If it ever gets shared by mistake, reset it or switch it off.' : 'If it ever gets shared by mistake, ask a family admin to reset it.'}
              </Callout>
              {isPrivateUrl(info.icsUrl) && (
                <Callout tone="info" title="This address only works at home">
                  Google fetches the calendar from the internet, so it can't reach a home-network address like this one. Calendar apps that fetch from the phone itself will update while it's on your Wi-Fi. For Google Calendar, open Homewick through its internet address and copy the link from there.
                </Callout>
              )}
            </div>
            <figure className="hs-export__qr">
              <QrCode value={info.webcalUrl} label="QR code for the family calendar link" />
              <figcaption>Scan with a phone camera to open the link there</figcaption>
            </figure>
          </Panel>

          <Panel flush className="hs-guide">
            <div className="hs-guide__tabs">
              <SegmentedControl<Guide>
                size="sm"
                value={guide}
                onChange={setGuide}
                options={[
                  { value: 'google', label: 'Android' },
                  { value: 'apple', label: 'iPhone' },
                  { value: 'other', label: 'Other apps' },
                ]}
              />
            </div>
            {guide === 'google' && (
              <>
                <p className="hs-guide__lead">Google Calendar on Android can't add a link from the phone itself — it takes a minute on a computer, once.</p>
                <ol className="hs-steps">
                  <li>Copy the link above.</li>
                  <li>
                    On a computer, open{' '}
                    <a href={GOOGLE_ADD_BY_URL} target="_blank" rel="noreferrer noopener">
                      Google Calendar <ExternalLink size={13} aria-hidden="true" />
                    </a>{' '}
                    signed in to the same Google account as your Android phone.
                  </li>
                  <li>
                    Next to <strong>Other calendars</strong> press <strong>+</strong>, then choose <strong>From URL</strong>.
                  </li>
                  <li>
                    Paste the link and press <strong>Add calendar</strong>.
                  </li>
                  <li>
                    On your phone, open the Google Calendar app, go to <strong>Settings</strong>, tap the new calendar and switch on <strong>Sync</strong>.
                  </li>
                </ol>
                <p className="hs-guide__note">Google only refreshes subscribed calendars every several hours — sometimes as little as once a day — so changes made in Homewick won't show up there straight away. Homewick itself is always up to date.</p>
              </>
            )}
            {guide === 'apple' && (
              <>
                <ol className="hs-steps">
                  <li>
                    Scan the QR code with the camera — or, if you're reading this on the device itself, tap <strong>Open in calendar app</strong>.
                  </li>
                  <li>
                    Tap <strong>Subscribe</strong>, then <strong>Add</strong>.
                  </li>
                </ol>
                <p className="hs-guide__note">Apple devices refresh subscribed calendars on their own schedule, usually every few hours.</p>
              </>
            )}
            {guide === 'other' && (
              <>
                <ol className="hs-steps">
                  <li>Copy the link above.</li>
                  <li>
                    In your calendar app, look for <strong>Subscribe to calendar</strong>, <strong>Add calendar from internet</strong> or <strong>From URL</strong>.
                  </li>
                  <li>Paste the link. Choose subscribe rather than import, so the calendar keeps itself up to date.</li>
                </ol>
                <p className="hs-guide__note">Works with Outlook, Thunderbird and most other calendar apps. Subscribed calendars are read-only: make changes in Homewick.</p>
              </>
            )}
          </Panel>
        </>
      )}
    </SettingsSection>
  );
}
