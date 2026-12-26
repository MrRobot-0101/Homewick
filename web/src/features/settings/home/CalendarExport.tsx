import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, Check, Copy, ExternalLink, Link2, RotateCcw, ShieldAlert, Trash2 } from 'lucide-react';
import type { CalendarExportInfo } from '@homewick/shared';
import { api, apiRequest, isRefusal } from '../../../lib/api';
import { withParentPin } from '../../auth/ParentPin';
import { useAuth } from '../../../lib/auth';
import { Button, LoadingBlock, toast, toastError } from '../../../ui';
import { SettingsSection } from '../SettingsSection';
import { Callout, Panel, QueryError } from './parts';
import { QrCode } from './QrCode';
import { copyText, isPrivateUrl } from './util';
import { safeHref } from '../../../lib/safeLink';

const EXPORT_KEY = ['feeds', 'export'] as const;
const GOOGLE_ADD_BY_URL = 'https://calendar.google.com/calendar/u/0/r/settings/addbyurl';

/** "Show Homewick in another calendar app": the household's secret ICS link, QR code and how to subscribe. */
export function CalendarExport() {
  const { isAdmin } = useAuth();
  const qc = useQueryClient();
  const [copied, setCopied] = useState(false);

  // The link is a credential: the server only gives it to admins, so nobody else asks.
  const q = useQuery({ queryKey: EXPORT_KEY, queryFn: () => api.get<CalendarExportInfo>('/api/calendar/export'), staleTime: 5 * 60_000, enabled: isAdmin });

  // The link is a lasting key to the whole calendar: replacing it or switching it off takes an admin's PIN (checked by the server).
  const rotate = useMutation({
    mutationFn: (turnOn: boolean) =>
      withParentPin(
        turnOn
          ? { title: 'Make a calendar link?', body: 'Keep it private.', confirmLabel: 'Make the link' }
          : {
              title: 'Reset the calendar link?',
              body: 'The current link stops working.',
              confirmLabel: 'Reset link',
              danger: true,
            },
        (parentPin) => api.post<CalendarExportInfo>('/api/calendar/export/rotate', { parentPin }),
      ),
    onSuccess: (data) => {
      if (!data) return;
      qc.setQueryData(EXPORT_KEY, data);
      toast('New link ready', 'success');
    },
    onError: toastError,
  });

  const switchOff = useMutation({
    mutationFn: () =>
      withParentPin(
        { title: 'Switch the calendar link off?', body: 'The link stops working.', confirmLabel: 'Switch off', danger: true },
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
      toast("Couldn't copy", 'error');
    }
  };

  const info = q.data;

  if (!isAdmin) {
    return (
      <SettingsSection title="Show Homewick in another calendar app">
        <Panel>
          <p className="muted">Ask a family admin for the calendar link.</p>
        </Panel>
      </SettingsSection>
    );
  }

  return (
    <SettingsSection title="Show Homewick in another calendar app" description="Read-only.">
      {q.isPending ? (
        <Panel>
          <LoadingBlock label="Fetching your calendar link…" />
        </Panel>
      ) : !info || isRefusal(q.error) ? (
        <QueryError error={q.error} onRetry={() => q.refetch()} what="the calendar link" />
      ) : !info.icsUrl || !info.webcalUrl ? (
        <Panel>
          <p className="muted">The calendar link is off.</p>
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
                <a className="h-btn h-btn--secondary h-btn--md" href={/^webcals?:\/\//i.test(info.webcalUrl) ? info.webcalUrl : safeHref(info.webcalUrl)}>
                  <CalendarPlus size={18} />
                  <span>Open in calendar app</span>
                </a>
                <a className="h-btn h-btn--secondary h-btn--md" href={GOOGLE_ADD_BY_URL} target="_blank" rel="noopener noreferrer">
                  <ExternalLink size={18} />
                  <span>Add to Google Calendar</span>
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
                Anyone with it can read the family calendar.
              </Callout>
              {isPrivateUrl(info.icsUrl) && (
                <Callout tone="info" title="This address only works at home">
                  For Google Calendar, copy it from Homewick's internet address.
                </Callout>
              )}
            </div>
            <figure className="hs-export__qr">
              <QrCode value={info.webcalUrl} label="QR code for the family calendar link" />
              <figcaption>Scan with a phone camera</figcaption>
            </figure>
          </Panel>

        </>
      )}
    </SettingsSection>
  );
}
