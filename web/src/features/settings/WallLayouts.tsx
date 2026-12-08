/**
 * Settings → Wall display → Layouts and Times of day.
 *
 * The household default layout is `settings.display.panels` (+ `panelSizes`), as it always was; saved layouts
 * ("Morning", "Evening", "Guests") live at /api/display/layouts. Displays follow the household default (and its
 * times of day) unless one is given its own layout in its set-up.
 */
import { useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock, ExternalLink, LayoutGrid, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  HOUSEHOLD_LAYOUT_ID,
  isHHmm,
  widgetForPanel,
  widgetSizes,
  type DisplayLayout,
  type DisplayLayoutInput,
  type DisplayLink,
  type DisplayPanel,
  type DisplayScheduleEntry,
  type DisplaySettings,
  type ModuleKey,
  type PanelSizes,
  type WidgetSize,
} from '@hearth/shared';
import { api } from '../../lib/api';
import { useUpdateSettings } from '../../lib/hooks';
import { SWITCHABLE_AREAS, useModuleEnabled } from '../../shell/areas';
import { Button, EmptyState, Field, IconButton, LoadingBlock, Modal, Select, Switch, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { ErrorNote, Notice, Panel } from './components';
import { ReorderList, SizePicker } from './ReorderList';
import { SettingsSection } from './SettingsSection';
import './dashboards.css';

/** The order panels are offered in when they are not on a layout. */
export const ALL_PANELS: DisplayPanel[] = ['clock', 'weather', 'dinner', 'today', 'upcoming', 'bins', 'home', 'chores', 'pets', 'lists', 'photos', 'suggestions', 'nearby'];

/** A panel's name, description and area, from the widget contract. */
export function panelInfo(panel: DisplayPanel): { name: string; description: string; module?: ModuleKey; sizes: WidgetSize[] } {
  const w = widgetForPanel(panel);
  return { name: w?.display?.label ?? panel, description: w?.display?.description ?? '', module: w?.module ?? undefined, sizes: w ? widgetSizes(w, 'display') : ['medium'] };
}

const SIZE_LABELS: Record<WidgetSize, string> = { small: 'Small', medium: 'Medium', large: 'Large' };

export const LAYOUTS_KEY = ['settings', 'display-layouts'] as const;
export function useDisplayLayouts() {
  return useQuery({ queryKey: LAYOUTS_KEY, queryFn: () => api.get<DisplayLayout[]>('/api/display/layouts') });
}

/** Somewhere to start a new layout from. */
const STARTERS: { id: string; label: string; panels: DisplayPanel[]; sizes?: PanelSizes; name?: string }[] = [
  { id: 'copy', label: 'A copy of the household default', panels: [] },
  { id: 'morning', label: 'Morning: the day ahead', name: 'Morning', panels: ['clock', 'weather', 'today', 'bins', 'chores', 'lists'], sizes: { today: 'large' } },
  { id: 'evening', label: 'Evening: dinner and tomorrow', name: 'Evening', panels: ['clock', 'dinner', 'upcoming', 'chores', 'photos'], sizes: { upcoming: 'large' } },
  { id: 'guests', label: 'Guests: the clock, the weather and photos', name: 'Guests', panels: ['clock', 'weather', 'photos'], sizes: { photos: 'large' } },
  { id: 'empty', label: 'Just the clock', panels: ['clock'] },
];

/** A tiny picture of a layout: one block per panel, wider and taller for large ones. */
function Thumb({ panels, sizes }: { panels: DisplayPanel[]; sizes: PanelSizes }) {
  return (
    <span className="dash-thumb" aria-hidden>
      {panels.slice(0, 10).map((p) => {
        const strip = panelInfo(p).sizes.length === 1;
        return <span key={p} className={strip ? 'is-strip' : sizes[p] === 'large' ? 'is-large' : undefined} />;
      })}
    </span>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/* ───────── Layouts ───────── */

type Editing = { kind: 'household' } | { kind: 'saved'; layout: DisplayLayout } | { kind: 'new'; starter: (typeof STARTERS)[number] };

export function LayoutsPanel({ display }: { display: DisplaySettings }) {
  const qc = useQueryClient();
  const layouts = useDisplayLayouts();
  const links = useQuery({ queryKey: ['settings', 'display-links'], queryFn: () => api.get<DisplayLink[]>('/api/auth/display-links') });
  const [editing, setEditing] = useState<Editing | null>(null);
  const [starting, setStarting] = useState(false);

  const remove = useMutation({
    mutationFn: (l: DisplayLayout) => api.delete(`/api/display/layouts/${encodeURIComponent(l.id)}`),
    onSuccess: (_r, l) => {
      toast(`${l.name} removed`, 'success');
      qc.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: toastError,
  });

  const usedBy = (id: string | null) => (links.data ?? []).filter((d) => (id === null ? !d.config?.layoutId && !d.config?.panels : d.config?.layoutId === id)).map((d) => d.name);
  const times = (id: string) => (display.schedule ?? []).filter((e) => e.layoutId === id).map((e) => `${e.from}–${e.to}`);

  async function askRemove(l: DisplayLayout) {
    const users = usedBy(l.id);
    const ok = await confirmDialog({
      title: `Remove "${l.name}"?`,
      body: `${users.length ? `${users.join(', ')} will go back to the household default. ` : ''}${times(l.id).length ? 'Its times of day are removed too. ' : ''}This can't be undone.`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (ok) remove.mutate(l);
  }

  const householdUsers = usedBy(null);
  const meta = (l: { panels: DisplayPanel[] }, users: string[], when: string[]) =>
    [plural(l.panels.length, 'panel'), users.length ? `On ${users.join(', ')}` : null, when.length ? `Shown ${when.join(', ')}` : null].filter(Boolean).join(' · ');

  return (
    <SettingsSection
      title="Layouts"
      description="A layout is the panels a display shows, in order and at a size. Every display shows the household default unless it has its own. Save others, such as Morning, Evening or Guests, to give to one screen or to switch to at certain times of day."
      actions={
        <Button variant="primary" icon={<Plus size={18} />} disabled={!layouts.data} onClick={() => setStarting(true)}>
          New layout
        </Button>
      }
    >
      <Panel>
        <ul className="dash-layouts">
          <li className="dash-layout">
            <Thumb panels={display.panels} sizes={display.panelSizes ?? {}} />
            <div className="dash-layout__main">
              <span className="dash-layout__name">Household default</span>
              <span className="dash-layout__meta">
                {meta(display, [], [])}
                {links.data?.length ? ` · ${householdUsers.length === links.data.length ? 'On every display' : householdUsers.length ? `On ${householdUsers.join(', ')}` : 'No display follows it at the moment'}` : ''}
              </span>
            </div>
            <div className="dash-layout__actions">
              <Link to={`/display?layout=${HOUSEHOLD_LAYOUT_ID}`} className="h-iconbtn h-iconbtn--ghost h-iconbtn--md" aria-label="Preview the household default" title="Preview the household default">
                <ExternalLink size={18} aria-hidden />
              </Link>
              <IconButton label="Change the household default" onClick={() => setEditing({ kind: 'household' })}>
                <Pencil size={18} />
              </IconButton>
            </div>
          </li>
          {layouts.isLoading ? (
            <li>
              <LoadingBlock />
            </li>
          ) : layouts.isError ? (
            <li>
              <ErrorNote message={layouts.error.message} onRetry={() => layouts.refetch()} />
            </li>
          ) : (
            layouts.data?.map((l) => (
              <li key={l.id} className="dash-layout">
                <Thumb panels={l.panels} sizes={l.panelSizes} />
                <div className="dash-layout__main">
                  <span className="dash-layout__name">{l.name}</span>
                  <span className="dash-layout__meta">{meta(l, usedBy(l.id), times(l.id))}</span>
                </div>
                <div className="dash-layout__actions">
                  <Link to={`/display?layout=${encodeURIComponent(l.id)}`} className="h-iconbtn h-iconbtn--ghost h-iconbtn--md" aria-label={`Preview ${l.name}`} title={`Preview ${l.name}`}>
                    <ExternalLink size={18} aria-hidden />
                  </Link>
                  <IconButton label={`Change ${l.name}`} onClick={() => setEditing({ kind: 'saved', layout: l })}>
                    <Pencil size={18} />
                  </IconButton>
                  <IconButton label={`Remove ${l.name}`} disabled={remove.isPending} onClick={() => askRemove(l)}>
                    <Trash2 size={18} />
                  </IconButton>
                </div>
              </li>
            ))
          )}
        </ul>
      </Panel>
      {starting && (
        <StartLayoutDialog
          onClose={() => setStarting(false)}
          onStart={(starter) => {
            setStarting(false);
            setEditing({ kind: 'new', starter });
          }}
        />
      )}
      {editing && <LayoutEditorDialog editing={editing} household={display} onClose={() => setEditing(null)} />}
    </SettingsSection>
  );
}

function StartLayoutDialog({ onClose, onStart }: { onClose: () => void; onStart: (s: (typeof STARTERS)[number]) => void }) {
  const formId = useId();
  const [choice, setChoice] = useState(STARTERS[0]!.id);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onStart(STARTERS.find((s) => s.id === choice) ?? STARTERS[0]!);
  };
  return (
    <Modal
      open
      onClose={onClose}
      title="New layout"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="primary">
            Next
          </Button>
        </>
      }
    >
      <form id={formId} className="set-form" onSubmit={submit}>
        <Field label="Start from" hint="You can change every panel on the next screen.">
          <Select value={choice} onChange={(e) => setChoice(e.target.value)}>
            {STARTERS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </Select>
        </Field>
      </form>
    </Modal>
  );
}

/* ───────── Changing one layout ───────── */

function LayoutEditorDialog({ editing, household, onClose }: { editing: Editing; household: DisplaySettings; onClose: () => void }) {
  const qc = useQueryClient();
  const updateSettings = useUpdateSettings();
  const enabled = useModuleEnabled();
  const start = useMemo(() => {
    if (editing.kind === 'household') return { name: '', panels: household.panels, sizes: household.panelSizes ?? {} };
    if (editing.kind === 'saved') return { name: editing.layout.name, panels: editing.layout.panels, sizes: editing.layout.panelSizes };
    const s = editing.starter;
    return s.id === 'copy' ? { name: '', panels: household.panels, sizes: household.panelSizes ?? {} } : { name: s.name ?? '', panels: s.panels, sizes: s.sizes ?? {} };
  }, [editing, household]);
  const [name, setName] = useState(start.name);
  const [panels, setPanels] = useState<DisplayPanel[]>(() => start.panels.filter((p) => ALL_PANELS.includes(p)));
  const [sizes, setSizes] = useState<PanelSizes>(start.sizes);
  const hidden = ALL_PANELS.filter((p) => !panels.includes(p));
  const named = editing.kind !== 'household';
  const title = editing.kind === 'household' ? 'Household default' : editing.kind === 'saved' ? `Change ${editing.layout.name}` : 'New layout';

  /** What the panel shows — or, while its area is switched off, why it will stay empty. */
  const describe = (panel: DisplayPanel): string => {
    const { description, module } = panelInfo(panel);
    if (!module || enabled(module)) return description;
    const area = SWITCHABLE_AREAS.find((a) => a.module === module)?.label ?? 'Its area';
    return `${area} is switched off for your household, so this panel stays empty`;
  };

  const body = (): DisplayLayoutInput => {
    const panelSizes: PanelSizes = {};
    for (const p of panels) if (sizes[p] && sizes[p] !== 'medium') panelSizes[p] = sizes[p];
    return { name: name.trim(), panels, panelSizes };
  };

  const save = useMutation({
    mutationFn: async () => {
      const b = body();
      if (editing.kind === 'household') return updateSettings.mutateAsync({ display: { panels: b.panels, panelSizes: b.panelSizes } });
      if (editing.kind === 'saved') return api.patch<DisplayLayout>(`/api/display/layouts/${encodeURIComponent(editing.layout.id)}`, b);
      return api.post<DisplayLayout>('/api/display/layouts', b);
    },
    onSuccess: () => {
      toast(editing.kind === 'household' ? 'Household default saved' : `${name.trim()} saved`, 'success');
      qc.invalidateQueries({ queryKey: LAYOUTS_KEY });
      qc.invalidateQueries({ queryKey: ['settings'] });
      onClose();
    },
    onError: toastError,
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={save.isPending} disabled={named && !name.trim()} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="set-display-config">
        {named && (
          <Field label="Name" hint="For example Morning, Evening or Guests.">
            <TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="Morning" autoFocus={editing.kind === 'new'} />
          </Field>
        )}
        <p className="muted">
          Panels go top to bottom on an upright screen, and into three columns on a wide one. Large panels get more room (a row of their own on an upright screen); small ones get less. Drag a panel by its handle, or use the arrow keys or the up and down buttons.
        </p>
        {panels.length > 0 ? (
          <ReorderList
            label={`Panels in ${named ? name.trim() || 'this layout' : 'the household default'}`}
            items={panels.map((p) => ({ id: p, label: panelInfo(p).name }))}
            onReorder={(next) => setPanels(next.map((x) => x.id as DisplayPanel))}
            renderItem={({ id }) => {
              const p = id as DisplayPanel;
              const info = panelInfo(p);
              return (
                <>
                  <Switch checked onChange={() => setPanels(panels.filter((x) => x !== p))} label={info.name} description={describe(p)} />
                  {info.sizes.length > 1 && (
                    <SizePicker<WidgetSize>
                      label={`Size of ${info.name}`}
                      value={sizes[p] ?? 'medium'}
                      options={info.sizes.map((size) => ({ value: size, label: SIZE_LABELS[size] }))}
                      onChange={(size) => setSizes({ ...sizes, [p]: size })}
                    />
                  )}
                </>
              );
            }}
          />
        ) : (
          <Notice tone="warning" title="Nothing is switched on">
            The display will be blank until you turn on at least one panel.
          </Notice>
        )}
        {hidden.length > 0 && (
          <>
            <h3 className="set-subhead">Not shown</h3>
            <ul className="set-panels set-panels--off">
              {hidden.map((panel) => (
                <li key={panel} className="set-panel">
                  <span className="set-panel__pos" aria-hidden>
                    –
                  </span>
                  <Switch checked={false} onChange={() => setPanels([...panels, panel])} label={panelInfo(panel).name} description={describe(panel)} />
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Modal>
  );
}

/* ───────── Times of day ───────── */

type Period = DisplayScheduleEntry & { key: number };
let periodKey = 0;
const withKeys = (s: DisplayScheduleEntry[] | undefined): Period[] => (s ?? []).map((e) => ({ ...e, key: ++periodKey }));

export function SchedulePanel({ display }: { display: DisplaySettings }) {
  const layouts = useDisplayLayouts();
  const update = useUpdateSettings();
  const [periods, setPeriods] = useState<Period[]>(() => withKeys(display.schedule));
  const source = JSON.stringify(display.schedule ?? []);
  useEffect(() => setPeriods(withKeys(JSON.parse(source) as DisplayScheduleEntry[])), [source]);
  const plain = periods.map(({ from, to, layoutId }) => ({ from, to, layoutId }));
  const dirty = JSON.stringify(plain) !== source;
  const saved = layouts.data ?? [];
  const problem = periods.some((p) => !isHHmm(p.from) || !isHHmm(p.to))
    ? 'Set both times for each change.'
    : periods.some((p) => p.from === p.to)
      ? 'A change has to start and end at different times.'
      : periods.some((p) => !saved.some((l) => l.id === p.layoutId))
        ? 'Choose a layout for each change.'
        : null;

  const set = (key: number, patch: Partial<DisplayScheduleEntry>) => setPeriods(periods.map((p) => (p.key === key ? { ...p, ...patch } : p)));
  const add = () => setPeriods([...periods, { key: ++periodKey, from: '17:00', to: '21:00', layoutId: saved[0]?.id ?? '' }]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (problem) return;
    update.mutate({ display: { schedule: plain } }, {
      onSuccess: () => toast('Times of day saved', 'success'),
      onError: toastError,
    });
  };

  return (
    <SettingsSection
      title="Times of day"
      description="Displays that follow the household default can switch to another layout at certain times, such as Morning before school. Outside these times they show the household default. Displays given their own layout keep it all day."
    >
      <Panel>
        {layouts.isLoading ? (
          <LoadingBlock />
        ) : saved.length === 0 ? (
          <EmptyState icon={<Clock size={40} />} title="No saved layouts yet" body="Save a layout above, such as Morning or Evening, and you can choose when it shows here." />
        ) : (
          <form className="set-form" onSubmit={submit} noValidate>
            {periods.length > 0 && (
              <ol className="dash-schedule" aria-label="Layout changes through the day">
                {periods.map((p, i) => (
                  <li key={p.key} className="dash-period">
                    <label>
                      From
                      <TextInput type="time" value={p.from} onChange={(e) => set(p.key, { from: e.target.value })} aria-label={`Change ${i + 1}: from`} />
                    </label>
                    <label>
                      Until
                      <TextInput type="time" value={p.to} onChange={(e) => set(p.key, { to: e.target.value })} aria-label={`Change ${i + 1}: until`} />
                    </label>
                    <label className="dash-period__layout">
                      Show
                      <Select value={p.layoutId} onChange={(e) => set(p.key, { layoutId: e.target.value })} aria-label={`Change ${i + 1}: layout`}>
                        {!saved.some((l) => l.id === p.layoutId) && <option value="">Choose a layout</option>}
                        {saved.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.name}
                          </option>
                        ))}
                      </Select>
                    </label>
                    <IconButton label={`Remove change ${i + 1}`} onClick={() => setPeriods(periods.filter((x) => x.key !== p.key))}>
                      <Trash2 size={18} />
                    </IconButton>
                  </li>
                ))}
              </ol>
            )}
            {problem && dirty && (
              <p className="dash-row__note" role="alert">
                {problem}
              </p>
            )}
            <div className="dash-actions">
              <Button icon={<Plus size={18} />} onClick={add} disabled={periods.length >= 12}>
                Add a time
              </Button>
              {dirty && (
                <>
                  <Button variant="ghost" onClick={() => setPeriods(withKeys(JSON.parse(source) as DisplayScheduleEntry[]))}>
                    Discard
                  </Button>
                  <Button type="submit" variant="primary" loading={update.isPending} disabled={Boolean(problem)}>
                    Save times
                  </Button>
                </>
              )}
            </div>
          </form>
        )}
      </Panel>
    </SettingsSection>
  );
}

/** For a display's set-up: which layout it shows. */
export function LayoutChoice({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const layouts = useDisplayLayouts();
  return (
    <Field label="Layout" hint={value === '' ? 'Shows the household default, and changes with its times of day.' : value === 'own' ? 'Panels chosen just for this screen.' : 'Shows this layout all day.'}>
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Household default</option>
        {(layouts.data ?? []).map((l) => (
          <option key={l.id} value={l.id}>
            {l.name}
          </option>
        ))}
        <option value="own">Its own panels</option>
      </Select>
      {!layouts.data?.length && (
        <span className="muted">
          <LayoutGrid size={14} aria-hidden /> Save layouts under Layouts below to choose one here.
        </span>
      )}
    </Field>
  );
}
