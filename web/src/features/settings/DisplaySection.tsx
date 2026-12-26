import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { ArrowDown, ArrowUp, ExternalLink, Link2, ListChecks, Monitor, Moon, Plus, Settings2, Sun, Trash2, Tv } from 'lucide-react';
import { areasForPlace, PALETTES, planPanels, type DisplayDeviceConfig, type DisplayLink, type DisplaySeasonal, type DisplayPanel, type DisplayPlace, type DisplaySettings, type HouseholdSettings, type ID, type List, type ModuleKey, type PaletteId, type SettingsPatch } from '@homewick/shared';
import { api, apiRequest, isRefusal, readFailed } from '../../lib/api';
import { useUpdateSettings } from '../../lib/hooks';
import { DISPLAY_AREAS, useModuleEnabled } from '../../shell/areas';
import { Button, Checkbox, Chip, EmptyState, Field, IconButton, LoadingBlock, Modal, SegmentedControl, Switch, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { formatDistanceToNowStrict } from 'date-fns';
import './devices.css';
import { SettingsSection } from './SettingsSection';
import { AutosaveStatus, ErrorNote, FormGroup, LinkHandover, Notice, Panel, SaveRow, useDraft } from './components';
import { changedFields } from './draft';
import { useSettingsQuery } from './HouseholdSection';
import { PalettePicker } from './PalettePicker';
import { PLACE_NAMES, PlaceChoice, seenOnDisplay } from './DisplayPlace';
import { PairDialog } from './TrustedDevicesSection';
import { withParentPin, withParentPinIfAsked } from '../auth/ParentPin';
import { DayLayoutsPanel } from './DayLayouts';
import { SeasonModeSelect, SeasonMovementSwitch, SeasonalPanel } from './SeasonalPanel';
import { ALL_PANELS, LayoutChoice, LayoutsPanel, panelInfo, SchedulePanel, useDisplayLayouts } from './WallLayouts';
import { pathId } from '../../lib/apiPath';

/** Wall display: pairing screens, and what they show. */
export function DisplaySection() {
  const settings = useSettingsQuery();
  const dayLayouts = useDisplayAutosave('day-layouts');
  const seasonal = useDisplayAutosave('seasonal');
  const links = useDisplayLinks().data;
  return (
    <>
      <div className="set-preview">
        <span className="set-preview__icon">
          <Tv size={22} />
        </span>
        <div className="set-preview__text">
          <strong>See what the display shows</strong>
        </div>
        <Link to="/display" className="h-btn h-btn--secondary h-btn--md">
          <ExternalLink size={18} />
          <span>Preview display</span>
        </Link>
      </div>
      <DisplayLinks household={settings.data?.display.panels ?? null} />
      {settings.isLoading ? (
        <LoadingBlock />
      ) : !settings.data || isRefusal(settings.error) ? (
        <ErrorNote message={settings.error?.message} onRetry={() => settings.refetch()} />
      ) : (
        <>
          <LookForm display={settings.data.display} householdPalette={settings.data.appearance?.palette ?? 'woodland'} />
          <SeasonalPanel settings={settings.data} {...seasonal} displayByDate={links?.some((l) => l.config?.seasonal?.mode === 'automatic') === true} />
          <LayoutsPanel display={settings.data.display} />
          <SchedulePanel display={settings.data.display} />
          <DayLayoutsPanel settings={settings.data} {...dayLayouts} />
          <PinnedListsPanel display={settings.data.display} />
        </>
      )}
    </>
  );
}

/* ───────── Paired displays ───────── */

const useDisplayLinks = () => useQuery({ queryKey: ['settings', 'display-links'], queryFn: () => api.get<DisplayLink[]>('/api/auth/display-links') });

function DisplayLinks({ household }: { household: DisplayPanel[] | null }) {
  const qc = useQueryClient();
  const links = useDisplayLinks();
  const layouts = useDisplayLayouts();
  const enabled = useModuleEnabled();
  const layoutName = (id: string | null | undefined) => (id ? layouts.data?.find((l) => l.id === id)?.name : undefined);
  const [adding, setAdding] = useState(false);
  const [pairingTo, setPairingTo] = useState<DisplayLink | null>(null);
  const [configuring, setConfiguring] = useState<DisplayLink | null>(null);
  const close = useCallback(() => setAdding(false), []);

  // Removing a display's settings also removes the screens using them from the trusted devices.
  const revoke = useMutation({
    mutationFn: (link: DisplayLink) =>
      withParentPin(
        { title: `Remove "${link.name}"?`, body: 'Any screen showing it goes blank and must be paired again.', confirmLabel: 'Remove', danger: true },
        (parentPin) => apiRequest('DELETE', `/api/auth/display-links/${pathId(link.id)}`, { parentPin }),
      ),
    onSuccess: (r, link) => {
      if (!r) return;
      toast(`${link.name} removed`, 'success');
      qc.invalidateQueries({ queryKey: ['settings', 'display-links'] });
      qc.invalidateQueries({ queryKey: ['members', 'trusted-devices'] });
    },
    onError: toastError,
  });

  async function askRevoke(link: DisplayLink) {
    revoke.mutate(link);
  }

  return (
    <SettingsSection
      title="Displays"
      description="Displays can't sign anyone in or change settings."
      actions={
        <Button variant="primary" icon={<Plus size={18} />} onClick={() => setAdding(true)}>
          Pair a wall display
        </Button>
      }
    >
      <Panel>
        {links.isLoading ? (
          <LoadingBlock />
        ) : readFailed(links) ? (
          <ErrorNote message={links.error?.message} onRetry={() => links.refetch()} />
        ) : !links.data?.length ? (
          <EmptyState icon={<Tv size={40} />} title="No displays yet" body="On the screen, choose “Set up as a wall display”." />
        ) : (
          <ul className="set-rows">
            {links.data.map((link) => (
              <li key={link.id} className="set-row set-row--stack">
                <span className="set-row__icon">
                  <Tv size={20} />
                </span>
                <div className="set-row__main">
                  <div className="set-row__title">
                    <span>{link.name}</span>
                  </div>
                  <div className="set-row__meta">
                    <span className="set-meta">
                      {link.lastSeenAt ? `Last seen ${formatDistanceToNowStrict(new Date(link.lastSeenAt))} ago` : link.sessions ? 'Paired' : 'No screen is using this'}
                    </span>
                    {link.config?.place && <span className="set-meta">{PLACE_NAMES[link.config.place]}</span>}
                    <span className="set-meta">Added {format(new Date(link.createdAt), 'd MMMM yyyy')}</span>
                    {layoutName(link.config?.layoutId) ? (
                      <span className="set-meta">Shows {layoutName(link.config?.layoutId)}</span>
                    ) : (
                      link.config?.panels && <span className="set-meta">Its own panels</span>
                    )}
                    {link.config && (link.config.panels || link.config.layoutId || link.config.areas || !link.config.allowTicks || !link.config.allowStepUp || link.config.palette || link.config.theme || link.config.seasonal) && <span className="set-meta">Own set-up</span>}
                  </div>
                  {link.areas && <p className="set-row__sees">Can see: {seenOnDisplay(link.areas, enabled)}.</p>}
                </div>
                <div className="set-row__actions">
                  <Button size="sm" icon={<Link2 size={16} />} aria-label={`Pair new screen as ${link.name}`} onClick={() => setPairingTo(link)}>
                    Pair new screen
                  </Button>
                  <IconButton label={`Set up ${link.name}`} onClick={() => setConfiguring(link)}>
                    <Settings2 size={18} />
                  </IconButton>
                  <IconButton label={`Remove ${link.name}`} disabled={revoke.isPending} onClick={() => askRevoke(link)}>
                    <Trash2 size={18} />
                  </IconButton>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {adding && <PairDialog kind="display" onClose={close} />}
      {pairingTo && <PairDialog kind="display" displayLink={pairingTo} onClose={() => setPairingTo(null)} />}
      {configuring && <DisplayConfigDialog link={configuring} household={household ?? []} onClose={() => setConfiguring(null)} />}
    </SettingsSection>
  );
}

/* ───────── Saving display settings as you go ───────── */

function useDisplayAutosave(queue?: string) {
  const qc = useQueryClient();
  const update = useUpdateSettings(queue);
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const timer = useRef<number>();
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const save = (display: Partial<DisplaySettings>) => {
    // Show the change straight away; the server's answer replaces it a moment later.
    qc.setQueryData<HouseholdSettings>(['settings'], (old) => (old ? { ...old, display: { ...old.display, ...display } } : old));
    window.clearTimeout(timer.current);
    setState('saving');
    update.mutate({ display } satisfies SettingsPatch, {
      onSuccess: () => {
        setState('saved');
        timer.current = window.setTimeout(() => setState('idle'), 2000);
      },
      onError: (err) => {
        setState('idle');
        toastError(err);
        qc.invalidateQueries({ queryKey: ['settings'] });
      },
    });
  };
  return { save, state };
}

/* ───────── Theme, night dimming, slideshow ───────── */

interface LookDraft {
  theme: DisplaySettings['theme'];
  palette: PaletteId | null;
  nightStart: string;
  nightEnd: string;
  slideshowSeconds: string;
  photoMovement: boolean;
  nightView: 'board' | 'clock';
  dinnerRollover: string;
}
const toLook = (d: DisplaySettings): LookDraft => ({ theme: d.theme, palette: d.palette ?? null, nightStart: d.nightStart, nightEnd: d.nightEnd, slideshowSeconds: String(d.slideshowSeconds), photoMovement: d.photoMovement === true, nightView: d.nightView ?? 'board', dinnerRollover: d.dinnerRollover ?? '20:00' });
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Light, dark, or dark during the night hours: a display's own scheme choices. */
const DISPLAY_THEME_OPTIONS: { value: DisplaySettings['theme']; label: ReactNode }[] = [
  { value: 'auto', label: <span className="set-seg"><Monitor size={16} aria-hidden="true" /> Auto</span> },
  { value: 'light', label: <span className="set-seg"><Sun size={16} aria-hidden="true" /> Light</span> },
  { value: 'dark', label: <span className="set-seg"><Moon size={16} aria-hidden="true" /> Dark</span> },
];

function LookForm({ display, householdPalette }: { display: DisplaySettings; householdPalette: PaletteId }) {
  const update = useUpdateSettings();
  const source = useMemo(() => toLook(display), [display]);
  const draft = useDraft(source);
  const d = draft.value;

  const seconds = Number(d.slideshowSeconds);
  const secondsError = !/^\d+$/.test(d.slideshowSeconds.trim()) || seconds < 5 || seconds > 600 ? 'Choose between 5 and 600 seconds.' : null;
  const nightError = !TIME.test(d.nightStart) || !TIME.test(d.nightEnd) ? 'Set both times.' : null;
  const dinnerError = !TIME.test(d.dinnerRollover) ? 'Set a time.' : null;
  const invalid = Boolean(secondsError || nightError || dinnerError);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (invalid) return;
    // Only what was changed here, so a page left open does not put back what someone else has since changed.
    const { slideshowSeconds, ...changed } = changedFields(source, d);
    update.mutate(
      { display: { ...changed, ...(slideshowSeconds === undefined ? {} : { slideshowSeconds: seconds }) } },
      {
        onSuccess: (saved) => {
          draft.replace(toLook(saved.display));
          toast('Display settings saved', 'success');
        },
        onError: toastError,
      },
    );
  }

  return (
    <SettingsSection title="Look and timing">
      <Panel>
        <form className="set-form" onSubmit={submit} noValidate>
          <FormGroup label="Light or dark">
            <SegmentedControl<DisplaySettings['theme']> value={d.theme} onChange={(theme) => draft.set({ theme })} options={DISPLAY_THEME_OPTIONS} />
          </FormGroup>
          <Switch
            checked={d.palette === null}
            onChange={(v) => draft.set({ palette: v ? null : householdPalette })}
            label="Use the household’s colours"
            description={PALETTES[householdPalette].label}
          />
          {d.palette !== null && (
            <FormGroup label="Colours for displays">
              <PalettePicker compact label="Colours for displays" value={d.palette} onChange={(palette) => draft.set({ palette })} />
            </FormGroup>
          )}
          <FormGroup label="Night dimming" error={nightError}>
            <div className="set-range">
              <label className="set-range__part">
                <span className="muted">From</span>
                <TextInput type="time" value={d.nightStart} onChange={(e) => draft.set({ nightStart: e.target.value })} />
              </label>
              <label className="set-range__part">
                <span className="muted">Until</span>
                <TextInput type="time" value={d.nightEnd} onChange={(e) => draft.set({ nightEnd: e.target.value })} />
              </label>
            </div>
          </FormGroup>
          <Switch
            checked={d.nightView === 'clock'}
            onChange={(v) => draft.set({ nightView: v ? 'clock' : 'board' })}
            label="Show only the clock at night"
            description="A dim clock on a black screen, and the bins when they need putting out. Touch the screen to see the board for a minute."
          />
          <Field label="Slideshow speed" error={secondsError}>
            <span className="set-inline">
              <TextInput className="set-short" type="number" inputMode="numeric" min={5} max={600} step={1} value={d.slideshowSeconds} onChange={(e) => draft.set({ slideshowSeconds: e.target.value })} />
              <span className="muted">seconds per photo</span>
            </span>
          </Field>
          <Switch
            checked={d.photoMovement}
            onChange={(photoMovement) => draft.set({ photoMovement })}
            label="Gentle photo movement"
            description="Photos slowly drift and zoom. This keeps the screen working all day, so leave it off for a Raspberry Pi or a tablet."
          />
          <Field label="Dinner panel shows tomorrow from" error={dinnerError}>
            <TextInput className="set-short" type="time" value={d.dinnerRollover} onChange={(e) => draft.set({ dinnerRollover: e.target.value })} />
          </Field>
          <SaveRow dirty={draft.dirty} saving={update.isPending} disabled={invalid} onDiscard={draft.reset} />
        </form>
      </Panel>
    </SettingsSection>
  );
}

/* ───────── One display's own set-up ───────── */

/** Answers to one question, sent together. */
const TOGETHER: (keyof DisplayDeviceConfig)[][] = [
  ['areas', 'place'],
  ['panels', 'layoutId'],
];

/** What was changed since the dialog opened. Only that is sent, so a change made elsewhere meanwhile stays. */
export function changedSetup(opened: Partial<DisplayDeviceConfig>, now: Partial<DisplayDeviceConfig>): Partial<DisplayDeviceConfig> {
  const differs = (k: keyof DisplayDeviceConfig) => JSON.stringify(opened[k]) !== JSON.stringify(now[k]);
  const keys = (Object.keys(now) as (keyof DisplayDeviceConfig)[]).filter((k) => (TOGETHER.find((g) => g.includes(k)) ?? [k]).some(differs));
  return Object.fromEntries(keys.map((k) => [k, now[k]]));
}

export function DisplayConfigDialog({ link, household, onClose }: { link: DisplayLink; household: DisplayPanel[]; onClose: () => void }) {
  const qc = useQueryClient();
  const enabled = useModuleEnabled();
  const start: DisplayDeviceConfig = { panels: null, layoutId: null, pinnedListIds: null, areas: null, place: null, allowTicks: true, allowStepUp: true, palette: null, theme: null, ...link.config };
  const settings = useSettingsQuery().data;
  const householdLook = { palette: settings?.display.palette ?? settings?.appearance?.palette ?? 'woodland', theme: settings?.display.theme ?? 'auto' };
  const [palette, setPalette] = useState<PaletteId | null>(start.palette);
  const [theme, setTheme] = useState<DisplaySettings['theme'] | null>(start.theme);
  const [seasonal, setSeasonal] = useState<DisplaySeasonal | null>(start.seasonal ?? null);
  const [name, setName] = useState(link.name);
  const [panels, setPanels] = useState<DisplayPanel[] | null>(start.panels);
  // '' = the household default (with its times of day), 'own' = this screen's own panel list, else a saved layout.
  const [layout, setLayout] = useState<string>(start.layoutId ?? (start.panels ? 'own' : ''));
  const [areas, setAreas] = useState<ModuleKey[] | null>(start.areas);
  const [place, setPlace] = useState<DisplayPlace | null>(start.place ?? null);
  const [allowTicks, setAllowTicks] = useState(start.allowTicks);
  const [allowStepUp, setAllowStepUp] = useState(start.allowStepUp);
  const [more, setMore] = useState(!start.allowStepUp);
  const onAreas = DISPLAY_AREAS.filter((a) => enabled(a.module));
  // The panels this screen shows over the day, with the layout chosen here.
  const layouts = useDisplayLayouts().data;
  const shownPanels = layout === 'own' ? (panels ?? household) : (layouts?.find((l) => l.id === layout)?.panels ?? (settings?.display.layout ? planPanels(settings.display.layout) : household));
  const sees = areas ?? (place ? areasForPlace(place, shownPanels) : null);
  const setup = { panels: layout === 'own' ? (panels ?? [...household]) : null, layoutId: layout === '' || layout === 'own' ? null : layout, areas, place: areas ? null : place, allowTicks, allowStepUp, palette, theme, seasonal };
  const [opened] = useState(() => ({ name: link.name, setup }));

  const save = useMutation({
    // The server asks for the PIN only when the screen would show more areas than before.
    mutationFn: () =>
      withParentPinIfAsked({ title: `Show more on ${name.trim()}?`, body: 'Anyone near this screen can see the areas you added, and whatever its panels show.', confirmLabel: 'Save' }, (parentPin) => {
        const config = changedSetup(opened.setup, setup);
        return api.patch<DisplayLink>(`/api/auth/display-links/${pathId(link.id)}`, {
          ...(name.trim() !== opened.name ? { name: name.trim() } : {}),
          ...(Object.keys(config).length ? { config } : {}),
          ...(parentPin ? { parentPin } : {}),
        });
      }),
    onSuccess: (saved) => {
      if (!saved) return;
      toast(`${name.trim()} saved`, 'success');
      qc.invalidateQueries({ queryKey: ['settings', 'display-links'] });
      onClose();
    },
    onError: toastError,
  });

  const toggleArea = (m: ModuleKey, now: ModuleKey[]) => setAreas(now.includes(m) ? now.filter((x) => x !== m) : [...now, m]);

  return (
    <Modal
      open
      onClose={onClose}
      title={`Set up ${link.name}`}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={save.isPending} disabled={!name.trim()} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="set-display-config">
        <Field label="Name">
          <TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
        </Field>
        <LayoutChoice
          value={layout}
          onChange={(v) => {
            setLayout(v);
            if (v === 'own' && panels === null) setPanels([...household]);
          }}
        />
        {layout === 'own' && panels !== null && <PanelOrderEditor value={panels} onChange={setPanels} />}
        <Switch
          checked={palette === null && theme === null}
          onChange={(v) => {
            setPalette(v ? null : householdLook.palette);
            setTheme(v ? null : householdLook.theme);
          }}
          label="Same look as the other displays"
        />
        {(palette !== null || theme !== null) && (
          <div className="set-display-look">
            <FormGroup label="Light or dark">
              <SegmentedControl<DisplaySettings['theme']> value={theme ?? householdLook.theme} onChange={setTheme} options={DISPLAY_THEME_OPTIONS} />
            </FormGroup>
            <FormGroup label="Colours">
              <PalettePicker compact label={`Colours for ${link.name}`} value={palette ?? householdLook.palette} onChange={setPalette} />
            </FormGroup>
          </div>
        )}
        <Switch
          checked={seasonal === null}
          onChange={(v) => setSeasonal(v ? null : { mode: settings?.display.seasonal?.mode ?? 'off', movement: settings?.display.seasonal?.movement === true })}
          label="Same seasonal appearance as the other displays"
        />
        {seasonal !== null && (
          <div className="set-display-look">
            <Field label="Seasonal artwork" hint={seasonal.mode === 'automatic' ? 'Shows the ones ticked under Seasonal appearance.' : undefined}>
              <SeasonModeSelect value={seasonal.mode} onChange={(mode) => setSeasonal({ ...seasonal, mode })} />
            </Field>
            {seasonal.mode !== 'off' && <SeasonMovementSwitch checked={seasonal.movement} onChange={(movement) => setSeasonal({ ...seasonal, movement })} />}
          </div>
        )}
        <FormGroup label="Where is this screen?" hint={`It can see: ${seenOnDisplay(sees, enabled)}.`}>
          <PlaceChoice
            // A display from before this question can see every area, as in a private room.
            value={areas ? 'own' : (place ?? 'private')}
            onChange={(v) => {
              setAreas(null);
              setPlace(v);
            }}
            onOwn={() => setAreas(areas ?? onAreas.map((a) => a.module).filter((m) => !sees || sees.includes(m)))}
          />
        </FormGroup>
        {areas !== null && (
          <FormGroup label="Areas this screen may show" hint="Panels from any other area are left out.">
            <div className="set-display-config__areas">
              {onAreas.map((a) => (
                <Chip key={a.module} selected={areas.includes(a.module)} onClick={() => toggleArea(a.module, areas)} icon={<a.icon size={16} />}>
                  {a.label}
                </Chip>
              ))}
            </div>
          </FormGroup>
        )}
        <Switch
          checked={allowTicks}
          onChange={setAllowTicks}
          label="Anyone can tick things off"
          description="Chores, list items, pet feeds and walks, and putting the bins out."
        />
        {!more ? (
          <Button variant="ghost" onClick={() => setMore(true)}>
            More options
          </Button>
        ) : (
          <Switch
            checked={allowStepUp}
            onChange={setAllowStepUp}
            label="Allow things that need a PIN"
            description="A pet’s medicine and light scenes. Never money or people’s medicines."
          />
        )}
      </div>
    </Modal>
  );
}

/** Panels on or off, in order (used for one display's own choice). */
function PanelOrderEditor({ value, onChange }: { value: DisplayPanel[]; onChange: (next: DisplayPanel[]) => void }) {
  const hidden = ALL_PANELS.filter((p) => !value.includes(p));
  const move = (index: number, dir: -1 | 1) => {
    const next = [...value];
    const [moved] = next.splice(index, 1);
    next.splice(index + dir, 0, moved);
    onChange(next);
  };
  return (
    <div>
      <ol className="set-panels">
        {value.map((panel, i) => (
          <li key={panel} className="set-panel">
            <span className="set-panel__pos tabular" aria-hidden>
              {i + 1}
            </span>
            <Switch checked onChange={() => onChange(value.filter((p) => p !== panel))} label={panelInfo(panel).name} />
            <div className="set-panel__move">
              <IconButton label={`Move ${panelInfo(panel).name} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                <ArrowUp size={18} />
              </IconButton>
              <IconButton label={`Move ${panelInfo(panel).name} down`} disabled={i === value.length - 1} onClick={() => move(i, 1)}>
                <ArrowDown size={18} />
              </IconButton>
            </div>
          </li>
        ))}
      </ol>
      {hidden.length > 0 && (
        <>
          <h3 className="set-subhead">Not shown</h3>
          <ul className="set-panels set-panels--off">
            {hidden.map((panel) => (
              <li key={panel} className="set-panel">
                <span className="set-panel__pos" aria-hidden>
                  –
                </span>
                <Switch checked={false} onChange={() => onChange([...value, panel])} label={panelInfo(panel).name} />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/* ───────── Pinned lists ───────── */

export function PinnedListsPanel({ display }: { display: DisplaySettings }) {
  const { save, state } = useDisplayAutosave('pinned-lists');
  const lists = useQuery({ queryKey: ['lists', 'for-display-settings'], queryFn: () => api.get<List[]>('/api/lists') });
  // Several boxes ticked quickly are several saves. Until the last is back, the answer to an earlier one is out of date.
  const latest = useRef<ID[] | null>(null);
  const pinned = (state === 'saving' && latest.current) || display.pinnedListIds;
  const listsPanelOn = display.panels.includes('lists');

  const toggle = (id: ID, on: boolean) => {
    const known = new Set((lists.data ?? []).map((l) => l.id));
    // Drop anything pinned that has since been deleted while we're here.
    const kept = pinned.filter((p) => p !== id && known.has(p));
    latest.current = on ? [...kept, id] : kept;
    save({ pinnedListIds: latest.current });
  };

  return (
    <SettingsSection title="Pinned lists" actions={<AutosaveStatus state={state} />}>
      <Panel>
        {lists.isLoading ? (
          <LoadingBlock />
        ) : readFailed(lists) ? (
          <ErrorNote message={lists.error?.message} onRetry={() => lists.refetch()} />
        ) : !lists.data?.length ? (
          <EmptyState icon={<ListChecks size={40} />} title="No lists yet" body="Make a list first, then pin it here." />
        ) : (
          <>
            <ul className="set-checks">
              {lists.data
                .filter((l) => !l.archived || pinned.includes(l.id))
                .map((l) => (
                  <li key={l.id}>
                    <Checkbox
                      checked={pinned.includes(l.id)}
                      onChange={(on) => toggle(l.id, on)}
                      color={l.color}
                      label={
                        <span className="set-checks__label">
                          <span aria-hidden>{l.icon}</span>
                          <span>{l.name}</span>
                          <span className="muted">
                            {l.openCount} to do{l.archived ? ' · archived' : ''}
                          </span>
                        </span>
                      }
                    />
                  </li>
                ))}
            </ul>
            {pinned.length > 0 && !listsPanelOn && (
              <Notice tone="info">The Lists panel is off above, so pinned lists won't show.</Notice>
            )}
          </>
        )}
      </Panel>
    </SettingsSection>
  );
}
