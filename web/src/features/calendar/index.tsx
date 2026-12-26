import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import type { EventOccurrence } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { showUndoToast, UndoToastHost } from '../../lib/undoToast';
import { useCategories, useMembers, useSettings, useTimeFormatter } from '../../lib/hooks';
import { Button, confirmDialog, IconButton, Modal, Page, SegmentedControl, Spinner, toast, toastError } from '../../ui';
import { AgendaView } from './AgendaView';
import { asOccurrence, isTempId, prefetchEvents, useDayDecor, useEvent, useEventColor, useEventMutations, useEventsRange, type Scope } from './data';
import { bucketByDay, compareOcc, dayKey, isDayString, isView, longDay, parseDay, periodKey, periodTitle, shiftAnchor, toOcc, viewRange, type CalView, type Occ, type WeekStart } from './dates';
import { draftFromOccurrence, draftToInput, editPayload, newDraft, type Draft, type NewEventInit } from './editorModel';
import { EventDetails, ScopeDialog } from './EventDetails';
import { EventEditor } from './EventEditor';
import { useBillsLayer, useDecorWithBills } from './bills';
import { useDecorWithOffers } from '../discover/offers/calendarLayer';
import { useDecorWithLocalEvents, useLocalEventsLayer } from '../discover/local/calendarLayer';
import { FilterBar } from './FilterBar';
import { homeWall } from './homeTime';
import { useFillHeight, useFilters, useMediaQuery, useModalFocus, useNow, useStoredView, useSwipe } from './hooks';
import { MonthView } from './MonthView';
import { DayPanel } from './parts';
import { WeekView } from './WeekView';
import { readFailed } from '../../lib/api';
import './calendar.css';

const VIEWS: { value: CalView; label: string }[] = [
  { value: 'month', label: 'Month' },
  { value: 'week', label: 'Week' },
  { value: 'agenda', label: 'Agenda' },
];
const NO_EVENTS: EventOccurrence[] = [];

interface EditSession {
  occ: Occ;
  scope: Scope;
  /** The form as it was before any edits: what changes are measured against. */
  baseline: Draft;
  /** What the form opens with (differs from the baseline when reopening after a failed save). */
  initial: Draft;
}

