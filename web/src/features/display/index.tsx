/**
 * The Homewick wall display: a calm, always-on, portrait-first board for the
 * family home. Rendered at /display without the app shell.
 *
 * - `kiosk.ts`   always-on behaviour (theme, wake lock, idle cursor, burn-in shift, self-reload, offline, fullscreen)
 * - `time.ts`    the shared minute clock + day helpers
 * - `data.ts`    one independent, polling query per panel
 * - `layout.ts`  the layout engine (which panels go where, for the panels that have something to show)
 * - `fit.tsx`    "+N more" truncation so nothing ever overflows
 * - `panels/*`   the panels themselves (`panels/AuxSlot.tsx` hosts the cards owned by other features)
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEntitled, useLicence } from '../../lib/licence';
import { Cake, GraduationCap, Maximize, Minimize, MonitorSmartphone, PauseCircle, Star, X } from 'lucide-react';
import clsx from 'clsx';
import {
  activeLayout,
  clockIn,
  DEFAULT_PALETTE,
  HOUSEHOLD_LAYOUT_ID,
  isPaletteId,
  isSeasonTheme,
  planLayouts,
  seasonToShow,
  widgetAllowed,
  widgetForPanel,
  type AgendaItem,
  type DisplayLayout,
  type DisplayLayoutView,
  type DisplayPanel,
  type EventOccurrence,
  type Holiday,
  type HouseholdSettings,
  type WeatherForecast,
} from '@homewick/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { OutboxStatus } from '../../shell/OutboxStatus';
import { BriefingCard } from '../assistant/BriefingCard';
import { FamilyLocations } from '../location/FamilyLocations';
import {
  useDisplayAgenda,
  useDisplayBins,
  useDisplayChores,
  useDisplayDinner,
  useDisplayEvents,
  useDisplayHolidays,
  useDisplayLists,
  useDisplayNearby,
  useDisplayPets,
  useDisplayPhotos,
  useDisplaySettings,
  useDisplaySmartHome,
  useDisplaySuggestions,
  useDisplayWeather,
  usePoll,
} from './data';
import {
  DisplayCtx,
  useDisplay,
  PREVIEW_BAR_PX,
  useAutoReload,
  useDisplayTheme,
  useFullscreen,
  updateSummary,
  showNotice,
  useIdle,
  useCalendarDelay,
  useLastUpdate,
  useNotice,
  useOffline,
  usePixelShift,
  useViewport,
  useWoken,
  useWakeLock,
  type DisplayContext,
  type DisplayMode,
} from './kiosk';
import { buildPlan, panelToDrop, sanitizePanels, type Cell, type Row } from './layout';
import { nextBins } from './bins';
import { calendarOverdue, panelsForNow } from './night';
import { useTimeFormatter } from '../../lib/hooks';
import { dayAt, isNightAt, occursOn, useClock, useHour, useToday, useZone } from './time';
import { AuxSlot } from './panels/AuxSlot';
import { BinsPanel } from './panels/Bins';
import { ChoresPanel } from './panels/Chores';
import { ClockPanel, type ClockNote } from './panels/Clock';
import { DinnerPanel, dinnerToShow, useDinnerRolledOver } from './panels/Dinner';
import { HomePanel, hasSmartHome } from './panels/Home';
import { ListsPanel } from './panels/Lists';
import { NearbyPanel } from './panels/Nearby';
import { PetsPanel, petsItemCount } from './panels/Pets';
import { PhotosPanel } from './panels/Photos';
import { SuggestionsPanel } from './panels/Suggestions';
import { TodayPanel } from './panels/Today';
import { UpcomingPanel } from './panels/Upcoming';
import { WeatherDays, WeatherNow, WeatherPanel } from './panels/Weather';
import { SeasonLayer } from './season/SeasonLayer';
import { displayableForecast } from '../home/weatherAge';
import './display.css';

/** Used only when settings cannot be loaded at all (mirrors the server default). */
const FALLBACK_PANELS: DisplayPanel[] = ['clock', 'weather', 'dinner', 'today', 'upcoming', 'bins', 'chores', 'lists', 'suggestions', 'photos'];

const NO_EVENTS: EventOccurrence[] = [];
const NO_AGENDA: AgendaItem[] = [];
const NO_HOLIDAYS: Holiday[] = [];


