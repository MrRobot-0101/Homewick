import { useEffect, useMemo, useState, type CSSProperties, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CalendarDays, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import clsx from 'clsx';
import type { CalendarFeed, CalendarFeedInput, Category, ID } from '@hearth/shared';
import { api } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { useCategories } from '../../../lib/hooks';
import { AvatarStack, Button, EmptyState, Field, IconButton, LoadingBlock, MemberPicker, Modal, Select, TextInput, confirmDialog, toast, toastError } from '../../../ui';
import { SettingsSection } from '../SettingsSection';
import { Group, Meta, Panel, QueryError, ReadOnlyNote } from './parts';
import { plural, relativeTime } from './util';

const FEEDS_KEY = ['feeds', 'list'] as const;

/** Accepts what people actually paste: trims, and turns webcal:// into https://. Returns null when it isn't a usable web address. */
export function normaliseFeedUrl(raw: string): string | null {
  const value = raw.trim().replace(/^webcals?:\/\//i, 'https://');
  if (!value || /\s/.test(value)) return null;
  try {
    const u = new URL(value);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname) return null;
    return u.toString();
  } catch {
    return null;
  }
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

/** "Subscribe to a calendar link": subscribed ICS feeds. */
export function CalendarFeeds() {
  const { isAdult } = useAuth();
  const qc = useQueryClient();
  const categories = useCategories();
  const categoryMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  const [editing, setEditing] = useState<CalendarFeed | 'new' | null>(null);
  const [syncing, setSyncing] = useState<Set<ID>>(new Set());

  const q = useQuery({ queryKey: FEEDS_KEY, queryFn: () => api.get<CalendarFeed[]>('/api/calendar/feeds') });

  const refreshAll = () => {
    qc.invalidateQueries({ queryKey: ['feeds'] });
    qc.invalidateQueries({ queryKey: ['events'] });
  };

  const sync = useMutation({
    mutationFn: (id: ID) => api.post<CalendarFeed>(`/api/calendar/feeds/${id}/sync`),
    onMutate: (id) => setSyncing((s) => new Set(s).add(id)),
    onSuccess: (feed) => {
      qc.setQueryData<CalendarFeed[]>(FEEDS_KEY, (old) => old?.map((f) => (f.id === feed.id ? feed : f)));
      if (feed.lastError) toast(`Couldn't update ${feed.name}: ${feed.lastError}`, 'error');
      else toast(`${feed.name} is up to date — ${plural(feed.eventCount, 'event')}`, 'success');
    },
    onError: toastError,
    onSettled: (_d, _e, id) => {
      setSyncing((s) => {
        const next = new Set(s);
        next.delete(id);
        return next;
      });
      refreshAll();
    },
  });

  const remove = useMutation({
    mutationFn: (id: ID) => api.delete(`/api/calendar/feeds/${id}`),
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: FEEDS_KEY });
      const previous = qc.getQueryData<CalendarFeed[]>(FEEDS_KEY);
      qc.setQueryData<CalendarFeed[]>(FEEDS_KEY, (old) => old?.filter((f) => f.id !== id));
      return { previous };
    },
    onError: (err, _id, ctx) => {
      if (ctx?.previous) qc.setQueryData(FEEDS_KEY, ctx.previous);
      toastError(err);
    },
    onSuccess: () => toast('Calendar removed', 'success'),
    onSettled: refreshAll,
  });

  const askRemove = async (feed: CalendarFeed) => {
    const ok = await confirmDialog({
      title: `Remove ${feed.name}?`,
      body: feed.eventCount ? `Its ${plural(feed.eventCount, 'event')} will disappear from Homewick. The original calendar isn't touched.` : "Homewick will stop showing this calendar. The original calendar isn't touched.",
      confirmLabel: 'Remove',
      danger: true,
    });
    if (ok) remove.mutate(feed.id);
  };

  const feeds = q.data ?? [];

  return (
    <SettingsSection
      title="Subscribe to a calendar link"
      description="Shows another calendar here, read-only — a school's term dates, a club's fixtures. Homewick checks each link about every hour."
      actions={
        isAdult &&
        feeds.length > 0 && (
          <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditing('new')}>
            Add calendar
          </Button>
        )
      }
    >
      {!isAdult && <ReadOnlyNote>Only adults can add or change subscribed calendars.</ReadOnlyNote>}

      {q.isPending ? (
        <Panel>
          <LoadingBlock label="Loading calendars…" />
        </Panel>
      ) : q.isError ? (
        <QueryError error={q.error} onRetry={() => q.refetch()} what="subscribed calendars" />
      ) : feeds.length === 0 ? (
        <Panel>
          <EmptyState
            icon={<CalendarDays size={40} strokeWidth={1.5} />}
            title="No other calendars yet"
            body={isAdult ? 'Add a calendar link and its events appear in Homewick, read-only, alongside your own.' : 'When an adult adds a calendar link, its events appear in Homewick alongside your own.'}
            action={
              isAdult && (
                <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditing('new')}>
                  Add calendar
                </Button>
              )
            }
          />
        </Panel>
      ) : (
        <Panel flush>
          <ul className="hs-rows">
            {feeds.map((feed) => (
              <FeedRow key={feed.id} feed={feed} category={feed.categoryId ? categoryMap.get(feed.categoryId) : undefined} canEdit={isAdult} syncing={syncing.has(feed.id)} onSync={() => sync.mutate(feed.id)} onEdit={() => setEditing(feed)} onRemove={() => askRemove(feed)} />
            ))}
          </ul>
        </Panel>
      )}

      <details className="hs-details">
        <summary>Where do I find a calendar's link?</summary>
        <div className="hs-details__body">
          <p>
            <strong>Google Calendar.</strong> On a computer, open Google Calendar and go to Settings. Pick the calendar under "Settings for my calendars", scroll to "Integrate calendar" and copy the <strong>Secret address in iCal format</strong>.
          </p>
          <p>
            <strong>School or club.</strong> Look on their website's calendar page for "Subscribe", "Sync to calendar" or "iCal feed". The link usually ends in <code>.ics</code> or starts with <code>webcal://</code>.
          </p>
          <p>Events from these calendars can't be edited in Homewick — change them at the source and they'll follow along.</p>
        </div>
      </details>

      {editing && <FeedModal feed={editing === 'new' ? null : editing} categories={categories} onClose={() => setEditing(null)} onSaved={refreshAll} />}
    </SettingsSection>
  );
}

