import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { format, parseISO } from 'date-fns';
import { AlertTriangle, Download, GitMerge, RefreshCw, SlidersHorizontal, Unplug } from 'lucide-react';
import clsx from 'clsx';
import type { Category, GoogleCalendarInfo, GoogleCalendarLink, GoogleCalendarLinkInput, GoogleSyncConflict, GoogleSyncDirection, GoogleSyncStatus, ID } from '@homewick/shared';
import { api, readFailed } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { useCategories } from '../../../lib/hooks';
import { AvatarStack, Button, Checkbox, Field, IconButton, LoadingBlock, MemberPicker, Modal, Select, Spinner, Switch, confirmDialog, toast, toastError } from '../../../ui';
import { GCAL_STATUS_KEY, ownAnswer, useDismissConflicts, useGoogleCalendars, useGoogleImport, useGoogleOptions } from './googleData';
import './google.css';
import { Callout, ChoiceGroup, Group, Meta, Panel } from './parts';
import { SendPreviewModal, type SendAsk } from './GoogleSendPreview';
import { plural, relativeTime } from './util';

/** One line of the list: a calendar on the Google account, linked to Homewick or not. */
interface Row {
  id: string;
  name: string;
  primary: boolean;
  writable: boolean;
  /** No longer on the Google account's list (deleted or unshared there). */
  missing: boolean;
  link: GoogleCalendarLink | null;
}

const DIRECTION_LABEL: Record<GoogleSyncDirection, string> = { 'two-way': 'Both ways', 'import-only': 'Into Homewick only' };

const PAST_CHOICES = [0, 1, 3, 6, 12, 24];
const FUTURE_CHOICES = [1, 3, 6, 12, 18, 24, 36];
const monthsText = (n: number, way: 'back' | 'ahead'): string => (n === 0 ? (way === 'back' ? 'From today' : 'None') : `${n} month${n === 1 ? '' : 's'} ${way}`);

/** "Mon 7 Dec, 14:05" */
const whenText = (iso: string): string => {
  try {
    return format(parseISO(iso), 'EEE d MMM, HH:mm');
  } catch {
    return '';
  }
};

function latest(links: GoogleCalendarLink[]): string | null {
  let best: string | null = null;
  for (const l of links) if (l.lastSyncedAt && (!best || l.lastSyncedAt > best)) best = l.lastSyncedAt;
  return best;
}

