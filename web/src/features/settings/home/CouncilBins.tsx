import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { Landmark, MapPin, Pencil, RefreshCw } from 'lucide-react';
import type { Bin, CouncilConnectionPlus, CouncilDisconnectResult, CouncilHosting, CouncilStatusPlus } from '@homewick/shared';
import { api, isRefusal } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { Button, LoadingBlock, Modal, Switch, toast, toastError } from '../../../ui';
import { SettingsSection } from '../SettingsSection';
import { CouncilSetup, DateRun, ServerHelp, typeKey } from './CouncilSetup';
import { COUNCIL_KEY, useCouncilStatus } from './data';
import { BinSwatch, Callout, Meta, Panel, QueryError } from './parts';
import { addDaysIso, capitalise, fmtDay, plural, relativeTime, toIso, todayIso } from './util';
import { isPlusRequired, PlusNotice, useFeature } from '../../../lib/licence';

/** "next check tonight", "trying again at 20:15" — when Homewick will next ask the council. */
export function nextCheckText(nextIso: string | null, failing: boolean, now = new Date()): string {
  if (!nextIso) return '';
  const next = new Date(nextIso);
  if (Number.isNaN(next.getTime())) return '';
  const what = failing ? 'trying again' : 'next check';
  if (next.getTime() - now.getTime() < 15 * 60_000) return `${what} shortly`;
  const day = toIso(next);
  const today = toIso(now);
  const tomorrow = addDaysIso(today, 1);
  // The nightly check runs in the small hours, which people think of as "tonight".
  if (next.getHours() < 6 && (day === today || day === tomorrow)) return `${what} tonight`;
  const time = format(next, 'HH:mm');
  if (day === today) return `${what} at ${time}`;
  if (day === tomorrow) return `${what} tomorrow at ${time}`;
  return `${what} on ${fmtDay(day)}`;
}

/** The saved address in one line, using the council's own names for what it was given (UPRN, USRN, property ID…). */
function addressSummary(c: CouncilConnectionPlus): string {
  if (c.addressLabel) return c.addressLabel;
  if (c.details?.length) return c.details.map((d) => (d.label === 'Postcode' || d.label === 'House' ? d.value : `${d.label} ${d.value}`)).join(' · ');
  const parts = [c.houseNumber, c.postcode].filter(Boolean);
  if (parts.length === 0 && c.uprn) parts.push(`UPRN ${c.uprn}`);
  if (parts.length === 0 && c.url) {
    try {
      parts.push(new URL(c.url).hostname.replace(/^www\./, ''));
    } catch {
      /* not shown */
    }
  }
  return parts.join(', ');
}

/** Settings → Bin days → "Get bin days from your council". */
export function CouncilBinsCard({ bins, onAddByHand }: { bins: Bin[]; onAddByHand?: () => void }) {
  const { isAdult, isAdmin } = useAuth();
  const qc = useQueryClient();
  const statusQ = useCouncilStatus();
  const { access, loading: licenceLoading } = useFeature('bins.councilIntegration');
  // Without Plus there is nothing to load or retry: the notice says why, and bins are added by hand below.
  const unavailable = (!licenceLoading && access !== 'full') || isPlusRequired(statusQ.error);
  const [setup, setSetup] = useState<'new' | 'change' | 'review' | null>(null);
  const [stopping, setStopping] = useState(false);

  const status = statusQ.data;
  const connection = status?.connection ?? null;

  const refresh = useMutation({
    mutationFn: () => api.post<CouncilStatusPlus>('/api/bins/council/refresh'),
    onSuccess: (fresh) => {
      qc.setQueryData(COUNCIL_KEY, fresh);
      qc.invalidateQueries({ queryKey: ['bins'] });
      const failed = fresh.connection?.lastError;
      if (failed) toast(failed.message, 'error');
      else toast('Bin days are up to date', 'success');
    },
    onError: toastError,
  });

  const recheck = useMutation({
    mutationFn: () => api.get<CouncilStatusPlus>('/api/bins/council?recheck=1'),
    onSuccess: (fresh) => {
      qc.setQueryData(COUNCIL_KEY, fresh);
      if (!fresh.helper.available) toast("Council helper still not available", 'info');
    },
    onError: toastError,
  });

  const title = connection ? 'Bin days from your council' : 'Get bin days from your council';

  return (
    <SettingsSection title={title}>
      <PlusNotice feature="bins.councilIntegration" compact />
      {unavailable ? (
        // The server said Plus is needed before this device's copy of the licence caught up.
        access === 'full' && statusQ.error ? (
          <Panel>
            <p className="muted hs-quiet">{statusQ.error.message}</p>
          </Panel>
        ) : null
      ) : statusQ.isPending ? (
        <Panel>
          <LoadingBlock label="Checking…" />
        </Panel>
      ) : !status || isRefusal(statusQ.error) ? (
        <QueryError error={statusQ.error} onRetry={() => statusQ.refetch()} what="the council set-up" />
      ) : connection ? (
        <Connected
          connection={connection}
          bins={bins}
          canEdit={isAdult}
          isAdmin={isAdmin}
          hosting={status.hosting ?? 'self'}
          refreshing={refresh.isPending}
          onRefresh={() => refresh.mutate()}
          onChange={() => setSetup('change')}
          onReview={() => setSetup('review')}
          onStop={() => setStopping(true)}
        />
      ) : !isAdult ? (
        <Panel>
          <p className="muted hs-quiet">Not set up yet.</p>
        </Panel>
      ) : status.builtinCouncils === 0 && !status.helper.available ? (
        <Callout
          tone="neutral"
          title="Not available on this server"
          action={
            <Button icon={<RefreshCw size={16} />} onClick={() => recheck.mutate()} loading={recheck.isPending}>
              Check again
            </Button>
          }
        >
          <ServerHelp reason={status.hosting === 'cloud' ? 'restricted' : 'not_installed'} isAdmin={isAdmin} hosting={status.hosting ?? 'self'} />
        </Callout>
      ) : (
        <Panel>
          <div className="hs-gintro">
            <span className="hs-tile hs-tile--accent" aria-hidden="true">
              <Landmark size={22} />
            </span>
            <div className="hs-gintro__text">
              <strong>Look up bin days automatically</strong>
            </div>
            <Button variant="primary" className="hs-gintro__action hs-tap" onClick={() => setSetup('new')}>
              Set up
            </Button>
          </div>
          {status.drift && isAdmin && <DriftNote drift={status.drift} />}
          <p className="hs-council__manual">Or add your bins by hand under “Your bins” below: that always works.</p>
        </Panel>
      )}

      {setup && status && <CouncilSetup status={status} bins={bins} mode={setup} onClose={() => setSetup(null)} onManual={onAddByHand} />}
      {stopping && connection && <StopDialog connection={connection} bins={bins} onClose={() => setStopping(false)} />}
    </SettingsSection>
  );
}