/* ───────── Which layout is showing ───────── */


/**
 * The layout to show now. A display gets its plan for the day from the server (its own layout, or the household
 * default with its changes by time of day and kind of day) and switches by its own clock. A preview (`/display?layout=<id>`, from
 * Settings → Wall display) shows one saved layout, with the areas the household switched off left out.
 */
function useLayoutView(settings: HouseholdSettings | undefined, previewId: string | null): DisplayLayoutView | null {
  const plan = settings?.display.layout;
  const layouts = useQuery({
    queryKey: ['settings', 'display-layouts'],
    queryFn: () => api.get<DisplayLayout[]>('/api/display/layouts'),
    enabled: Boolean(previewId && previewId !== HOUSEHOLD_LAYOUT_ID),
    staleTime: 60_000,
  });
  const activeId = useClock((m) => (plan ? activeLayout(plan, clockIn(m, settings?.timezone), dayAt(m, settings?.timezone)).layoutId : ''));
  return useMemo(() => {
    if (!settings) return null;
    if (previewId) {
      const disabledModules = settings.disabledModules;
      const keep = (p: DisplayPanel) => {
        const w = widgetForPanel(p);
        return Boolean(w && widgetAllowed(w, 'display', { role: 'display', disabledModules }));
      };
      if (previewId === HOUSEHOLD_LAYOUT_ID) return { layoutId: HOUSEHOLD_LAYOUT_ID, name: 'Household default', panels: settings.display.panels.filter(keep), panelSizes: settings.display.panelSizes ?? {} };
      const saved = layouts.data?.find((l) => l.id === previewId);
      if (saved) return { layoutId: saved.id, name: saved.name, panels: saved.panels.filter(keep), panelSizes: saved.panelSizes };
      if (layouts.isPending) return null;
    }
    if (!plan) return null;
    return planLayouts(plan).find((v) => v.layoutId === activeId) ?? plan.base;
  }, [settings, previewId, layouts.data, layouts.isPending, plan, activeId]);
}

/* ───────── The board: data → visible panels → layout ───────── */