function FeedRow({ feed, category, canEdit, syncing, onSync, onEdit, onRemove }: { feed: CalendarFeed; category: Category | undefined; canEdit: boolean; syncing: boolean; onSync: () => void; onEdit: () => void; onRemove: () => void }) {
  return (
    <li className="hs-row hs-feed">
      <span className="hs-tile" style={category ? ({ '--tile-color': category.color } as CSSProperties) : undefined} aria-hidden="true">
        {category?.icon || '🗓️'}
      </span>
      <div className="hs-row__main">
        <div className="hs-row__title">
          <span className="hs-row__name">{feed.name}</span>
          {feed.memberIds.length > 0 && <AvatarStack memberIds={feed.memberIds} size={22} />}
        </div>
        <Meta>
          <span>{hostOf(feed.url)}</span>
          <span>{plural(feed.eventCount, 'event')}</span>
          {category && <span>{category.name}</span>}
          <span>{syncing ? 'Checking now…' : feed.lastSyncedAt ? `Checked ${relativeTime(feed.lastSyncedAt)}` : 'Not checked yet'}</span>
        </Meta>
        {feed.lastError && (
          <p className="hs-feed__error" role="status">
            <AlertTriangle size={15} aria-hidden="true" />
            <span>
              Couldn't update last time: {feed.lastError}
              {feed.eventCount > 0 && ' Showing the events from the last good check.'}
            </span>
          </p>
        )}
      </div>
      {canEdit && (
        <div className="hs-row__actions">
          <IconButton label={`Check ${feed.name} for changes now`} onClick={onSync} disabled={syncing}>
            <RefreshCw size={19} className={clsx(syncing && 'hs-spin')} />
          </IconButton>
          <IconButton label={`Edit ${feed.name}`} onClick={onEdit}>
            <Pencil size={18} />
          </IconButton>
          <IconButton label={`Remove ${feed.name}`} onClick={onRemove}>
            <Trash2 size={18} />
          </IconButton>
        </div>
      )}
    </li>
  );
}

function FeedModal({ feed, categories, onClose, onSaved }: { feed: CalendarFeed | null; categories: Category[]; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(feed?.name ?? '');
  const [url, setUrl] = useState(feed?.url ?? '');
  const [categoryId, setCategoryId] = useState<ID | null>(feed?.categoryId ?? null);
  const [memberIds, setMemberIds] = useState<ID[]>(feed?.memberIds ?? []);
  const [showErrors, setShowErrors] = useState(false);

  // A category removed elsewhere while this is open should not be sent back.
  useEffect(() => {
    if (categoryId && categories.length && !categories.some((c) => c.id === categoryId)) setCategoryId(null);
  }, [categories, categoryId]);

  const cleanUrl = normaliseFeedUrl(url);
  const nameError = !name.trim() ? 'Give the calendar a name' : null;
  const urlError = !url.trim() ? 'Paste the calendar link' : !cleanUrl ? "That doesn't look like a calendar link — it should start with https:// or webcal://" : null;

  const save = useMutation({
    mutationFn: (input: CalendarFeedInput) => (feed ? api.patch<CalendarFeed>(`/api/calendar/feeds/${feed.id}`, input) : api.post<CalendarFeed>('/api/calendar/feeds', input)),
    onSuccess: (saved) => {
      onSaved();
      if (saved?.lastError) toast(`Saved, but Homewick couldn't read it yet: ${saved.lastError}`, 'error');
      else toast(feed ? 'Calendar updated' : `${saved?.name ?? 'Calendar'} added`, 'success');
      onClose();
    },
    onError: toastError,
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (nameError || urlError || !cleanUrl) {
      setShowErrors(true);
      return;
    }
    save.mutate({ name: name.trim(), url: cleanUrl, categoryId, memberIds });
  };

  const formId = 'hs-feed-form';
  return (
    <Modal
      open
      onClose={onClose}
      title={feed ? 'Edit calendar' : 'Add a calendar'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form={formId} loading={save.isPending}>
            {feed ? 'Save' : 'Add calendar'}
          </Button>
        </>
      }
    >
      <form id={formId} className="hs-form" onSubmit={submit} noValidate>
        <Field label="Name" error={showErrors && nameError}>
          <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="School term dates" maxLength={80} autoFocus={!feed} />
        </Field>
        <Field label="Calendar link" error={showErrors && urlError} hint="An address ending in .ics, or one that starts with webcal://">
          <TextInput value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…/calendar.ics" type="url" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
        </Field>
        <Field label="Category" hint="Sets the colour its events use in the calendar">
          <Select value={categoryId ?? ''} onChange={(e) => setCategoryId(e.target.value || null)}>
            <option value="">No category</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.icon} {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Group label="Who is it for?" hint="Leave everyone unselected if it's for the whole family">
          <MemberPicker multiple value={memberIds} onChange={setMemberIds} />
        </Group>
      </form>
    </Modal>
  );
}