/** For whoever runs the server: the installed helper's list is not the one Homewick's reviewed rules were read against. */
function DriftNote({ drift }: { drift: NonNullable<CouncilStatusPlus['drift']> }) {
  const parts = [
    drift.installedVersion && drift.installedVersion !== drift.bundledVersion ? `The helper on this server is version ${drift.installedVersion}; Homewick's rules were checked against ${drift.bundledVersion}.` : '',
    drift.changed.length ? `${plural(drift.changed.length, 'council')} ask for different details than Homewick expects.` : '',
    drift.reviewedAffected.length ? `Check ${drift.reviewedAffected.length === 1 ? 'one council' : `${drift.reviewedAffected.length} councils`} that Homewick reviewed by hand: the helper now describes ${drift.reviewedAffected.length === 1 ? 'it' : 'them'} differently.` : '',
  ].filter(Boolean);
  if (parts.length === 0) return null;
  return (
    <div className="hs-council__notice">
      <Callout tone="neutral" title="The helper on this server differs from the one Homewick expects">
        {parts.join(' ')}
      </Callout>
    </div>
  );
}

function Connected({
  connection,
  bins,
  canEdit,
  isAdmin,
  hosting,
  refreshing,
  onRefresh,
  onChange,
  onReview,
  onStop,
}: {
  connection: CouncilConnectionPlus;
  bins: Bin[];
  canEdit: boolean;
  isAdmin: boolean;
  hosting: CouncilHosting;
  refreshing: boolean;
  onRefresh: () => void;
  onChange: () => void;
  onReview: () => void;
  onStop: () => void;
}) {
  const address = addressSummary(connection);
  const failed = connection.lastError;

  /** Each Homewick bin the council feeds, with the council's names for it and its coming dates. */
  const fed = useMemo(() => {
    const today = todayIso();
    const rows = new Map<string, { bin: Bin; types: string[]; dates: Set<string> }>();
    for (const m of connection.mappings) {
      const bin = m.binId ? bins.find((b) => b.id === m.binId) : undefined;
      if (!bin) continue;
      const row = rows.get(bin.id) ?? { bin, types: [], dates: new Set<string>() };
      row.types.push(m.type);
      for (const c of connection.collections) if (typeKey(c.type) === typeKey(m.type) && c.date >= today) row.dates.add(c.date);
      rows.set(bin.id, row);
    }
    return bins.flatMap((b) => {
      const row = rows.get(b.id);
      return row ? [{ ...row, dates: [...row.dates].sort() }] : [];
    });
  }, [connection, bins]);
  const ignored = connection.mappings.filter((m) => m.binId === null).map((m) => m.type);

  const updated = connection.lastFetchedAt ? `Updated ${relativeTime(connection.lastFetchedAt)}` : 'Not updated yet';
  const next = nextCheckText(connection.nextRefreshAt, Boolean(failed));

  return (
    <Panel flush className="hs-council">
      <div className="hs-council__head">
        <span className="hs-tile hs-tile--accent" aria-hidden="true">
          <Landmark size={22} />
        </span>
        <div className="hs-council__who">
          <span className="hs-council__name">{connection.councilName}</span>
          {address && (
            <span className="hs-council__address-line">
              <MapPin size={14} aria-hidden="true" />
              {address}
            </span>
          )}
          <Meta>
            <span>{updated}</span>
            {next && <span>{next}</span>}
          </Meta>
        </div>
      </div>

      {connection.review?.state === 'reconfirm' && (
        <div className="hs-council__notice">
          <Callout
            tone="warning"
            title={connection.review.held ? 'Choose your property again' : 'Please check this property'}
            action={canEdit && <Button onClick={onChange}>Choose property</Button>}
          >
            {connection.review.message}
          </Callout>
        </div>
      )}

      {failed && failed.reason !== 'reconfirm' && (
        <div className="hs-council__notice">
          <Callout tone="warning" title="Couldn’t get the latest dates">
            {failed.message} {connection.lastFetchedAt ? `Using dates from ${relativeTime(connection.lastFetchedAt)}.` : ''} {next ? `${capitalise(next)}.` : ''}
            <ServerHelp reason={failed.reason} isAdmin={isAdmin} hosting={hosting} />
          </Callout>
        </div>
      )}

      {connection.unmappedTypes.length > 0 && (
        <div className="hs-council__notice">
          <Callout tone="info" title={connection.unmappedTypes.length === 1 ? 'A council bin isn’t shown' : 'Some council bins aren’t shown'} action={canEdit && <Button onClick={onReview}>Choose what to do</Button>}>
            {connection.unmappedTypes.join(', ')}
          </Callout>
        </div>
      )}

      {fed.length > 0 ? (
        <ul className="hs-rows hs-council__bins">
          {fed.map(({ bin, types, dates }) => {
            const otherName = types.filter((t) => typeKey(t) !== typeKey(bin.name));
            return (
              <li key={bin.id} className="hs-row">
                <BinSwatch color={bin.color} icon={bin.icon} size={36} dimmed={!bin.active} />
                <div className="hs-row__main">
                  <div className="hs-row__title">
                    <span className="hs-row__name">{bin.name}</span>
                    {!bin.active && <span className="hs-badge">Paused</span>}
                  </div>
                  <span className="hs-council__dates">
                    <DateRun dates={dates} show={4} />
                  </span>
                  {otherName.length > 0 && <span className="hs-row__notes">The council calls it “{otherName.join('”, “')}”</span>}
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="hs-council__empty muted">No council bins shown.</p>
      )}

      {ignored.length > 0 && <p className="hs-council__ignored">Not shown: {ignored.join(', ')}</p>}

      {canEdit && (
        <div className="hs-council__actions">
          <Button icon={<RefreshCw size={16} />} onClick={onRefresh} loading={refreshing} className="hs-tap">
            Update now
          </Button>
          <Button icon={<Pencil size={16} />} onClick={onChange} className="hs-tap">
            Change
          </Button>
          <Button variant="ghost" className="hs-tap hs-danger-text hs-council__stop" onClick={onStop}>
            Stop using council dates
          </Button>
        </div>
      )}
    </Panel>
  );
}

/** Confirm switching the council off, and choose what happens to the dates already fetched. */
function StopDialog({ connection, bins, onClose }: { connection: CouncilConnectionPlus; bins: Bin[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [keep, setKeep] = useState(true);
  const fed = bins.filter((b) => b.fromCouncil);
  const noRepeat = fed.filter((b) => !b.rrule);

  const stop = useMutation({
    mutationFn: () => api.delete<CouncilDisconnectResult>(`/api/bins/council?keep=${keep ? 1 : 0}`),
    onSuccess: (result) => {
      qc.setQueryData<CouncilStatusPlus>(COUNCIL_KEY, (old) => (old ? { ...old, connection: null } : old));
      qc.invalidateQueries({ queryKey: ['bins'] });
      if (result.needSchedule.length > 0) {
        toast(`Council dates stopped. Add a repeat to ${result.needSchedule.map((b) => b.name).join(', ')}.`, 'info');
      } else if (result.removed > 0) {
        toast(`Council dates stopped and ${plural(result.removed, 'bin')} removed`, 'success');
      } else {
        toast('Council dates stopped', 'success');
      }
      onClose();
    },
    onError: toastError,
  });

  return (
    <Modal
      open
      onClose={onClose}
      title="Stop using council dates?"
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => stop.mutate()} loading={stop.isPending}>
            Stop
          </Button>
        </>
      }
    >
      <div className="hs-form">
        <p>Your bins stay.</p>
        <Switch
          checked={keep}
          onChange={setKeep}
          label="Keep the dates already fetched"
          description={
            noRepeat.length === 0
              ? undefined
              : keep
                ? `${noRepeat.map((b) => b.name).join(', ')}: no repeat set, so ${noRepeat.length === 1 ? 'it stops' : 'they stop'} when the dates run out.`
                : `${noRepeat.map((b) => b.name).join(', ')}: no repeat set, so ${noRepeat.length === 1 ? 'it' : 'they'} will be deleted.`
          }
        />
      </div>
    </Modal>
  );
}