export default function CalendarFeature() {
  const settings = useSettings();
  const weekStartsOn: WeekStart = settings?.weekStartsOn === 0 ? 0 : 1;
  const hour12 = settings?.timeFormat === '12h';
  const fmt = useTimeFormatter();
  const { me } = useAuth();
  const members = useMembers();
  const categories = useCategories();
  const qc = useQueryClient();

  const phone = useMediaQuery('(max-width: 599px)');
  const roomy = useMediaQuery('(min-width: 760px)');
  const narrow = useMediaQuery('(max-width: 440px)');
  const now = useNow();
  const todayKey = dayKey(now);
  const today = useMemo(() => parseDay(todayKey), [todayKey]);

  /* ───────── State in the URL: ?view=&date=&event=&occ=&new=1 ───────── */

  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [storedView, setStoredView] = useStoredView();

  const viewParam = params.get('view');
  const view: CalView = isView(viewParam) ? viewParam : storedView;
  const dateParam = params.get('date');
  const anchorKey = isDayString(dateParam) ? dateParam : todayKey;
  const anchor = useMemo(() => parseDay(anchorKey), [anchorKey]);
  const eventId = params.get('event');
  const occParam = params.get('occ');
  const isNew = params.get('new') === '1';

  const openedHere = Boolean((location.state as { calModal?: boolean } | null)?.calModal);
  const patchParams = useCallback(
    (patch: Record<string, string | null>, push = false) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(patch)) {
            if (v === null) next.delete(k);
            else next.set(k, v);
          }
          return next;
        },
        push ? { state: { calModal: true } } : { replace: true, state: location.state },
      );
    },
    [setParams, location.state],
  );
  /** Close a sheet that lives in the URL: step back if we opened it here (so Back also closes it), otherwise drop the params. */
  const closeOverlay = useCallback(
    (keys: string[]) => {
      if (openedHere) navigate(-1);
      else patchParams(Object.fromEntries(keys.map((k) => [k, null])));
    },
    [openedHere, navigate, patchParams],
  );

  /* ───────── Period & navigation ───────── */

  const range = useMemo(() => viewRange(view, anchor, weekStartsOn, phone), [view, anchor, weekStartsOn, phone]);
  const period = periodKey(view, range);
  const [direction, setDirection] = useState<1 | -1 | 0>(0);

  const goTo = useCallback(
    (day: string) => {
      setDirection(day > anchorKey ? 1 : day < anchorKey ? -1 : 0);
      patchParams({ date: day });
    },
    [anchorKey, patchParams],
  );
  const step = useCallback((dir: 1 | -1) => goTo(dayKey(shiftAnchor(view, anchor, dir, phone))), [goTo, view, anchor, phone]);
  const changeView = (v: CalView) => {
    setDirection(0);
    setStoredView(v);
    patchParams({ view: v });
  };
  const swipe = useSwipe(step);
  const unit = view === 'month' ? 'month' : view === 'week' ? (phone ? 'days' : 'week') : 'weeks';

  /* ───────── Data ───────── */

  const eventsQ = useEventsRange(range);
  const raw = eventsQ.data ?? NO_EVENTS;
  const colorFor = useEventColor();
  const memberIds = useMemo(() => (members.length ? members.map((m) => m.id) : null), [members]);
  const categoryIds = useMemo(() => (categories.length ? categories.map((c) => c.id) : null), [categories]);
  const filters = useFilters(memberIds, categoryIds);
  const occs = useMemo(
    () =>
      raw
        .filter((o) => filters.matches(o))
        .map((o) => toOcc(o, colorFor(o)))
        .sort(compareOcc),
    [raw, filters, colorFor],
  );
  const byDay = useMemo(() => bucketByDay(occs, range), [occs, range]);
  const decor = useDayDecor(range, todayKey);
  // Bills from Money on their days: an optional layer for grown-ups, off unless they turn it on.
  const bills = useBillsLayer();
  // Offer dates from Discover (member events, ballots, ticket releases, end dates): optional household layers.
  const offersGet = useDecorWithOffers(range, useDecorWithBills(range, bills, decor.get));
  // Local events from Discover: an optional layer, off unless someone turns it on (never added to the calendar).
  const localEvents = useLocalEventsLayer();
  const decorGet = useDecorWithLocalEvents(range, localEvents, offersGet);
  const { create, update, remove } = useEventMutations(me?.id ?? null);

  // Warm the neighbouring periods so stepping or swiping is instant.
  useEffect(() => {
    for (const dir of [-1, 1] as const) prefetchEvents(qc, viewRange(view, shiftAnchor(view, anchor, dir, phone), weekStartsOn, phone));
  }, [qc, view, anchor, weekStartsOn, phone]);

  /* ───────── Sheets: details, editor, scope question, day list ───────── */

  const [edit, setEdit] = useState<EditSession | null>(null);
  const [scopeAsk, setScopeAsk] = useState<{ action: 'edit' | 'delete'; occ: Occ } | null>(null);
  const [newInit, setNewInit] = useState<Draft | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [dayModal, setDayModal] = useState<string | null>(null);

  // The occurrence behind ?event=: from what is loaded if possible, otherwise fetched on its own.
  const loadedMatch = useMemo(() => {
    if (!eventId) return null;
    const all = raw.filter((o) => o.id === eventId);
    if (!all.length) return null;
    if (occParam) return all.find((o) => o.occurrenceStart === occParam) ?? null;
    return all.find((o) => o.occurrenceEnd.slice(0, 10) >= todayKey) ?? all[all.length - 1];
  }, [raw, eventId, occParam, todayKey]);
  const fetchable = Boolean(eventId) && !loadedMatch && !eventsQ.isLoading && !isTempId(eventId ?? '') && !(eventId ?? '').startsWith('birthday-');
  const singleQ = useEvent(eventId, fetchable);
  const selected: Occ | null = useMemo(() => {
    if (loadedMatch) return toOcc(loadedMatch, colorFor(loadedMatch));
    if (eventId && singleQ.data && singleQ.data.id === eventId) return toOcc(asOccurrence(singleQ.data, occParam), colorFor(singleQ.data));
    return null;
  }, [loadedMatch, singleQ.data, eventId, occParam, colorFor]);
  const detailsLoading = Boolean(eventId) && !selected && (eventsQ.isLoading || singleQ.isLoading);

  const openEvent = useCallback((occ: Occ) => patchParams({ event: occ.id, occ: occ.occurrenceStart }, true), [patchParams]);
  const closeDetails = useCallback(() => closeOverlay(['event', 'occ']), [closeOverlay]);

  /** Where a new event lands when nothing more specific was tapped. */
  const defaultNewDate = (): string => {
    if (view === 'month') return anchorKey;
    const first = dayKey(range.start);
    const last = dayKey(range.end);
    return todayKey >= first && todayKey <= last ? todayKey : first;
  };
  const openNew = (init: NewEventInit = {}) => {
    setNewInit(newDraft({ ...init, date: init.date ?? defaultNewDate() }, new Date()));
    patchParams({ new: '1' }, true);
  };
  const closeNew = () => closeOverlay(['new']);
  // Forget the prepared draft once the sheet has actually closed (not before, so it never flashes empty).
  useEffect(() => {
    if (!isNew) setNewInit(null);
  }, [isNew]);
  // A deep link (?new=1[&date=]) has no draft prepared: make one from the URL.
  const urlDraft = useMemo(() => (isNew ? newDraft({ date: anchorKey }, new Date()) : null), [isNew, anchorKey]);
  const newInitial = newInit ?? urlDraft;

  const submitNew = (draft: Draft) => {
    closeNew();
    create.mutate(draftToInput(draft), {
      onSuccess: () => toast('Event added', 'success'),
      onError: (err) => {
        toastError(err);
        // Bring the form back with everything that was typed.
        setNewInit(draft);
        patchParams({ new: '1' }, true);
      },
    });
  };

  const startEdit = (occ: Occ, scope: Scope) => {
    const draft = draftFromOccurrence(occ, scope, (ms) => homeWall(ms, settings?.timezone || undefined));
    setEdit({ occ, scope, baseline: draft, initial: draft });
  };
  const requestEdit = (occ: Occ) => {
    if (occ.isRecurring) setScopeAsk({ action: 'edit', occ });
    else startEdit(occ, 'all');
  };
  const submitEdit = (draft: Draft) => {
    if (!edit) return;
    const session = edit;
    setEdit(null);
    if (eventId) closeDetails();
    update.mutate(
      { occ: session.occ, scope: session.scope, input: editPayload(session.baseline, draft, session.scope, session.occ.isRecurring) },
      {
        onSuccess: () => toast('Changes saved', 'success'),
        onError: (err) => {
          toastError(err);
          setEdit({ ...session, initial: draft });
        },
      },
    );
  };

  const doDelete = (occ: Occ, scope: Scope) => {
    if (eventId) closeDetails();
    remove.mutate(
      { occ, scope },
      {
        onSuccess: (res) => {
          const message = occ.isRecurring && scope !== 'one' ? 'Events deleted' : 'Event deleted';
          if (res?.trashId) showUndoToast(message, res.trashId, [['events']]);
          else toast(message, 'success');
        },
        onError: toastError,
      },
    );
  };
  const requestDelete = async (occ: Occ) => {
    if (occ.isRecurring) {
      setScopeAsk({ action: 'delete', occ });
      return;
    }
    setConfirming(true);
    const ok = await confirmDialog({
      title: 'Delete this event?',
      body: `“${occ.title}” comes off everyone’s calendar. You can restore it from Recently deleted.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    setConfirming(false);
    if (ok) doDelete(occ, 'all');
  };
  const pickScope = (scope: Scope) => {
    if (!scopeAsk) return;
    const { action, occ } = scopeAsk;
    setScopeAsk(null);
    if (action === 'edit') startEdit(occ, scope);
    else doDelete(occ, scope);
  };

  const editorOpen = Boolean(edit) || (isNew && Boolean(newInitial));
  const detailsOpen = Boolean(eventId) && !editorOpen && !scopeAsk && !confirming;
  const dayModalOpen = Boolean(dayModal) && !eventId && !editorOpen && !scopeAsk && !confirming;
  useModalFocus(dayModalOpen);

  /* ───────── Layout ───────── */

  const fill = view === 'week' || (view === 'month' && roomy);
  const stageRef = useRef<HTMLDivElement>(null);
  useFillHeight(stageRef, fill, view === 'week' ? 360 : 440);

  const title = periodTitle(view, anchor, range, today, narrow);
  const busy = eventsQ.isLoading || (eventsQ.isFetching && eventsQ.isPlaceholderData);
  const compactMonth = view === 'month' && !roomy;

  return (
    <Page
      wide
      className={clsx('cal-page', fill && 'cal-page--fill')}
      title={
        <span className="cal-title" aria-live="polite">
          <span className="cal-title__text">{title}</span>
          {busy && <Spinner size={16} />}
        </span>
      }
      actions={
        <>
          <Button variant="ghost" onClick={() => goTo(todayKey)} aria-label="Go to today">
            Today
          </Button>
          <Button variant="primary" icon={<Plus size={18} />} onClick={() => openNew()} aria-label="Add an event">
            Add
          </Button>
        </>
      }
    >
      <div className="cal-toolbar">
        <div className="cal-toolbar__nav">
          <IconButton label={`Previous ${unit}`} onClick={() => step(-1)}>
            <ChevronLeft size={22} />
          </IconButton>
          <IconButton label={`Next ${unit}`} onClick={() => step(1)}>
            <ChevronRight size={22} />
          </IconButton>
        </div>
        <SegmentedControl options={VIEWS} value={view} onChange={changeView} />
        <FilterBar members={members} categories={categories} filters={filters} bills={bills} localEvents={localEvents} />
      </div>

      {readFailed(eventsQ) && (
        <div className="cal-error" role="alert">
          <span>We couldn't load the calendar{eventsQ.error instanceof Error && eventsQ.error.message ? ` — ${eventsQ.error.message}` : ''}.</span>
          <Button size="sm" onClick={() => eventsQ.refetch()} loading={eventsQ.isFetching}>
            Try again
          </Button>
        </div>
      )}

      <div className="cal-stage" ref={stageRef} {...swipe}>
        <div key={period} className={clsx('cal-view', `cal-view--${view}`, direction === 1 && 'cal-view--next', direction === -1 && 'cal-view--prev')}>
          {view === 'month' && (
            <MonthView
              range={range}
              month={anchor}
              selectedKey={anchorKey}
              todayKey={todayKey}
              today={today}
              occs={occs}
              byDay={byDay}
              decor={decorGet}
              compact={!roomy}
              weekStartsOn={weekStartsOn}
              fmt={fmt}
              onSelect={goTo}
              onAdd={(day) => openNew({ date: day })}
              onOpen={openEvent}
              onShowDay={setDayModal}
            />
          )}
          {view === 'week' && <WeekView range={range} todayKey={todayKey} today={today} now={now} occs={occs} decor={decorGet} fmt={fmt} hour12={hour12} onAdd={openNew} onOpen={openEvent} onShowDay={setDayModal} />}
          {view === 'agenda' && (
            <AgendaView
              range={range}
              todayKey={todayKey}
              today={today}
              byDay={byDay}
              decor={decorGet}
              fmt={fmt}
              loading={eventsQ.isLoading}
              failed={readFailed(eventsQ)}
              filtered={filters.active && raw.length > 0}
              onOpen={openEvent}
              onAdd={(day) => openNew({ date: day })}
              onClearFilters={filters.clear}
            />
          )}
        </div>
      </div>

      {compactMonth && <DayPanel day={anchorKey} occs={byDay.get(anchorKey) ?? []} decor={decorGet(anchorKey)} fmt={fmt} today={today} todayKey={todayKey} onOpen={openEvent} onAdd={(day) => openNew({ date: day })} />}

      <Modal
        open={dayModalOpen}
        onClose={() => setDayModal(null)}
        title={dayModal ? longDay(parseDay(dayModal), today) : ''}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDayModal(null)}>
              Close
            </Button>
            <Button variant="primary" icon={<Plus size={18} />} onClick={() => dayModal && openNew({ date: dayModal })}>
              Add event
            </Button>
          </>
        }
      >
        {dayModal && <DayPanel day={dayModal} occs={byDay.get(dayModal) ?? []} decor={decorGet(dayModal)} fmt={fmt} today={today} todayKey={todayKey} heading={false} onOpen={openEvent} onAdd={(day) => openNew({ date: day })} />}
      </Modal>

      <EventDetails open={detailsOpen} occ={selected} loading={detailsLoading} fmt={fmt} today={today} todayKey={todayKey} onClose={closeDetails} onEdit={requestEdit} onDelete={requestDelete} />

      <ScopeDialog open={Boolean(scopeAsk)} action={scopeAsk?.action ?? 'edit'} occ={scopeAsk?.occ ?? null} today={today} onPick={pickScope} onClose={() => setScopeAsk(null)} />

      {edit ? (
        <EventEditor open mode="edit" scope={edit.scope} recurring={edit.occ.isRecurring} initial={edit.initial} weekStartsOn={weekStartsOn} fmt={fmt} onClose={() => setEdit(null)} onSubmit={submitEdit} />
      ) : (
        newInitial && <EventEditor open={isNew} mode="new" scope="all" recurring={false} initial={newInitial} weekStartsOn={weekStartsOn} fmt={fmt} onClose={closeNew} onSubmit={submitNew} />
      )}
      <UndoToastHost />
    </Page>
  );
}