const Board = memo(function Board({ settings, settled, mode, layout }: { settings: HouseholdSettings | undefined; settled: boolean; mode: DisplayMode; layout: DisplayLayoutView | null }) {
  const today = useToday();
  const hour = useHour();
  const zone = useZone();
  const { quiet, resting } = useDisplay();
  const display = settings?.display;

  // Until settings arrive, show only the clock so panels the family switched off never flash up.
  const panels = useMemo<DisplayPanel[]>(() => {
    if (!settled) return ['clock'];
    const chosen = sanitizePanels(layout ? layout.panels : display ? display.panels : FALLBACK_PANELS);
    return chosen.length ? chosen : ['clock'];
  }, [settled, display, layout]);
  const sizes = layout?.panelSizes ?? display?.panelSizes;
  const sizesKey = JSON.stringify(sizes ?? {});
  const on = (p: DisplayPanel) => panels.includes(p);

  const events = useDisplayEvents(today, on('clock') || on('today') || on('upcoming'));
  const holidays = useDisplayHolidays(today, on('clock') || on('upcoming'));
  const weather = useDisplayWeather(on('weather'));
  const bins = useDisplayBins(on('bins'));
  const chores = useDisplayChores(today, on('chores'));
  const { lists } = useDisplayLists(display?.pinnedListIds ?? [], on('lists'));
  const photos = useDisplayPhotos(on('photos'));
  const suggestions = useDisplaySuggestions(on('suggestions'));
  const nearby = useDisplayNearby(today, on('nearby'));
  const agenda = useDisplayAgenda(today, on('upcoming'));
  const dinner = useDisplayDinner(today, on('dinner'));
  // Home Assistant is part of Plus: on Free there is nothing to ask for.
  const homeAssistant = useEntitled('integrations.homeAssistant');
  const smartHome = useDisplaySmartHome(on('home') && homeAssistant);
  const pets = useDisplayPets(today, on('pets'));

  const forecast = displayableForecast(weather.data);
  const eventList = events.data ?? NO_EVENTS;
  const holidayList = holidays.data ?? NO_HOLIDAYS;
  const binList = (bins.data ?? []).filter((c) => c.date >= today && c.bins?.length);
  const nearbyList = (nearby.data ?? []).filter((e) => e.date >= today);
  const rolledOver = useDinnerRolledOver(display?.dinnerRollover);
  const dinnerShown = on('dinner') ? dinnerToShow(dinner.data, rolledOver) : null;
  // Food the dinner strip already says to use up is not repeated under "Coming up" (the meals area reports it as "expiry-<item id>").
  const useUpKey = (dinnerShown?.useUp ?? []).map((i) => i.id).join(',');
  const agendaList = useMemo(() => {
    const list = agenda.data ?? NO_AGENDA;
    if (!useUpKey) return list;
    const onStrip = new Set(useUpKey.split(',').map((id) => `expiry-${id}`));
    return list.filter((item) => !(item.module === 'meals' && onStrip.has(item.id)));
  }, [agenda.data, useUpKey]);
  const home = hasSmartHome(smartHome.data) ? smartHome.data : null;

  // A panel is laid out only when it is switched on AND has something to show.
  const has: Record<DisplayPanel, boolean> = {
    clock: true,
    weather: forecast !== null,
    today: true,
    upcoming: events.data !== undefined || agenda.data !== undefined,
    bins: binList.length > 0,
    dinner: dinnerShown !== null,
    home: home !== null,
    pets: petsItemCount(pets.data) > 0,
    chores: (chores.data?.length ?? 0) > 0,
    lists: lists.length > 0,
    photos: (photos.data?.length ?? 0) > 0,
    suggestions: (suggestions.data?.length ?? 0) > 0,
    nearby: nearbyList.length > 0,
  };
  // Panels left out because the board still overflowed with everything at its most compact (see below).
  const [dropped, setDropped] = useState<{ key: string; panels: DisplayPanel[] }>({ key: '', panels: [] });
  const shownKey = `${mode}|${quiet}|${resting}|${panels.filter((p) => has[p]).join(',')}|${hour}`;
  const droppedNow = dropped.key === shownKey ? dropped.panels : [];
  const binsUrgent = nextBins(binList, today, hour)?.urgent ?? false;
  const visible = panelsForNow(panels.filter((p) => has[p] && !droppedNow.includes(p)), { quiet, resting, binsUrgent });
  const visibleKey = visible.join(',');
  const plan = useMemo(
    () => buildPlan(mode, visibleKey ? (visibleKey.split(',') as DisplayPanel[]) : [], { listCount: lists.length, crowded: droppedNow.length > 0, sizes: JSON.parse(sizesKey) }),
    [mode, visibleKey, lists.length, droppedNow.length, sizesKey],
  );

  /*
   * A board with many panels on a landscape screen can run off the bottom even with every panel at its most
   * compact (strips such as the clock, weather, bins and smart home do not shrink). Rather than cut a panel in
   * half, leave out the one that comes last in the household's order in that column, and try again; panels come
   * back when the panels or the screen change, or on the hour.
   */
  const boardRef = useRef<HTMLDivElement>(null);
  const overflowSeen = useRef(new Set<string>());
  const checkOverflow = useRef<() => void>(() => {});
  checkOverflow.current = () => {
    const board = boardRef.current;
    if (!board || mode === 'compact') return;
    const cols = [...board.querySelectorAll<HTMLElement>(':scope > .wd-col')];
    cols.forEach((el, i) => {
      const seenKey = `${shownKey}|${visibleKey}|${i}`;
      if (el.scrollHeight <= el.clientHeight + 2) {
        overflowSeen.current.delete(seenKey);
        return;
      }
      // Panels shrink themselves to fit just after they render: only a column still overflowing a second later counts.
      if (!overflowSeen.current.has(seenKey)) {
        overflowSeen.current.add(seenKey);
        return;
      }
      const ids = plan.columns[i]?.rows.flatMap((r) => r.cells.map((c) => c.id)) ?? [];
      const drop = panelToDrop(visible, ids);
      if (!drop) return;
      setDropped((d) => {
        const base = d.key === shownKey ? d.panels : [];
        return base.includes(drop) ? d : { key: shownKey, panels: [...base, drop] };
      });
    });
  };
  useEffect(() => {
    // Content arrives and fits itself after the first paint (fonts, photos, data): look every second for the first
    // minute, then every ten seconds (new data can still make a panel overflow later in the day).
    let n = 0;
    let id = 0;
    const tick = () => {
      checkOverflow.current();
      n += 1;
      id = window.setTimeout(tick, n < 60 ? 1000 : 10_000);
    };
    id = window.setTimeout(tick, 1000);
    return () => window.clearTimeout(id);
  }, []);

  // The checks were few overnight: when the night hours end, ask for everything again so the morning starts up to date.
  const qc = useQueryClient();
  const wasQuiet = useRef(quiet);
  useEffect(() => {
    if (wasQuiet.current && !quiet) void qc.invalidateQueries();
    wasQuiet.current = quiet;
  }, [qc, quiet]);
  const auxChecks = usePoll()(5 * 60_000).refetchInterval;

  // What makes today special, for the line under the clock.
  const notes = useMemo<ClockNote[]>(() => {
    const out: ClockNote[] = [];
    for (const h of holidayList) {
      if (h.date <= today && today <= (h.endDate || h.date)) {
        out.push({ key: `h-${h.type}-${h.name}`, icon: h.type === 'school' ? <GraduationCap aria-hidden /> : <Star aria-hidden />, text: h.name });
      }
    }
    for (const e of eventList) {
      if (e.source === 'birthday' && occursOn(e, today, zone)) out.push({ key: `b-${e.occurrenceId}`, icon: <Cake aria-hidden />, text: e.title });
    }
    return out;
  }, [holidayList, eventList, today, zone]);

  const renderCell = (cell: Cell, row: Row): ReactNode => {
    // In portrait a panel alone on its row spans the full width and can use a roomier arrangement.
    const wide = mode === 'portrait' && row.cells.length === 1;
    switch (cell.id) {
      case 'hero':
        return (
          <div className="wd-hero" key="hero">
            <ClockPanel day={today} notes={notes} />
            {forecast && <WeatherNow forecast={forecast} />}
            {forecast && <WeatherDays forecast={forecast} />}
          </div>
        );
      case 'clock':
        return <ClockPanel key="clock" day={today} notes={notes} solo={mode !== 'landscape'} />;
      case 'weather':
        return forecast ? <WeatherPanel key="weather" forecast={forecast} variant={mode === 'portrait' ? 'band' : 'stack'} /> : null;
      case 'today':
        return (
          <TodayPanel
            key="today"
            day={today}
            events={eventList}
            loading={events.data === undefined && events.isPending}
            unavailable={events.data === undefined && events.isError}
            hideBirthdays={has.clock && on('clock')}
            lists={lists}
          />
        );
      case 'upcoming':
        return (
          <UpcomingPanel
            key="upcoming"
            day={today}
            events={eventList}
            calendarLoaded={events.data !== undefined}
            agenda={agendaList}
            holidays={holidayList}
            wide={wide}
          />
        );
      case 'dinner':
        return dinner.data ? <DinnerPanel key="dinner" data={dinner.data} rolledOver={rolledOver} /> : null;
      case 'home':
        return home ? <HomePanel key="home" summary={home} /> : null;
      case 'pets':
        return pets.data ? <PetsPanel key="pets" day={today} data={pets.data} /> : null;
      case 'bins':
        return <BinsPanel key="bins" day={today} collections={binList} />;
      case 'chores':
        return <ChoresPanel key="chores" day={today} chores={chores.data ?? []} />;
      case 'lists':
        return <ListsPanel key="lists" lists={lists} wide={wide} />;
      case 'photos':
        return <PhotosPanel key="photos" photos={photos.data ?? []} seconds={display?.slideshowSeconds ?? 20} movement={display?.photoMovement === true} />;
      case 'suggestions':
        return <SuggestionsPanel key="suggestions" day={today} suggestions={suggestions.data ?? []} wide={wide || mode !== 'portrait'} />;
      case 'nearby':
        return <NearbyPanel key="nearby" day={today} events={nearbyList} units={settings?.units ?? 'metric'} wide={wide} />;
      default:
        return null;
    }
  };

  const flexRows = plan.columns.reduce((n, c) => n + c.rows.filter((r) => r.kind === 'flex').length, 0);

  return (
    <div
      ref={boardRef}
      className={clsx('wd-board', flexRows === 0 && 'wd-board--sparse')}
      style={{ gridTemplateColumns: plan.columns.map((c) => `minmax(0, ${c.width}fr)`).join(' ') }}
    >
      {plan.columns.map((col) => (
        <div className={clsx('wd-col', col.strips && 'wd-col--strips')} key={col.key}>
          {col.rows.map((row) => {
            const first = row.cells[0]!.id;
            // Owned by other features; they render nothing until they have something to say, and the row then collapses.
            if (first === 'briefing' || first === 'locations') {
              if (resting) return null;
              return (
                <AuxSlot
                  name={first}
                  key={row.key}
                  basis={first === 'briefing' ? 'vmin' : 'px'}
                  zoom={first === 'briefing' ? (mode === 'landscape' ? 0.64 : 0.75) : mode === 'landscape' ? 0.82 : 1}
                >
                  {first === 'briefing' ? <BriefingCard variant="display" refetchInterval={auxChecks} /> : <FamilyLocations variant="display" refetchInterval={auxChecks} />}
                </AuxSlot>
              );
            }
            return (
              <div
                className={clsx('wd-row', `wd-row--${row.kind}`, `wd-row--${row.cells.map((c) => c.id).join('-')}`)}
                key={row.key}
                style={
                  {
                    // Stretchy rows share all the height left over, in portrait too, so a board with only a few
                    // panels fills the screen instead of floating in empty bands; the panels show more (tomorrow's
                    // plans, more days ahead) in the extra room.
                    flexGrow: row.kind === 'flex' ? row.weight : undefined,
                    gridTemplateColumns: row.cells.map((c) => `minmax(0, ${c.width}fr)`).join(' '),
                  } as CSSProperties
                }
              >
                {row.cells.map((cell) => renderCell(cell, row))}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
});

/* ───────── The kiosk shell around it ───────── */

/** A wall display beyond Free's one is paused: no household information, just what happened and what to do. */
export default function DisplayFeature() {
  const { isDisplay } = useAuth();
  const licence = useLicence();
  if (isDisplay && licence.data?.displayPaused) return <PausedDisplay />;
  return <DisplayShell />;
}

function PausedDisplay() {
  return (
    <div className="wd-paused" role="status">
      <div className="wd-paused__card">
        <PauseCircle size={56} aria-hidden />
        <h1>This display is paused</h1>
        <p>Free includes one wall display. Plus turns the others back on.</p>
        <p className="wd-paused__muted">Choose which one stays on in Settings → Licence.</p>
      </div>
    </div>
  );
}

function DisplayShell() {
  const { isDisplay, status } = useAuth();
  const preview = !isDisplay;
  const { settings, settled } = useDisplaySettings(isDisplay);
  const display = settings?.display;
  const { mode, u } = useViewport(preview ? PREVIEW_BAR_PX : 0);
  const [params] = useSearchParams();
  const layout = useLayoutView(settings, preview ? params.get('layout') : null);
  // Name the layout in the preview bar once there is more than one to tell apart.
  const layoutName = preview && layout && (layout.layoutId !== HOUSEHOLD_LAYOUT_ID || (display?.layout && planLayouts(display.layout).length > 1)) ? layout.name : null;

  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);

  // Night hours (household time) dim the display whatever the theme; "auto" also switches to the dark palette.
  const night = useClock((m) => isNightAt(m, display?.nightStart, display?.nightEnd, settings?.timezone));
  const quiet = night && isDisplay;
  const nightClock = quiet && display?.nightView === 'clock';
  const { woken, wake } = useWoken(nightClock);
  const resting = nightClock && !woken;
  // The night clock is light on black, whatever the theme.
  const theme = !display ? null : resting ? 'dark' : display.theme === 'light' || display.theme === 'dark' ? display.theme : night ? 'dark' : 'light';
  // A display's own palette (Settings → Wall display); a preview shows the household's wall-display palette.
  const palette = !display ? null : isPaletteId(display.palette) ? display.palette : (settings?.appearance?.palette ?? DEFAULT_PALETTE);

  useDisplayTheme(theme && palette ? { palette, theme } : null, isDisplay);
  useWakeLock();
  useIdle(rootRef);
  usePixelShift(stageRef);
  useAutoReload(isDisplay, rootRef);
  const offline = useOffline();
  const lastUpdate = useLastUpdate();
  const delayed = useCalendarDelay(offline);
  const fmtTime = useTimeFormatter(settings?.timezone);
  const today = useToday(); // an update from before midnight needs its day, and a season starts at midnight
  // Artwork behind the panels, worked out here from the date. Settings shows one with `/display?season=<theme>`.
  const seasonTried = preview ? params.get('season') : null;
  const season = isSeasonTheme(seasonTried) ? seasonTried : seasonToShow(display?.seasonal, today, { region: settings?.bankHolidayRegion, country: settings?.country });
  // The last successful update is on a tap (a quiet corner target) and on the "i" key, for a screen without touch.
  const updateText = updateSummary(delayed, lastUpdate, offline, fmtTime, settings?.timezone);
  const showUpdate = useCallback(() => showNotice(updateText, 6000), [updateText]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'i' && !e.metaKey && !e.ctrlKey && !e.altKey && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLTextAreaElement)) showUpdate();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showUpdate]);
  // The red dot also covers a calendar that has not been read for a while although the server answers.
  const calendarOld = useClock((m) => delayed !== null && calendarOverdue(m - delayed, quiet));
  const warning = offline ? `Offline, showing the last update. ${updateText}` : calendarOld ? updateText : '';
  const artwork = season && !resting ? <SeasonLayer theme={season} movement={display?.seasonal?.movement === true} night={night} stale={warning !== ''} preview={preview} /> : null;
  const notice = useNotice();
  const fullscreen = useFullscreen();

  const ctx = useMemo<DisplayContext>(() => ({ u, mode, night, quiet, resting, host }), [u, mode, night, quiet, resting, host]);

  return (
    <DisplayCtx.Provider value={ctx}>
      <div
        ref={rootRef}
        onClick={wake}
        className={clsx('wd', `wd--${mode}`, night && 'wd--night', resting && 'wd--resting', preview && 'wd--preview', settings?.timeFormat === '12h' && 'wd--12h')}
      >
        {preview && (
          <header className="wd-preview">
            <span className="wd-preview__label">
              <MonitorSmartphone aria-hidden size={18} />
              <span>{layoutName ? `Preview of the wall display: ${layoutName}` : 'Preview of the wall display'}</span>
            </span>
            <Link to="/" className="wd-preview__exit">
              <X aria-hidden size={16} />
              Exit
            </Link>
          </header>
        )}
        {mode === 'compact' && artwork}
        {/* Compact (a phone): the board is one scrolling column, so keyboard users need to be able to focus it to scroll. */}
        <main
          className="wd-stage"
          ref={stageRef}
          tabIndex={mode === 'compact' ? 0 : undefined}
          aria-label={mode === 'compact' ? (preview ? 'Wall display preview' : 'Wall display') : undefined}
        >
          <h1 className="sr-only">{status.householdName}: wall display</h1>
          {mode !== 'compact' && artwork}
          <Board settings={settings} settled={settled && (layout !== null || !display?.layout)} mode={mode} layout={layout} />
        </main>
        <div className="wd-dim" aria-hidden />
        <div className="sr-only" role="status">
          {warning}
        </div>
        <button type="button" className="wd-update" onClick={showUpdate} aria-label={updateText} title={updateText}>
          {warning && <span className="wd-offline" />}
        </button>
        <OutboxStatus variant="display" />
        {notice && (
          <div className="wd-pill wd-notice" role="status">
            {notice}
          </div>
        )}
        {fullscreen.supported && (
          <button
            type="button"
            className="wd-fs"
            onClick={fullscreen.toggle}
            aria-label={fullscreen.active ? 'Leave full screen' : 'Full screen'}
            title={fullscreen.active ? 'Leave full screen' : 'Full screen'}
          >
            {fullscreen.active ? <Minimize aria-hidden /> : <Maximize aria-hidden />}
          </button>
        )}
        <div className="wd-overlays" ref={setHost} />
      </div>
    </DisplayCtx.Provider>
  );
}
