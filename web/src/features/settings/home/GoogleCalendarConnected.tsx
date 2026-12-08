import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { format, parseISO } from 'date-fns';
import { AlertTriangle, Download, GitMerge, RefreshCw, SlidersHorizontal, Unplug } from 'lucide-react';
import clsx from 'clsx';
import type { Category, GoogleCalendarInfo, GoogleCalendarLink, GoogleCalendarLinkInput, GoogleSyncConflict, GoogleSyncDirection, GoogleSyncStatus, ID } from '@hearth/shared';
import { api } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { useCategories } from '../../../lib/hooks';
import { AvatarStack, Button, Checkbox, Field, IconButton, LoadingBlock, MemberPicker, Modal, Select, Spinner, Switch, confirmDialog, toast, toastError } from '../../../ui';
import { GCAL_STATUS_KEY, useDismissConflicts, useGoogleCalendars, useGoogleImport, useGoogleOptions } from './googleData';
import './google.css';
import { Callout, ChoiceGroup, Group, Meta, Panel } from './parts';
import { plural, relativeTime } from './util';

/** One line of the list: a calendar on the Google account, linked to Hearth or not. */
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

  const working = !status.needsReconnect;
  const sending = status.sendToGoogle === true;
  const calendars = useGoogleCalendars(working);
  const options = useGoogleOptions();
  const importer = useGoogleImport();
  const dismiss = useDismissConflicts();
  const range = status.importRange ?? { pastMonths: 3, futureMonths: 12 };
  const conflicts = status.conflicts ?? [];

  const setSending = async (on: boolean) => {
    const ok = on
      ? await confirmDialog({
          title: 'Send Homewick changes to Google?',
          body: 'Events you add, change or delete in Homewick will be added, changed or deleted in your Google Calendar too — only on calendars set to “Both ways”. You can switch this off at any time.',
          confirmLabel: 'Turn on',
        })
      : status.pendingChanges === 0 ||
        (await confirmDialog({
          title: 'Stop sending to Google?',
          body: `${plural(status.pendingChanges, 'change')} not sent yet will stay in Homewick only. Events from Google become read-only in Homewick again.`,
          confirmLabel: 'Stop sending',
          danger: true,
        }));
    if (!ok) return;
    options.mutate(
      { sendToGoogle: on },
      {
        onSuccess: () => toast(on ? 'Homewick changes will now go to Google too' : 'Homewick will only read from Google from now on', 'success'),
        onError: toastError,
      },
    );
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

  const save = useMutation({
    mutationFn: (v: { links: GoogleCalendarLinkInput[]; busy: string; done?: string }) => api.put<GoogleSyncStatus>('/api/gcal/links', { links: v.links }),
    onMutate: (v) => setBusy(v.busy),
    onSuccess: (next, v) => {
      applyStatus(next);
      const failed = next.links.find((l) => l.googleCalendarId === v.busy)?.lastError;
      if (failed) toast(`Saved, but Homewick couldn't read that calendar yet: ${failed}`, 'error');
      else if (v.done) toast(v.done, 'success');
    },
    onError: (err) => {
      toastError(err);
      qc.invalidateQueries({ queryKey: ['feeds'] });
    },
    onSettled: () => setBusy(null),
  });

  const sync = useMutation({
    mutationFn: () => api.post<GoogleSyncStatus>('/api/gcal/sync'),
    onSuccess: (next) => {
      applyStatus(next);
      const failed = next.links.filter((l) => l.lastError);
      if (next.needsReconnect) toast('Google has stopped letting Homewick in — connect again to carry on', 'error');
      else if (failed.length) toast(`Couldn't update ${failed.map((l) => l.name).join(', ')}`, 'error');
      else toast('Homewick and Google Calendar are in step', 'success');
    },
    onError: toastError,
  });

  /** Everything currently linked, as the server wants it; settings that are not sent are kept. */
  const current = (): GoogleCalendarLinkInput[] => status.links.map((l) => ({ googleCalendarId: l.googleCalendarId }));

  const tick = (row: Row) => {
    // While sending to Google is on, the first calendar that can take changes also receives new Hearth events.
    const takeNew = sending && row.writable && !status.links.some((l) => l.pushTarget);
    save.mutate({
      links: [...current(), { googleCalendarId: row.id, ...(takeNew ? { pushTarget: true } : {}) }],
      busy: row.id,
      done: takeNew ? `${row.name} is in step — new Homewick events for you go there too` : `${row.name} now shows in Homewick`,
    });
  };

  const untick = async (row: Row) => {
    const count = row.link?.eventCount ?? 0;
    const ok = await confirmDialog({
      title: `Stop syncing ${row.name}?`,
      body: `${count ? `Its ${plural(count, 'event')} will disappear from Homewick.` : 'Homewick will stop showing this calendar.'} Nothing changes in Google Calendar.`,
      confirmLabel: 'Stop syncing',
      danger: true,
    });
    if (ok) save.mutate({ links: current().filter((l) => l.googleCalendarId !== row.id), busy: row.id, done: `${row.name} is no longer synced` });
  };

  const saveOptions = (row: Row, changes: Omit<GoogleCalendarLinkInput, 'googleCalendarId'>) => {
    const links = current().map((l) => {
      if (l.googleCalendarId === row.id) return { ...l, ...changes };
      // Only one calendar takes new Hearth events: choosing this one moves it off the others.
      return changes.pushTarget ? { ...l, pushTarget: false } : l;
    });
    save.mutate({ links, busy: row.id, done: 'Saved' }, { onSuccess: () => setEditing(null) });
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
          Google has stopped letting Homewick in — this happens if access was removed in your Google account, or after a long time unused. Nothing has been lost, and your calendar choices are kept.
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
              <span>{status.needsReconnect ? 'Not syncing' : sync.isPending ? 'Checking now…' : status.links.length === 0 ? 'Connected' : lastChecked ? `Checked ${relativeTime(lastChecked)}` : 'Not checked yet'}</span>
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
            {calendars.isError && working && (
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
          Tick the calendars you want in Homewick. Nothing is brought in until you do — then events from {monthsText(range.pastMonths, 'back').toLowerCase()} to {monthsText(range.futureMonths, 'ahead')} are imported.
        </p>
      )}

      {conflicts.length > 0 && <ConflictList conflicts={conflicts} busy={dismiss.isPending} onDismiss={(ids) => dismiss.mutate(ids, { onError: toastError })} />}

      <Panel>
        <Switch
          checked={sending}
          disabled={!working || options.isPending}
          onChange={setSending}
          label="Also send Homewick changes to Google"
          description={
            sending
              ? 'On — events you add, change or delete in Homewick also change in Google, on calendars set to “Both ways”.'
              : 'Off — Homewick only reads your Google calendars. Their events are read-only here, and Homewick never adds to or changes anything in Google.'
          }
        />
      </Panel>
      {noTarget && (
        <Callout tone="info" title="Events made in Homewick aren't going to Google yet">
          Open a calendar's options and switch on "New Homewick events go here" to choose where they should appear.
        </Callout>
      )}

      {status.links.length > 0 && (
        <details className="hs-details">
          <summary>More options: how much to import</summary>
          <div className="hs-details__body gc-import">
            <p>Homewick brings in events from this window when you tick a calendar. After that, every change made in Google comes across, whenever the event is.</p>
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
            <p className="muted">Importing again is safe: events Homewick already has are matched up, never doubled.</p>
          </div>
        </details>
      )}

      <details className="hs-details">
        <summary>What gets synced, and how?</summary>
        <div className="hs-details__body">
          <p>
            <strong>From Google to Homewick.</strong> Events on the calendars you tick appear on the family calendar, from {monthsText(range.pastMonths, 'back').toLowerCase()} to {monthsText(range.futureMonths, 'ahead')} (you can change this under “More options”). Homewick checks for changes every five minutes, including events that are moved, cancelled or removed, and single changes to repeating events.
          </p>
          <p>
            <strong>From Homewick to Google</strong> — only if you switch on “Also send Homewick changes to Google”. Then events made in Homewick that include you are added to the calendar marked "New Homewick events go here", and changes to events from a “Both ways” calendar go back to it. With the switch off, nothing is ever written to Google.
          </p>
          <p>
            <strong>Changed in both places?</strong> If the same event is changed in Homewick and in Google before they have caught up, the most recent change wins, whole, and Homewick tells you here which version it kept. A deletion loses to a later change made on the other side.
          </p>
          <p>
            <strong>What stays put.</strong> Reminders, categories and who an event is for belong to Homewick; Google keeps its own reminders and guests.
          </p>
          <p>
            <strong>Samsung Calendar</strong> shows your Google calendars, so it follows along. If something is missing there, open Samsung Calendar → Manage calendars and check your Google account and the calendar are switched on.
          </p>
          <p>If you had already added one of these calendars under "Subscribe to a calendar link" below, remove it there — otherwise its events will show twice.</p>
        </div>
      </details>

      {editingRow?.link && <OptionsModal row={editingRow} link={editingRow.link} sending={sending} categories={categories} myName={me?.name ?? 'you'} saving={save.isPending} onClose={() => setEditing(null)} onSave={(changes) => saveOptions(editingRow, changes)} />}
      {disconnecting && <DisconnectModal status={status} onClose={() => setDisconnecting(false)} />}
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
              <span>This calendar is no longer on your Google account. Untick it to remove its events from Homewick.</span>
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
  const [direction, setDirection] = useState<GoogleSyncDirection>(link.direction);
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
          <Callout tone="neutral">Events from this calendar come into Homewick only and are read-only here. To send Homewick changes back, switch on “Also send Homewick changes to Google”.</Callout>
        ) : row.writable ? (
          <Group label="Which way do changes go?" hint={twoWay ? 'Add, change or delete an event in Homewick or in Google and the other follows.' : "Homewick shows this calendar but never changes it. Its events can't be edited in Homewick."}>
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
          <Callout tone="neutral">Google only lets you view this calendar, so Homewick shows its events without being able to change them.</Callout>
        )}
        <Field label="Category" hint="Sets the colour its events use in Homewick">
          <Select value={categoryId ?? ''} onChange={(e) => setCategoryId(e.target.value || null)}>
            <option value="">No category</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.icon} {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Group label="Whose events are these?" hint="Leave everyone unselected if it's a whole-family calendar">
          <MemberPicker multiple value={memberIds} onChange={setMemberIds} />
        </Group>
        {row.writable && sending && (
          <div className="hs-gcal__switches">
            <Switch checked={twoWay && pushTarget} onChange={setPushTarget} disabled={!twoWay} label="New Homewick events go here" description={`Events made in Homewick that include ${myName} are added to this Google calendar. Only one calendar can do this.`} />
            <Switch checked={twoWay && pushTarget && pushFamilyEvents} onChange={setPushFamilyEvents} disabled={!twoWay || !pushTarget} label="Whole-family events too" description="Also add Homewick events that are for everyone — the ones with nobody picked." />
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
      <p>
        Homewick will stop syncing with {status.email || 'your Google account'} and forget its access. Nothing is deleted from Google Calendar.
      </p>
      <p className="muted">Events already in Homewick stay as ordinary Homewick events, unless you choose otherwise:</p>
      <Checkbox checked={removeEvents} onChange={setRemoveEvents} label="Also remove from Homewick the events that came from Google" />
    </Modal>
  );
}

/** Clashes: the same event changed in Hearth and in Google before they caught up, and which version was kept. */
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
      <p className="gc-conflicts__lead">The most recent change was kept. Check these look right:</p>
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