/** The connected state of the Google Calendar card: the account, its calendars and what each one does. */
export function GoogleCalendarConnected({ status, onReconnect, reconnecting }: { status: GoogleSyncStatus; onReconnect: () => void; reconnecting: boolean }) {
  const { me } = useAuth();
  const qc = useQueryClient();
  const categories = useCategories();
  const categoryMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  /** Waiting for the member to confirm what would go to Google (the server refuses without it). */
  const [asking, setAsking] = useState<{ ask: SendAsk; confirm: () => void } | null>(null);

  const working = status.configured && !status.needsReconnect;
  const sending = status.sendToGoogle === true;
  const calendars = useGoogleCalendars(working);
  const options = useGoogleOptions();
  const importer = useGoogleImport();
  const dismiss = useDismissConflicts();
  const range = status.importRange ?? { pastMonths: 3, futureMonths: 12 };
  const conflicts = status.conflicts ?? [];

  const setSending = async (on: boolean) => {
    if (on) {
      // First: exactly which events would leave, then an explicit confirm.
      setAsking({
        ask: { kind: 'switch-on' },
        confirm: () =>
          options.mutate(
            { sendToGoogle: true, confirmSendToGoogle: true },
            {
              onSuccess: () => {
                setAsking(null);
                toast('Homewick changes will now go to Google too', 'success');
              },
              onError: toastError,
            },
          ),
      });
      return;
    }
    const ok =
      status.pendingChanges === 0 ||
      (await confirmDialog({
        title: 'Stop sending to Google?',
        body: `${plural(status.pendingChanges, 'unsent change')} will stay in Homewick only.`,
        confirmLabel: 'Stop sending',
        danger: true,
      }));
    if (!ok) return;
    options.mutate({ sendToGoogle: false }, { onSuccess: () => toast('Homewick will only read from Google from now on', 'success'), onError: toastError });
  };

  const setRange = (change: { importPastMonths?: number; importFutureMonths?: number }) => options.mutate(change, { onError: toastError });

  const importAgain = () =>
    importer.mutate(undefined, {
      onSuccess: (r) => {
        if (r.failed.length) toast(`Couldn't read ${r.failed.join('; ')}`, 'error');
        else toast(r.added ? `Brought in ${plural(r.added, 'new event')}` : 'Everything was already here — nothing new to bring in', 'success');
      },
      onError: toastError,
    });

  const rows = useMemo<Row[]>(() => {
    const linkOf = new Map(status.links.map((l) => [l.googleCalendarId, l]));
    const listed: Row[] = (calendars.data ?? []).map((c: GoogleCalendarInfo) => ({ id: c.id, name: c.name, primary: c.primary, writable: c.writable, missing: false, link: linkOf.get(c.id) ?? null }));
    const seen = new Set(listed.map((r) => r.id));
    // Linked calendars Google no longer lists (or cannot list right now) still show, so they can be unticked.
    const rest: Row[] = status.links.filter((l) => !seen.has(l.googleCalendarId)).map((l) => ({ id: l.googleCalendarId, name: l.name, primary: false, writable: l.writable, missing: calendars.isSuccess, link: l }));
    return [...listed, ...rest];
  }, [calendars.data, calendars.isSuccess, status.links]);

  const applyStatus = (next: GoogleSyncStatus) => {
    qc.setQueryData(GCAL_STATUS_KEY, next);
    qc.invalidateQueries({ queryKey: ['events'] });
  };

  type Save = { links: GoogleCalendarLinkInput[]; busy: string; done?: string; confirmSend?: boolean };
  const saved = ownAnswer((next: GoogleSyncStatus, v: Save) => {
    applyStatus(next);
    const failed = next.links.find((l) => l.googleCalendarId === v.busy)?.lastError;
    if (failed) toast(`Saved, but Homewick couldn't read that calendar yet: ${failed}`, 'error');
    else if (v.done) toast(v.done, 'success');
  });
  const save = useMutation({
    mutationFn: (v: Save) => api.put<GoogleSyncStatus>('/api/gcal/links', { links: v.links, ...(v.confirmSend ? { confirmSend: true } : {}) }),
    onMutate: (v) => {
      setBusy(v.busy);
      return saved.onMutate();
    },
    onSuccess: saved.onSuccess,
    onError: (err) => {
      toastError(err);
      qc.invalidateQueries({ queryKey: ['feeds'] });
    },
    onSettled: () => setBusy(null),
  });

  const sync = useMutation({
    mutationFn: () => api.post<GoogleSyncStatus>('/api/gcal/sync'),
    ...ownAnswer((next: GoogleSyncStatus) => {
      applyStatus(next);
      const failed = next.links.filter((l) => l.lastError);
      if (next.needsReconnect) toast('Google has stopped letting Homewick in — connect again to carry on', 'error');
      else if (failed.length) toast(`Couldn't update ${failed.map((l) => l.name).join(', ')}`, 'error');
      else toast('Homewick and Google Calendar are in step', 'success');
    }),
    onError: toastError,
  });

  /** Everything currently linked, as the server wants it; settings that are not sent are kept. */
  const current = (): GoogleCalendarLinkInput[] => status.links.map((l) => ({ googleCalendarId: l.googleCalendarId }));

  const tick = (row: Row) => {
    // While sending to Google is on, the first calendar that can take changes is offered new Homewick events, once
    // it is synced and the member has seen which events would go there.
    const offerNew = sending && row.writable && !status.links.some((l) => l.pushTarget);
    save.mutate(
      { links: [...current(), { googleCalendarId: row.id }], busy: row.id, done: `${row.name} synced` },
      {
        onSuccess: (next) => {
          if (!offerNew || !next.links.some((l) => l.googleCalendarId === row.id && l.direction === 'two-way')) return;
          setAsking({
            ask: { kind: 'calendar', googleCalendarId: row.id, name: row.name, wholeFamily: false },
            confirm: () =>
              save.mutate(
                { links: [...next.links.map((l) => ({ googleCalendarId: l.googleCalendarId })).filter((l) => l.googleCalendarId !== row.id), { googleCalendarId: row.id, pushTarget: true }], busy: row.id, done: `New Homewick events go to ${row.name}`, confirmSend: true },
                { onSuccess: () => setAsking(null) },
              ),
          });
        },
      },
    );
  };

  const untick = async (row: Row) => {
    const count = row.link?.eventCount ?? 0;
    const ok = await confirmDialog({
      title: `Stop syncing ${row.name}?`,
      body: count ? `${plural(count, 'event')} will be removed from Homewick.` : undefined,
      confirmLabel: 'Stop syncing',
      danger: true,
    });
    if (ok) save.mutate({ links: current().filter((l) => l.googleCalendarId !== row.id), busy: row.id, done: `${row.name} is no longer synced` });
  };

  const saveOptions = (row: Row, changes: Omit<GoogleCalendarLinkInput, 'googleCalendarId'>) => {
    const links = current().map((l) => {
      if (l.googleCalendarId === row.id) return { ...l, ...changes };
      // Only one calendar takes new Homewick events: choosing this one moves it off the others.
      return changes.pushTarget ? { ...l, pushTarget: false } : l;
    });
    // More events would leave Homewick (newly taking new events, or newly whole-family ones): show which, then confirm.
    const before = row.link;
    const widens = sending && changes.pushTarget === true && (!before?.pushTarget || (changes.pushFamilyEvents === true && !before.pushFamilyEvents));
    if (!widens) {
      save.mutate({ links, busy: row.id, done: 'Saved' }, { onSuccess: () => setEditing(null) });
      return;
    }
    setEditing(null);
    setAsking({
      ask: { kind: 'calendar', googleCalendarId: row.id, name: row.name, wholeFamily: changes.pushFamilyEvents === true },
      confirm: () => save.mutate({ links, busy: row.id, done: 'Saved', confirmSend: true }, { onSuccess: () => setAsking(null) }),
    });
  };

  const lastChecked = latest(status.links);
  const editingRow = rows.find((r) => r.id === editing && r.link) ?? null;
  const twoWay = status.links.filter((l) => l.direction === 'two-way');
  const noTarget = working && sending && twoWay.length > 0 && !status.links.some((l) => l.pushTarget);

  return (
    <>
      {status.needsReconnect && (
        <Callout
          tone="danger"
          title="Google Calendar needs connecting again"
          action={
            <Button variant="primary" onClick={onReconnect} loading={reconnecting}>
              Connect again
            </Button>
          }
        >
          Nothing has been lost.
        </Callout>
      )}

      <Panel flush className="hs-gcal">
        <div className="hs-gcal__account">
          <span className="hs-tile hs-tile--accent" aria-hidden="true">
            <RefreshCw size={20} />
          </span>
          <div className="hs-gcal__who">
            <span className="hs-gcal__email">{status.email || 'Your Google account'}</span>
            <Meta>
              <span>{status.needsReconnect || !status.configured ? 'Not syncing' : sync.isPending ? 'Checking now…' : status.links.length === 0 ? 'Connected' : lastChecked ? `Checked ${relativeTime(lastChecked)}` : 'Not checked yet'}</span>
              <span>{sending ? 'Both ways' : 'Into Homewick only'}</span>
              {status.pendingChanges > 0 && <span>{plural(status.pendingChanges, 'change')} waiting to go to Google</span>}
            </Meta>
          </div>
          <div className="hs-gcal__actions">
            {working && status.links.length > 0 && (
              <Button icon={<RefreshCw size={17} className={clsx(sync.isPending && 'hs-spin')} />} onClick={() => sync.mutate()} disabled={sync.isPending}>
                Sync now
              </Button>
            )}
            <Button variant="ghost" icon={<Unplug size={17} />} onClick={() => setDisconnecting(true)}>
              Disconnect
            </Button>
          </div>
        </div>

        {calendars.isLoading ? (
          <div className="hs-gcal__list">
            <LoadingBlock label="Fetching your calendars from Google…" />
          </div>
        ) : (
          <>
            {readFailed(calendars) && working && (
              <div className="hs-gcal__list hs-gcal__note">
                <Callout
                  tone="warning"
                  title="Couldn't fetch your list of calendars"
                  action={
                    <Button icon={<RefreshCw size={16} />} onClick={() => calendars.refetch()}>
                      Try again
                    </Button>
                  }
                >
                  {calendars.error instanceof Error ? calendars.error.message : 'Something went wrong.'}
                </Callout>
              </div>
            )}
            {rows.length > 0 && (
              <ul className="hs-rows hs-gcal__list" aria-label="Your Google calendars">
                {rows.map((row) => (
                  <CalendarRow key={row.id} row={row} sending={sending} category={row.link?.categoryId ? categoryMap.get(row.link.categoryId) : undefined} busy={busy === row.id} locked={!working || save.isPending} onTick={() => tick(row)} onUntick={() => untick(row)} onOptions={() => setEditing(row.id)} />
                ))}
              </ul>
            )}
          </>
        )}
      </Panel>

      {working && calendars.isSuccess && status.links.length === 0 && rows.length > 0 && (
        <p className="hs-quiet muted">
          Tick the calendars you want.
        </p>
      )}

      {conflicts.length > 0 && <ConflictList conflicts={conflicts} busy={dismiss.isPending} onDismiss={(ids) => dismiss.mutate(ids, { onError: toastError })} />}

      <Panel>
        <Switch
          checked={sending}
          disabled={!working || options.isPending}
          onChange={setSending}
          label="Also send Homewick changes to Google"
          description={sending ? 'On calendars set to “Both ways”.' : undefined}
        />
      </Panel>
      {noTarget && (
        <Callout tone="info" title="Events made in Homewick aren't going to Google yet">
          Switch on "New Homewick events go here" in a calendar's options.
        </Callout>
      )}

      {status.links.length > 0 && (
        <details className="hs-details">
          <summary>More options: how much to import</summary>
          <div className="hs-details__body gc-import">
            <div className="gc-import__range">
              <Field label="Go back">
                <Select value={range.pastMonths} disabled={options.isPending} onChange={(e) => setRange({ importPastMonths: Number(e.target.value) })}>
                  {[...new Set([...PAST_CHOICES, range.pastMonths])].sort((a, b) => a - b).map((n) => (
                    <option key={n} value={n}>
                      {monthsText(n, 'back')}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Look ahead">
                <Select value={range.futureMonths} disabled={options.isPending} onChange={(e) => setRange({ importFutureMonths: Number(e.target.value) })}>
                  {[...new Set([...FUTURE_CHOICES, range.futureMonths])].sort((a, b) => a - b).map((n) => (
                    <option key={n} value={n}>
                      {monthsText(n, 'ahead')}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <div>
              <Button icon={<Download size={17} />} onClick={importAgain} loading={importer.isPending} disabled={!working}>
                Import again
              </Button>
            </div>
          </div>
        </details>
      )}

      {editingRow?.link && <OptionsModal row={editingRow} link={editingRow.link} sending={sending} categories={categories} myName={me?.name ?? 'you'} saving={save.isPending} onClose={() => setEditing(null)} onSave={(changes) => saveOptions(editingRow, changes)} />}
      {disconnecting && <DisconnectModal status={status} onClose={() => setDisconnecting(false)} />}
      {asking && <SendPreviewModal ask={asking.ask} busy={options.isPending || save.isPending} onConfirm={asking.confirm} onClose={() => setAsking(null)} />}
    </>
  );
}

function CalendarRow({ row, sending, category, busy, locked, onTick, onUntick, onOptions }: { row: Row; sending: boolean; category: Category | undefined; busy: boolean; locked: boolean; onTick: () => void; onUntick: () => void; onOptions: () => void }) {
  const { link } = row;
  const direction: GoogleSyncDirection = sending && link?.direction === 'two-way' ? 'two-way' : 'import-only';
  return (
    <li className={clsx('hs-gcal__item', (busy || locked) && 'is-locked')} aria-busy={busy}>
      <div className="hs-gcal__line">
        <Checkbox
          checked={Boolean(link)}
          onChange={(on) => (on ? onTick() : onUntick())}
          color={category?.color}
          label={
            <span className="hs-gcal__name">
              <span className="hs-row__name">{row.name}</span>
              {row.primary && <span className="hs-badge">Main</span>}
              {!row.writable && <span className="hs-badge">View only</span>}
              {sending && link?.pushTarget && <span className="hs-badge hs-badge--accent">New Homewick events go here</span>}
            </span>
          }
        />
        {busy ? (
          <span className="hs-gcal__busy" role="status" aria-label="Working…">
            <Spinner size={18} />
          </span>
        ) : (
          link && (
            <IconButton label={`Options for ${row.name}`} onClick={onOptions} disabled={locked}>
              <SlidersHorizontal size={18} />
            </IconButton>
          )
        )}
      </div>
      {link && (
        <div className="hs-gcal__detail">
          <Meta>
            <span>{DIRECTION_LABEL[direction]}</span>
            <span>{plural(link.eventCount, 'event')}</span>
            {category && (
              <span>
                {category.icon} {category.name}
              </span>
            )}
            {link.memberIds.length === 0 && <span>Whole family</span>}
            {sending && link.pushFamilyEvents && <span>Takes whole-family events</span>}
          </Meta>
          {link.memberIds.length > 0 && <AvatarStack memberIds={link.memberIds} size={22} />}
          {row.missing && (
            <p className="hs-feed__error" role="status">
              <AlertTriangle size={15} aria-hidden="true" />
              <span>No longer in your Google account.</span>
            </p>
          )}
          {link.lastError && !row.missing && (
            <p className="hs-feed__error" role="status">
              <AlertTriangle size={15} aria-hidden="true" />
              <span>{link.lastError}</span>
            </p>
          )}
        </div>
      )}
    </li>
  );
}

function OptionsModal({ row, link, sending, categories, myName, saving, onClose, onSave }: { row: Row; link: GoogleCalendarLink; sending: boolean; categories: Category[]; myName: string; saving: boolean; onClose: () => void; onSave: (changes: Omit<GoogleCalendarLinkInput, 'googleCalendarId'>) => void }) {
  // A calendar Google now only lets this person look at can go one way only.
  const [direction, setDirection] = useState<GoogleSyncDirection>(row.writable ? link.direction : 'import-only');
  const [categoryId, setCategoryId] = useState<ID | null>(link.categoryId);
  const [memberIds, setMemberIds] = useState<ID[]>(link.memberIds);
  const [pushTarget, setPushTarget] = useState(link.pushTarget);
  const [pushFamilyEvents, setPushFamilyEvents] = useState(link.pushFamilyEvents);

  // A category removed elsewhere while this is open should not be sent back.
  useEffect(() => {
    if (categoryId && categories.length && !categories.some((c) => c.id === categoryId)) setCategoryId(null);
  }, [categories, categoryId]);

  const twoWay = direction === 'two-way';

  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSave({ direction, categoryId, memberIds, pushTarget: twoWay && pushTarget, pushFamilyEvents: twoWay && pushTarget && pushFamilyEvents });
  };

  const formId = 'hs-gcal-form';
  return (
    <Modal
      open
      onClose={onClose}
      title={row.name}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form={formId} loading={saving}>
            Save
          </Button>
        </>
      }
    >
      <form id={formId} className="hs-form" onSubmit={submit} noValidate>
        {row.writable && !sending ? (
          <Callout tone="neutral">Read-only here. To send changes back, switch on “Also send Homewick changes to Google”.</Callout>
        ) : row.writable ? (
          <Group label="Which way do changes go?" hint={twoWay ? undefined : "Its events can't be edited in Homewick."}>
            <ChoiceGroup<GoogleSyncDirection>
              label="Which way do changes go?"
              columns={2}
              value={direction}
              onChange={setDirection}
              options={[
                { value: 'two-way', label: DIRECTION_LABEL['two-way'] },
                { value: 'import-only', label: DIRECTION_LABEL['import-only'] },
              ]}
            />
          </Group>
        ) : (
          <Callout tone="neutral">Read-only in Google.</Callout>
        )}
        <Field label="Category">
          <Select value={categoryId ?? ''} onChange={(e) => setCategoryId(e.target.value || null)}>
            <option value="">No category</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.icon} {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Group label="Whose events are these?" hint="Leave empty for a whole-family calendar">
          <MemberPicker multiple value={memberIds} onChange={setMemberIds} />
        </Group>
        {row.writable && sending && (
          <div className="hs-gcal__switches">
            <Switch checked={twoWay && pushTarget} onChange={setPushTarget} disabled={!twoWay} label="New Homewick events go here" description={`Events that include ${myName}, even with other people on them.`} />
            <Switch checked={twoWay && pushTarget && pushFamilyEvents} onChange={setPushFamilyEvents} disabled={!twoWay || !pushTarget} label="Whole-family events too" description="Events with nobody picked." />
          </div>
        )}
      </form>
    </Modal>
  );
}

function DisconnectModal({ status, onClose }: { status: GoogleSyncStatus; onClose: () => void }) {
  const qc = useQueryClient();
  const [removeEvents, setRemoveEvents] = useState(false);

  const disconnect = useMutation({
    mutationFn: () => api.delete<{ ok: true; removedEvents: number }>(`/api/gcal/connection?keepEvents=${removeEvents ? 0 : 1}`),
    onSuccess: ({ removedEvents }) => {
      qc.invalidateQueries({ queryKey: ['feeds'] });
      qc.invalidateQueries({ queryKey: ['events'] });
      toast(removedEvents ? `Google Calendar disconnected — ${plural(removedEvents, 'event')} removed from Homewick` : 'Google Calendar disconnected', 'success');
      onClose();
    },
    onError: toastError,
  });

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title="Disconnect Google Calendar?"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => disconnect.mutate()} loading={disconnect.isPending}>
            Disconnect
          </Button>
        </>
      }
    >
      <p>Nothing is deleted from Google Calendar.</p>
      <Checkbox checked={removeEvents} onChange={setRemoveEvents} label="Also remove Google events from Homewick" />
    </Modal>
  );
}

/** Clashes: the same event changed in Homewick and in Google before they caught up, and which version was kept. */
function ConflictList({ conflicts, busy, onDismiss }: { conflicts: GoogleSyncConflict[]; busy: boolean; onDismiss: (ids?: ID[]) => void }) {
  return (
    <Callout
      tone="warning"
      icon={<GitMerge size={18} />}
      title={conflicts.length === 1 ? 'An event was changed in both places' : `${conflicts.length} events were changed in both places`}
      action={
        <Button size="sm" onClick={() => onDismiss()} loading={busy}>
          {conflicts.length === 1 ? 'Got it' : 'Clear all'}
        </Button>
      }
    >
      <p className="gc-conflicts__lead">The latest change was kept:</p>
      <ul className="gc-conflicts">
        {conflicts.slice(0, 8).map((c) => (
          <li key={c.id}>
            <strong>“{c.title}”</strong>{' '}
            <span>
              {c.kind === 'deleted' ? '— deleted in one place and changed in the other: ' : '— changed in both: '}
              {c.kept === 'google' ? 'went with Google' : 'went with Homewick'}
            </span>
            <span className="muted"> · {whenText(c.at)}</span>
          </li>
        ))}
      </ul>
    </Callout>
  );
}
