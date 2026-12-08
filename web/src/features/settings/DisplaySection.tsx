import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { ArrowDown, ArrowUp, ExternalLink, ListChecks, Monitor, Moon, Plus, Settings2, Sun, Trash2, Tv } from 'lucide-react';
import { PALETTES, type DisplayDeviceConfig, type DisplayLink, type DisplayPanel, type DisplaySettings, type HouseholdSettings, type ID, type List, type ModuleKey, type PaletteId, type SettingsPatch } from '@hearth/shared';
import { api } from '../../lib/api';
import { useUpdateSettings } from '../../lib/hooks';
import { SWITCHABLE_AREAS, useModuleEnabled } from '../../shell/areas';
import { Button, Checkbox, Chip, EmptyState, Field, IconButton, LoadingBlock, Modal, SegmentedControl, Switch, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { formatDistanceToNowStrict } from 'date-fns';
import './devices.css';
import { SettingsSection } from './SettingsSection';
import { AutosaveStatus, ErrorNote, FormGroup, LinkHandover, Notice, Panel, SaveRow, useDraft } from './components';
import { useSettingsQuery } from './HouseholdSection';
import { PalettePicker } from './PalettePicker';
import { ALL_PANELS, LayoutChoice, LayoutsPanel, panelInfo, SchedulePanel, useDisplayLayouts } from './WallLayouts';

/** Wall display: pairing screens, and what they show. */
export function DisplaySection() {
  const settings = useSettingsQuery();
  return (
    <>
      <div className="set-preview">
        <span className="set-preview__icon">
          <Tv size={22} />
        </span>
        <div className="set-preview__text">
          <strong>See what the display shows</strong>
          <span className="muted">Opens the wall display view on this device.</span>
        </div>
        <Link to="/display" className="h-btn h-btn--secondary h-btn--md">
          <ExternalLink size={18} />
          <span>Preview display</span>
        </Link>
      </div>
      <DisplayLinks household={settings.data?.display.panels ?? null} />
      {settings.isLoading ? (
        <LoadingBlock />
      ) : settings.isError || !settings.data ? (
        <ErrorNote message={settings.error?.message} onRetry={() => settings.refetch()} />
      ) : (
        <>
          <LookForm display={settings.data.display} householdPalette={settings.data.appearance?.palette ?? 'woodland'} />
          <LayoutsPanel display={settings.data.display} />
          <SchedulePanel display={settings.data.display} />
          <PinnedListsPanel display={settings.data.display} />
        </>
      )}
    </>
  );
}

/* ───────── Paired displays ───────── */

function DisplayLinks({ household }: { household: DisplayPanel[] | null }) {
  const qc = useQueryClient();
  const links = useQuery({ queryKey: ['settings', 'display-links'], queryFn: () => api.get<DisplayLink[]>('/api/auth/display-links') });
  const layouts = useDisplayLayouts();
  const layoutName = (id: string | null | undefined) => (id ? layouts.data?.find((l) => l.id === id)?.name : undefined);
  const [adding, setAdding] = useState(false);
  const [configuring, setConfiguring] = useState<DisplayLink | null>(null);
  const close = useCallback(() => setAdding(false), []);

  const revoke = useMutation({
    mutationFn: (link: DisplayLink) => api.delete(`/api/auth/display-links/${link.id}`),
    onSuccess: (_r, link) => {
      toast(`${link.name} removed`, 'success');
      qc.invalidateQueries({ queryKey: ['settings', 'display-links'] });
    },
    onError: toastError,
  });

  async function askRevoke(link: DisplayLink) {
    const ok = await confirmDialog({
      title: `Remove "${link.name}"?`,
      body: 'Any screen paired with this link is signed out straight away. To use it again, add a new display and open the new link on it.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (ok) revoke.mutate(link);
  }

  return (
    <SettingsSection
      title="Displays"
      description="A display is a screen — an old tablet or a wall-mounted monitor — that shows the family's day without anyone signing in."
      actions={
        <Button variant="primary" icon={<Plus size={18} />} onClick={() => setAdding(true)}>
          Add a display
        </Button>
      }
    >
      <Panel>
        {links.isLoading ? (
          <LoadingBlock />
        ) : links.isError ? (
          <ErrorNote message={links.error.message} onRetry={() => links.refetch()} />
        ) : !links.data?.length ? (
          <EmptyState icon={<Tv size={40} />} title="No displays yet" body="Add one to get a link to open on the screen you'd like to use." />
        ) : (
          <ul className="set-rows">
            {links.data.map((link) => (
              <li key={link.id} className="set-row">
                <span className="set-row__icon">
                  <Tv size={20} />
                </span>
                <div className="set-row__main">
                  <div className="set-row__title">
                    <span>{link.name}</span>
                  </div>
                  <div className="set-row__meta">
                    <span className="set-meta">
                      {link.lastSeenAt ? `Last seen ${formatDistanceToNowStrict(new Date(link.lastSeenAt))} ago` : link.sessions ? 'Paired' : 'Not opened on a screen yet'}
                    </span>
                    <span className="set-meta">Added {format(new Date(link.createdAt), 'd MMMM yyyy')}</span>
                    {layoutName(link.config?.layoutId) ? (
                      <span className="set-meta">Shows {layoutName(link.config?.layoutId)}</span>
                    ) : (
                      link.config?.panels && <span className="set-meta">Its own panels</span>
                    )}
                    {link.config && (link.config.panels || link.config.layoutId || link.config.areas || !link.config.allowTicks || !link.config.allowStepUp || link.config.palette || link.config.theme) && <span className="set-meta">Own set-up</span>}
                  </div>
                </div>
                <div className="set-row__actions">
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
      {adding && <AddDisplayDialog existing={links.data ?? []} onClose={close} />}
      {configuring && <DisplayConfigDialog link={configuring} household={household ?? []} onClose={() => setConfiguring(null)} />}
    </SettingsSection>
  );
}

function AddDisplayDialog({ existing, onClose }: { existing: DisplayLink[]; onClose: () => void }) {
  const qc = useQueryClient();
  const formId = useId();
  const [name, setName] = useState(existing.length ? '' : 'Wall display');
  const [link, setLink] = useState<DisplayLink | null>(null);

  const create = useMutation({
    mutationFn: () => api.post<DisplayLink>('/api/auth/display-links', { name: name.trim() }),
    onSuccess: (created) => {
      setLink(created);
      qc.invalidateQueries({ queryKey: ['settings', 'display-links'] });
    },
    onError: toastError,
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (name.trim()) create.mutate();
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={link ? `Pair "${link.name}"` : 'Add a display'}
      footer={
        link ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" form={formId} variant="primary" loading={create.isPending} disabled={!name.trim()}>
              Create link
            </Button>
          </>
        )
      }
    >
      {link ? (
        <>
          <ol className="set-steps">
            <li>Go to the screen you want to use and open its web browser.</li>
            <li>Open this link there once — scan the code with a tablet's camera, or type or paste the link.</li>
            <li>It pairs itself and shows the display. From then on it stays signed in.</li>
          </ol>
          <LinkHandover url={link.url} qrLabel="QR code for the display pairing link" shareTitle={`Homewick display: ${link.name}`} shareText="Open this on the wall display's browser to pair it." />
          <Notice tone="warning" title="Keep this link until the screen is set up">
            It is only shown this once. Anyone who has it can see your family's display, so don't pass it on. If it gets lost, remove the display and add it again.
          </Notice>
        </>
      ) : (
        <form id={formId} className="set-form" onSubmit={submit} noValidate>
          <Field label="What should we call it?" hint="Just so you can tell your displays apart — for example where it lives.">
            <TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="Kitchen tablet" autoFocus />
          </Field>
        </form>
      )}
    </Modal>
  );
}

/* ───────── Saving display settings as you go ───────── */

function useDisplayAutosave() {
  const qc = useQueryClient();
  const update = useUpdateSettings();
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
  dinnerRollover: string;
}
const toLook = (d: DisplaySettings): LookDraft => ({ theme: d.theme, palette: d.palette ?? null, nightStart: d.nightStart, nightEnd: d.nightEnd, slideshowSeconds: String(d.slideshowSeconds), dinnerRollover: d.dinnerRollover ?? '20:00' });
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
    update.mutate(
      { display: { theme: d.theme, palette: d.palette, nightStart: d.nightStart, nightEnd: d.nightEnd, slideshowSeconds: seconds, dinnerRollover: d.dinnerRollover } },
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
    <SettingsSection title="Look and timing" description="These apply to every paired display.">
      <Panel>
        <form className="set-form" onSubmit={submit} noValidate>
          <FormGroup label="Light or dark" hint={d.theme === 'auto' ? 'Auto: light in the daytime, dark during the night hours below.' : undefined}>
            <SegmentedControl<DisplaySettings['theme']> value={d.theme} onChange={(theme) => draft.set({ theme })} options={DISPLAY_THEME_OPTIONS} />
          </FormGroup>
          <Switch
            checked={d.palette === null}
            onChange={(v) => draft.set({ palette: v ? null : householdPalette })}
            label="Use the household’s colours"
            description={`Displays use ${PALETTES[householdPalette].label}, the household’s palette (Settings → Appearance). Members’ own choices never reach a display.`}
          />
          {d.palette !== null && (
            <FormGroup label="Colours for displays">
              <PalettePicker compact label="Colours for displays" value={d.palette} onChange={(palette) => draft.set({ palette })} />
            </FormGroup>
          )}
          <FormGroup label="Night dimming" hint="Between these times the display dims right down so it isn't glaring at night." error={nightError}>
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
          <Field label="Slideshow speed" hint="How long each photo stays up in the photo slideshow." error={secondsError}>
            <span className="set-inline">
              <TextInput className="set-short" type="number" inputMode="numeric" min={5} max={600} step={1} value={d.slideshowSeconds} onChange={(e) => draft.set({ slideshowSeconds: e.target.value })} />
              <span className="muted">seconds per photo</span>
            </span>
          </Field>
          <Field label="Dinner panel looks ahead from" hint="From this time the dinner panel shows tomorrow's meal instead of tonight's." error={dinnerError}>
            <TextInput className="set-short" type="time" value={d.dinnerRollover} onChange={(e) => draft.set({ dinnerRollover: e.target.value })} />
          </Field>
          <SaveRow dirty={draft.dirty} saving={update.isPending} disabled={invalid} onDiscard={draft.reset} />
        </form>
      </Panel>
    </SettingsSection>
  );
}

/* ───────── One display's own set-up ───────── */

function DisplayConfigDialog({ link, household, onClose }: { link: DisplayLink; household: DisplayPanel[]; onClose: () => void }) {
  const qc = useQueryClient();
  const enabled = useModuleEnabled();
  const start: DisplayDeviceConfig = { panels: null, layoutId: null, pinnedListIds: null, areas: null, allowTicks: true, allowStepUp: true, palette: null, theme: null, ...link.config };
  const settings = useSettingsQuery().data;
  const householdLook = { palette: settings?.display.palette ?? settings?.appearance?.palette ?? 'woodland', theme: settings?.display.theme ?? 'auto' };
  const [palette, setPalette] = useState<PaletteId | null>(start.palette);
  const [theme, setTheme] = useState<DisplaySettings['theme'] | null>(start.theme);
  const [name, setName] = useState(link.name);
  const [panels, setPanels] = useState<DisplayPanel[] | null>(start.panels);
  // '' = the household default (with its times of day), 'own' = this screen's own panel list, else a saved layout.
  const [layout, setLayout] = useState<string>(start.layoutId ?? (start.panels ? 'own' : ''));
  const [areas, setAreas] = useState<ModuleKey[] | null>(start.areas);
  const [allowTicks, setAllowTicks] = useState(start.allowTicks);
  const [allowStepUp, setAllowStepUp] = useState(start.allowStepUp);
  const [more, setMore] = useState(Boolean(start.areas) || !start.allowStepUp);
  const onAreas = SWITCHABLE_AREAS.filter((a) => enabled(a.module));

  const save = useMutation({
    mutationFn: () =>
      api.patch<DisplayLink>(`/api/auth/display-links/${link.id}`, {
        name: name.trim(),
        config: { panels: layout === 'own' ? (panels ?? [...household]) : null, layoutId: layout === '' || layout === 'own' ? null : layout, areas, allowTicks, allowStepUp, palette, theme },
      }),
    onSuccess: () => {
      toast(`${name.trim()} saved`, 'success');
      qc.invalidateQueries({ queryKey: ['settings', 'display-links'] });
      onClose();
    },
    onError: toastError,
  });

  const toggleArea = (m: ModuleKey) => {
    const now = areas ?? onAreas.map((a) => a.module);
    setAreas(now.includes(m) ? now.filter((x) => x !== m) : [...now, m]);
  };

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
          description="The colours and light or dark chosen under Look and timing. Switch off to give this screen its own."
        />
        {(palette !== null || theme !== null) && (
          <div className="set-display-look">
            <FormGroup label="Light or dark" hint={(theme ?? householdLook.theme) === 'auto' ? 'Auto: light in the daytime, dark during the night hours.' : undefined}>
              <SegmentedControl<DisplaySettings['theme']> value={theme ?? householdLook.theme} onChange={setTheme} options={DISPLAY_THEME_OPTIONS} />
            </FormGroup>
            <FormGroup label="Colours">
              <PalettePicker compact label={`Colours for ${link.name}`} value={palette ?? householdLook.palette} onChange={setPalette} />
            </FormGroup>
          </div>
        )}
        <Switch
          checked={allowTicks}
          onChange={setAllowTicks}
          label="Anyone can tick things off"
          description="Chores, list items and pet feeds can be ticked off on this screen without picking who you are."
        />
        {!more ? (
          <Button variant="ghost" onClick={() => setMore(true)}>
            More options
          </Button>
        ) : (
          <>
            <Switch
              checked={allowStepUp}
              onChange={setAllowStepUp}
              label="Allow things that need a PIN"
              description="Medicines, anything with money and restricted smart-home controls, after the person picks themselves and enters their PIN."
            />
            <Switch
              checked={areas === null}
              onChange={(v) => setAreas(v ? null : onAreas.map((a) => a.module))}
              label="Every area"
              description="Switch off to keep some areas of Homewick off this screen completely."
            />
            {areas !== null && (
              <FormGroup label="Areas this screen may show" hint="Anything not chosen is hidden here, and the screen can't ask for it.">
                <div className="set-display-config__areas">
                  {onAreas.map((a) => (
                    <Chip key={a.module} selected={areas.includes(a.module)} onClick={() => toggleArea(a.module)} icon={<a.icon size={16} />}>
                      {a.label}
                    </Chip>
                  ))}
                </div>
              </FormGroup>
            )}
          </>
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

function PinnedListsPanel({ display }: { display: DisplaySettings }) {
  const { save, state } = useDisplayAutosave();
  const lists = useQuery({ queryKey: ['lists', 'for-display-settings'], queryFn: () => api.get<List[]>('/api/lists') });
  const pinned = display.pinnedListIds;
  const listsPanelOn = display.panels.includes('lists');

  const toggle = (id: ID, on: boolean) => {
    const known = new Set((lists.data ?? []).map((l) => l.id));
    // Drop anything pinned that has since been deleted while we're here.
    const kept = pinned.filter((p) => p !== id && known.has(p));
    save({ pinnedListIds: on ? [...kept, id] : kept });
  };

  return (
    <SettingsSection title="Pinned lists" description="Lists that stay up on the display, so anyone walking past can see what's needed." actions={<AutosaveStatus state={state} />}>
      <Panel>
        {lists.isLoading ? (
          <LoadingBlock />
        ) : lists.isError ? (
          <ErrorNote message={lists.error.message} onRetry={() => lists.refetch()} />
        ) : !lists.data?.length ? (
          <EmptyState icon={<ListChecks size={40} />} title="No lists yet" body="Once you've made a list — shopping, say — you can pin it to the display here." />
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
              <Notice tone="info">The Lists panel is switched off above, so pinned lists won't show until you turn it on.</Notice>
            )}
          </>
        )}
      </Panel>
    </SettingsSection>
  );
}
