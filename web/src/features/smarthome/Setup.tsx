import { useEffect, useState } from 'react';
import clsx from 'clsx';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, CircleAlert, Pencil, Plus, RefreshCw, ShieldAlert, ShieldCheck, Unplug } from 'lucide-react';
import type { ID, SmartAlertSettings, SmartApplianceConfig, SmartEnergyRole, SmartHomeSetup, SmartHistorySettings, SmartHomeStatus, SmartSetupRoom, SmartSetupThing, SmartThingKind } from '@hearth/shared';
import { ApiRequestError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useMembers } from '../../lib/hooks';
import { Button, Card, Checkbox, EmojiPicker, EmptyState, Field, IconButton, LoadingBlock, MemberPicker, Modal, Page, Select, Switch, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { ApplianceEditor } from './ApplianceEditor';
import {
  useConnect,
  useDisconnect,
  useFinishSetup,
  useIncludeThings,
  usePatchRoom,
  usePatchThing,
  useRescan,
  useSaveAlerts,
  useSaveEnergy,
  useSavePeople,
  useSaveHistory,
  useSavePermissions,
  useSmartSetup,
  useTestConnection,
} from './api';

type Step = 1 | 2 | 3;

const KIND_LABEL: Record<SmartThingKind, string> = {
  light: 'Light',
  switch: 'Plug',
  heating: 'Heating',
  hot_water: 'Hot water',
  scene: 'Scene',
  script: 'Routine',
  temperature: 'Temperature',
  humidity: 'Humidity',
  power: 'Power',
  energy: 'Energy',
  gas: 'Gas',
  cost: 'Cost',
  battery: 'Battery',
  door: 'Door',
  window: 'Window',
  garage: 'Garage door',
  lock: 'Lock',
  alarm: 'Alarm',
  person: 'Person',
  status: 'Status',
};
const KIND_ORDER: SmartThingKind[] = ['light', 'switch', 'heating', 'hot_water', 'scene', 'script', 'temperature', 'humidity', 'door', 'window', 'garage', 'lock', 'alarm'];
const STATUS_ONLY: SmartThingKind[] = ['lock', 'alarm', 'garage', 'door', 'window', 'temperature', 'humidity'];

const SCENE_ICONS = ['✨', '🎬', '🌅', '🌙', '🕯️', '🍽️', '🎉', '📖', '👋', '🏡', '💡', '🌱', '🎮', '☀️', '🛁', '▶️'];
const ROOM_ICONS = ['🏠', '🛋️', '🍳', '🍽️', '🛏️', '🛁', '🚪', '💻', '🧺', '🚗', '🌳', '🧸', '📦', '🪴'];

/** The same tidying the server does: http:// when missing, and only the address itself (no page after it). */
function tidyAddress(text: string): string {
  const raw = text.trim();
  if (!raw) return '';
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`).origin;
  } catch {
    return raw;
  }
}

/* ───────────── Step 1: connect ───────────── */

export function ConnectStep({ status, onConnected }: { status: SmartHomeStatus; onConnected: () => void }) {
  const [url, setUrl] = useState(status.address ?? '');
  const [token, setToken] = useState('');
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const test = useTestConnection();
  const connect = useConnect();
  const disconnect = useDisconnect();
  // The saved token is only ever sent to the address it was saved with.
  const sameAddress = status.configured && tidyAddress(url) === (status.address ?? '');
  const canSubmit = url.trim() !== '' && (token.trim() !== '' || sameAddress);
  const input = () => ({ url: url.trim(), ...(token.trim() ? { token: token.trim() } : {}) });
  const fail = (err: unknown) => setResult({ ok: false, message: err instanceof ApiRequestError ? err.message : 'Something went wrong' });

  const doDisconnect = async () => {
    if (!(await confirmDialog({ title: 'Disconnect Home Assistant?', body: 'Homewick will forget the access token and stop talking to Home Assistant. Your choices here are kept in case you reconnect.', confirmLabel: 'Disconnect', danger: true }))) return;
    disconnect.mutate(false, {
      onSuccess: () => {
        setToken('');
        setResult(null);
        toast('Disconnected', 'success');
      },
    });
  };

  return (
    <div className="sh-setup__cols">
      <Card className="sh-card">
        <h2>Connect to Home Assistant</h2>
        {status.configured && (
          <p className={clsx('sh-connected', !status.connected && 'is-problem')} role="status">
            {status.connected ? <Check size={18} aria-hidden /> : <CircleAlert size={18} aria-hidden />}
            <span>{status.connected ? `Connected${status.houseName ? ` to “${status.houseName}”` : ''}.` : (status.problem ?? 'Connecting…')}</span>
          </p>
        )}
        <form
          className="sh-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!canSubmit) return;
            setResult(null);
            connect.mutate(input(), {
              onSuccess: () => {
                setToken('');
                toast('Connected to Home Assistant', 'success');
                onConnected();
              },
              onError: fail,
            });
          }}
        >
          <Field label="Home Assistant’s address" hint="What you type in a browser at home to open Home Assistant.">
            <TextInput value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://homeassistant.local:8123" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} name="ha-address" />
          </Field>
          <Field
            label="Long-lived access token"
            hint={
              status.configured
                ? sameAddress
                  ? 'Leave empty to keep using the token Homewick already has.'
                  : 'A new address needs the token typed again — Homewick never sends the saved one anywhere else.'
                : 'Homewick keeps this on the server and never shows it again.'
            }
          >
            <TextInput value={token} onChange={(e) => setToken(e.target.value)} type="password" autoComplete="off" placeholder={sameAddress ? '••••••••  (saved)' : 'Paste the token here'} spellCheck={false} name="ha-token" />
          </Field>
          {result && (
            <p className={clsx('sh-result', result.ok ? 'is-ok' : 'is-bad')} role="status">
              {result.ok ? <Check size={18} aria-hidden /> : <CircleAlert size={18} aria-hidden />} <span>{result.message}</span>
            </p>
          )}
          <div className="sh-form__actions">
            <Button
              disabled={!canSubmit}
              loading={test.isPending}
              onClick={() => {
                setResult(null);
                test.mutate(input(), { onSuccess: (r) => setResult({ ok: r.ok, message: r.message }), onError: fail });
              }}
            >
              Test
            </Button>
            <Button type="submit" variant="primary" disabled={!canSubmit} loading={connect.isPending}>
              {status.configured ? 'Save and reconnect' : 'Connect'}
            </Button>
          </div>
        </form>
        {status.configured && (
          <div className="sh-divided">
            <Button variant="ghost" icon={<Unplug size={18} />} onClick={doDisconnect} loading={disconnect.isPending}>
              Disconnect
            </Button>
          </div>
        )}
      </Card>

      <Card className="sh-card sh-help">
        <h3>Making an access token</h3>
        <ol>
          <li>Open Home Assistant and choose your name at the bottom of the menu (your profile).</li>
          <li>
            Open the <strong>Security</strong> tab.
          </li>
          <li>
            Scroll down to <strong>Long-lived access tokens</strong> and choose <strong>Create token</strong>. Call it “Homewick”.
          </li>
          <li>Copy the token straight away — Home Assistant only shows it once — and paste it here.</li>
        </ol>
        <p className="muted">
          Homewick’s own server makes the connection, not your phone, so it has to be able to reach that address: both on the same home network is ideal. If Homewick and Home Assistant run in Docker on the same machine, use that machine’s network address (for example
          http://192.168.1.20:8123) rather than “localhost”.
        </p>
        <p className="muted">
          Homewick only ever shows and controls the things you choose in the next step. Homewick itself never operates locks, alarms, garage doors, blinds or cameras — they can only be looked at. But a scene or routine
          you include can change them inside Home Assistant, which is why those are for grown-ups only.
        </p>
      </Card>
    </div>
  );
}

/* ───────────── Step 2: what is in the house ───────────── */

function ThingEditor({ thing, rooms, onClose }: { thing: SmartSetupThing; rooms: SmartSetupRoom[]; onClose: () => void }) {
  const [name, setName] = useState(thing.name);
  const [icon, setIcon] = useState(thing.icon);
  const [roomId, setRoomId] = useState(thing.roomId ?? '');
  const patch = usePatchThing();
  const isScene = thing.kind === 'scene' || thing.kind === 'script';
  return (
    <Modal
      open
      onClose={onClose}
      title={KIND_LABEL[thing.kind]}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!name.trim()}
            loading={patch.isPending}
            onClick={() =>
              patch.mutate(
                { id: thing.id, patch: { name: name.trim(), ...(isScene ? { icon } : {}), ...((roomId || null) !== thing.roomId ? { roomId: roomId || null } : {}) } },
                { onSuccess: onClose },
              )
            }
          >
            Save
          </Button>
        </>
      }
    >
      <Field label="Name the family sees" hint={thing.originalName !== name ? `Home Assistant calls it “${thing.originalName}”.` : undefined}>
        <TextInput value={name} maxLength={60} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
      {isScene && (
        <Field label="Icon">
          <EmojiPicker value={icon} onChange={setIcon} options={SCENE_ICONS.includes(icon) ? SCENE_ICONS : [icon, ...SCENE_ICONS]} />
        </Field>
      )}
      <Field label="Room">
        <Select value={roomId} onChange={(e) => setRoomId(e.target.value)}>
          <option value="">Not in a room</option>
          {rooms.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </Select>
      </Field>
    </Modal>
  );
}

function RoomEditor({ room, onClose }: { room: SmartSetupRoom; onClose: () => void }) {
  const [name, setName] = useState(room.name);
  const [icon, setIcon] = useState(room.icon);
  const patch = usePatchRoom();
  return (
    <Modal
      open
      onClose={onClose}
      title="Room"
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!name.trim()} loading={patch.isPending} onClick={() => patch.mutate({ id: room.id, patch: { ...(name.trim() !== room.name ? { name: name.trim() } : {}), icon } }, { onSuccess: onClose })}>
            Save
          </Button>
        </>
      }
    >
      <Field label="Name">
        <TextInput value={name} maxLength={60} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
      <Field label="Icon">
        <EmojiPicker value={icon} onChange={setIcon} options={ROOM_ICONS.includes(icon) ? ROOM_ICONS : [icon, ...ROOM_ICONS]} />
      </Field>
    </Modal>
  );
}

function ThingRow({ thing, onEdit }: { thing: SmartSetupThing; onEdit: () => void }) {
  const patch = usePatchThing();
  const label = thing.kind === 'switch' && thing.lamp ? 'Lamp on a plug' : KIND_LABEL[thing.kind];
  return (
    <li className={clsx('sh-thing', !thing.included && 'is-out')}>
      <div className="sh-thing__row">
        <Checkbox
          checked={thing.included}
          onChange={(included) => patch.mutate({ id: thing.id, patch: { included } })}
          label={
            <span className="sh-thing__text">
              <span className="sh-thing__name">
                <span aria-hidden>{thing.icon}</span> {thing.name}
              </span>
              <span className="muted">
                {label}
                {thing.reading ? ` · ${thing.reading}` : ''}
                {STATUS_ONLY.includes(thing.kind) && thing.kind !== 'temperature' && thing.kind !== 'humidity' ? ' · shown, never controlled' : ''}
                {thing.grownUpsOnly ? ' · grown-ups only' : ''}
              </span>
            </span>
          }
        />
        <IconButton label={`Rename ${thing.name}`} size="sm" onClick={onEdit}>
          <Pencil size={16} />
        </IconButton>
      </div>
      {thing.caution && (
        <p className="sh-thing__caution">
          <ShieldAlert size={16} aria-hidden />
          <span>{thing.caution}</span>
        </p>
      )}
      {thing.kind === 'switch' && (
        <div className="sh-thing__extra">
          <Checkbox checked={thing.lamp} onChange={(lamp) => patch.mutate({ id: thing.id, patch: { lamp } })} label="A lamp is plugged in here — treat it as a light" />
        </div>
      )}
    </li>
  );
}

const sortThings = (things: SmartSetupThing[]) => [...things].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.name.localeCompare(b.name));

function RoomReview({ room, things, allRooms }: { room: SmartSetupRoom | null; things: SmartSetupThing[]; allRooms: SmartSetupRoom[] }) {
  const [editing, setEditing] = useState<SmartSetupThing | null>(null);
  const [editRoom, setEditRoom] = useState(false);
  const include = useIncludeThings();
  const patchRoom = usePatchRoom();
  const inCount = things.filter((t) => t.included).length;
  return (
    <Card className={clsx('sh-card sh-review', room?.hidden && 'is-hidden')}>
      <div className="sh-review__head">
        <h3>
          <span aria-hidden>{room?.icon ?? '🏠'}</span> {room?.name ?? 'Not in a room'}
        </h3>
        {room && (
          <IconButton label={`Rename ${room.name}`} size="sm" onClick={() => setEditRoom(true)}>
            <Pencil size={16} />
          </IconButton>
        )}
        <span className="sh-review__count muted tabular">
          {inCount} of {things.length}
        </span>
      </div>
      {room?.hidden ? (
        <p className="muted">This room is hidden, so nothing in it appears in Homewick.</p>
      ) : (
        <ul className="sh-things">
          {sortThings(things).map((t) => (
            <ThingRow key={t.id} thing={t} onEdit={() => setEditing(t)} />
          ))}
        </ul>
      )}
      <div className="sh-review__foot">
        {!room?.hidden && (
          <>
            <Button size="sm" variant="ghost" disabled={inCount === things.length} onClick={() => include.mutate({ ids: things.map((t) => t.id), included: true })}>
              Tick all
            </Button>
            <Button size="sm" variant="ghost" disabled={inCount === 0} onClick={() => include.mutate({ ids: things.map((t) => t.id), included: false })}>
              Untick all
            </Button>
          </>
        )}
        {room && (
          <Button size="sm" variant="ghost" onClick={() => patchRoom.mutate({ id: room.id, patch: { hidden: !room.hidden } })}>
            {room.hidden ? 'Show this room' : 'Hide this room'}
          </Button>
        )}
      </div>
      {editing && <ThingEditor thing={editing} rooms={allRooms} onClose={() => setEditing(null)} />}
      {editRoom && room && <RoomEditor room={room} onClose={() => setEditRoom(false)} />}
    </Card>
  );
}

const ROLE_GROUPS: { title: string; hint: string; roles: { role: SmartEnergyRole; label: string }[] }[] = [
  {
    title: 'Electricity and gas',
    hint: 'Pick the sensors for the whole house — from a smart meter or an energy monitor.',
    roles: [
      { role: 'electricityPower', label: 'Electricity being used right now' },
      { role: 'electricityToday', label: 'Electricity used today' },
      { role: 'electricityCost', label: 'Electricity cost today (optional)' },
      { role: 'gasToday', label: 'Gas used today' },
      { role: 'gasCost', label: 'Gas cost today (optional)' },
    ],
  },
  {
    title: 'Solar and battery',
    hint: 'Leave these as “None” if you have no panels or battery.',
    roles: [
      { role: 'solarPower', label: 'Solar panels: power right now' },
      { role: 'solarToday', label: 'Solar generated today' },
      { role: 'batteryLevel', label: 'Home battery: how full' },
      { role: 'batteryPower', label: 'Home battery: charging or powering the house' },
      { role: 'gridPower', label: 'Grid: power coming in or going out' },
    ],
  },
];
const COUNTED: SmartEnergyRole[] = ['electricityToday', 'gasToday', 'solarToday', 'electricityCost', 'gasCost'];

function EnergyPicks({ setup }: { setup: SmartHomeSetup }) {
  const save = useSaveEnergy();
  const { energy, energyCandidates } = setup;
  const groups = ROLE_GROUPS.map((g) => ({ ...g, roles: g.roles.filter((r) => energyCandidates[r.role].length > 0) })).filter((g) => g.roles.length > 0);
  if (!groups.length) return null;
  return (
    <>
      {groups.map((g, gi) => (
        <Card key={g.title} className="sh-card">
          <h3>{g.title}</h3>
          <p className="muted">{g.hint}</p>
          <div className="sh-roles">
            {g.roles.map(({ role, label }) => (
              <div key={role} className="sh-role">
                <Field label={label}>
                  <Select value={energy.roles[role] ?? ''} onChange={(e) => save.mutate({ roles: { [role]: e.target.value || null } as never })}>
                    <option value="">None</option>
                    {energyCandidates[role].map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                        {c.reading ? ` (${c.reading})` : ''}
                      </option>
                    ))}
                  </Select>
                </Field>
                {COUNTED.includes(role) && energy.roles[role] && (
                  <Field label="This sensor…">
                    <Select value={energy.counting[role] ?? 'daily'} onChange={(e) => save.mutate({ roles: {} as never, counting: { [role]: e.target.value as 'daily' | 'meter' } })}>
                      <option value="daily">starts again from zero each day</option>
                      <option value="meter">is a running total that only goes up</option>
                    </Select>
                  </Field>
                )}
              </div>
            ))}
          </div>
          {gi === groups.length - 1 && g.title.startsWith('Solar') && (energy.roles.batteryPower || energy.roles.gridPower) && (
            <div className="sh-divided sh-stack">
              {energy.roles.batteryPower && (
                <Switch
                  checked={energy.batteryPositiveIsDischarging}
                  onChange={(v) => save.mutate({ roles: {} as never, batteryPositiveIsDischarging: v })}
                  label="The battery reads the other way round"
                  description="Turn on if Homewick says “charging” while the battery is powering the house."
                />
              )}
              {energy.roles.gridPower && (
                <Switch
                  checked={energy.gridPositiveIsExport}
                  onChange={(v) => save.mutate({ roles: {} as never, gridPositiveIsExport: v })}
                  label="The grid reads the other way round"
                  description="Turn on if Homewick says power is “coming in” while you are sending it out."
                />
              )}
            </div>
          )}
        </Card>
      ))}
    </>
  );
}

function ReviewStep({ setup }: { setup: SmartHomeSetup }) {
  const rescan = useRescan();
  const total = setup.rooms.reduce((n, r) => n + r.things.length, 0) + setup.unassigned.length;
  const hasRoutines = [...setup.rooms.flatMap((r) => r.things), ...setup.unassigned].some((t) => t.kind === 'script');
  if (!setup.status.connected && total === 0) {
    return <EmptyState icon="🔌" title="Home Assistant is not answering" body={setup.status.problem ?? 'Homewick will show what it finds as soon as it can reach Home Assistant.'} />;
  }
  return (
    <div className="sh-stack">
      <div className="sh-intro">
        <p>
          Here is what Homewick found in {setup.status.houseName ? `“${setup.status.houseName}”` : 'your house'}. Tick the things the family should see; untick anything they should not. You can rename things so they make sense to everyone.
        </p>
        <Button
          size="sm"
          icon={<RefreshCw size={16} />}
          loading={rescan.isPending}
          onClick={() => rescan.mutate(undefined, { onSuccess: (r) => toast(r.added ? `Found ${r.added} new ${r.added === 1 ? 'thing' : 'things'} — they are unticked until you include them` : 'Nothing new found', 'success') })}
        >
          Look again
        </Button>
      </div>
      {total > 0 && (
        <div className="sh-callout" role="note">
          <ShieldAlert size={18} aria-hidden />
          <div>
            <p>
              <strong>What children and the wall display can use:</strong> lights, lamps on plugs, and scenes that only change lights. Plugs, routines, and scenes that change anything else are for grown-ups only.
            </p>
            {hasRoutines && <p>Homewick cannot see what a routine does. Only include routines you would be happy for any grown-up to run from here.</p>}
          </div>
        </div>
      )}
      {total === 0 && <EmptyState icon="🔎" title="Nothing found yet" body="Homewick did not find any lights, heating, sensors or scenes. If Home Assistant has only just started, choose “Look again” in a minute." />}
      <div className="sh-reviewgrid">
        {setup.rooms.map((r) => (
          <RoomReview key={r.id} room={r} things={r.things} allRooms={setup.rooms} />
        ))}
        {setup.unassigned.length > 0 && <RoomReview room={null} things={setup.unassigned} allRooms={setup.rooms} />}
      </div>
      <EnergyPicks setup={setup} />
    </div>
  );
}

/* ───────────── Step 3: people, appliances, alerts, who may control ───────────── */

function PeopleCard({ setup }: { setup: SmartHomeSetup }) {
  const members = useMembers();
  const save = useSavePeople();
  if (!setup.people.length) return null;
  const change = (id: ID, patch: { memberId?: ID | null; included?: boolean }) => {
    const person = setup.people.find((p) => p.id === id)!;
    save.mutate({ people: [{ id, memberId: person.memberId, included: person.included, ...patch }] });
  };
  return (
    <Card className="sh-card">
      <h3>People</h3>
      <p className="muted">
        Match the people Home Assistant knows about to your family, so Homewick can show who is home. Only people matched to someone in the family are ever shown. Anyone can hide themselves later from the Smart home page.
      </p>
      <ul className="sh-peoplelist">
        {setup.people.map((p) => (
          <li key={p.id} className="sh-personrow">
            <Checkbox checked={p.included} onChange={(included) => change(p.id, { included })} label={<strong>{p.name}</strong>} />
            <Select aria-label={`Who is ${p.name}?`} value={p.memberId ?? ''} disabled={!p.included || p.locked} onChange={(e) => change(p.id, { memberId: e.target.value || null })}>
              <option value="">Not one of the family</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
            {p.locked && <p className="sh-personrow__note muted">They have chosen not to show whether they are home, so this match stays until they switch that back on.</p>}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function AppliancesCard({ setup }: { setup: SmartHomeSetup }) {
  const [editing, setEditing] = useState<SmartApplianceConfig | 'new' | null>(null);
  const sensorName = (a: SmartApplianceConfig) => [...setup.applianceSensors.power, ...setup.applianceSensors.state].find((s) => s.id === a.sensorId)?.name;
  const canAdd = setup.applianceSensors.power.length + setup.applianceSensors.state.length > 0;
  return (
    <Card className="sh-card">
      <h3>Appliances</h3>
      <p className="muted">Homewick can tell the family when the washing machine, tumble dryer or dishwasher has finished.</p>
      {setup.appliances.length === 0 && <p className="sh-note muted">{canAdd ? 'None yet. Add one that is plugged into a smart plug, or that reports its own state.' : 'Home Assistant has no power or state sensors Homewick could watch.'}</p>}
      <ul className="sh-setuplist">
        {setup.appliances.map((a) => (
          <li key={a.id}>
            <button type="button" className="sh-setuprow" onClick={() => setEditing(a)}>
              <span className="sh-setuprow__icon" aria-hidden>
                {a.icon}
              </span>
              <span className="sh-setuprow__text">
                <strong>{a.name}</strong>
                <span className="muted">
                  {a.mode === 'power' ? 'Watched by its power' : 'Reports its own state'}
                  {sensorName(a) ? ` · ${sensorName(a)}` : ''}
                  {a.notify ? '' : ' · no notification'}
                </span>
              </span>
              <Pencil size={16} aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      {canAdd && (
        <Button size="sm" icon={<Plus size={16} />} onClick={() => setEditing('new')}>
          Add an appliance
        </Button>
      )}
      {editing && <ApplianceEditor setup={setup} appliance={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function AlertsCard({ setup }: { setup: SmartHomeSetup }) {
  const save = useSaveAlerts();
  const [form, setForm] = useState<SmartAlertSettings>(setup.alerts);
  useEffect(() => setForm(setup.alerts), [setup.alerts]);
  const hasOpenings = [...setup.rooms.flatMap((r) => r.things), ...setup.unassigned].some((t) => ['door', 'window', 'garage', 'lock'].includes(t.kind) && t.included);
  if (!hasOpenings) return null;
  const update = (patch: Partial<SmartAlertSettings>) => {
    const next = { ...form, ...patch };
    setForm(next);
    save.mutate(next);
  };
  const any = form.leftOpenMinutes !== null || form.everyoneLeft || form.bedtimeCheck;
  return (
    <Card className="sh-card">
      <h3>Door and window alerts</h3>
      <div className="sh-stack">
        <Switch checked={form.leftOpenMinutes !== null} onChange={(on) => update({ leftOpenMinutes: on ? 20 : null })} label="Something has been left open" description="A door, window or the garage, open for longer than you choose." />
        {form.leftOpenMinutes !== null && (
          <Field label="Tell us after">
            <Select value={String(form.leftOpenMinutes)} onChange={(e) => update({ leftOpenMinutes: Number(e.target.value) })}>
              {[...new Set([5, 10, 20, 30, 60, 120, form.leftOpenMinutes])].sort((a, b) => a - b).map((m) => (
                <option key={m} value={m}>
                  {m < 60 ? `${m} minutes` : m === 60 ? '1 hour' : `${m / 60} hours`}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Switch
          checked={form.everyoneLeft}
          onChange={(everyoneLeft) => update({ everyoneLeft })}
          disabled={!setup.people.some((p) => p.included)}
          label="Everyone has gone out and something is open"
          description={setup.people.some((p) => p.included) ? 'Uses the people above. Anyone who hides whether they are home is left out.' : 'Needs Home Assistant to know where people are.'}
        />
        <Switch checked={form.bedtimeCheck} onChange={(bedtimeCheck) => update({ bedtimeCheck })} label="Bedtime check" description="One message if anything is still open or unlocked at bedtime. Nothing if all is well." />
        {form.bedtimeCheck && (
          <Field label="Bedtime">
            <TextInput type="time" value={form.bedtimeTime} onChange={(e) => e.target.value && update({ bedtimeTime: e.target.value })} />
          </Field>
        )}
        {any && (
          <Field label="Who gets these?" hint="Nobody picked means all the grown-ups. Wall displays never get these.">
            <MemberPicker multiple value={form.memberIds} onChange={(memberIds) => update({ memberIds })} />
          </Field>
        )}
      </div>
    </Card>
  );
}

function PermissionsCard({ setup }: { setup: SmartHomeSetup }) {
  const save = useSavePermissions();
  const navigate = useNavigate();
  const p = setup.permissions;
  return (
    <Card className="sh-card">
      <h3>Who can control things</h3>
      <p className="muted">Grown-ups can always control everything you have included. Everyone can look. Children and wall displays only ever control the things a grown-up picks for each of them. Plugs, routines and scenes that change more than lights are only ever for grown-ups.</p>
      <div className="sh-stack">
        <Field label="Children may control">
          <Select value={p.children} onChange={(e) => save.mutate({ ...p, children: e.target.value as typeof p.children })}>
            <option value="none">Nothing — they can only look</option>
            <option value="lights">Lights, lamps and light-only scenes</option>
            <option value="lights_heating">Lights, lamps, light-only scenes and heating</option>
          </Select>
        </Field>
        <Field label="Wall displays may" hint="Anyone standing at a display can use it, visitors included.">
          <Select value={p.display} onChange={(e) => save.mutate({ ...p, display: e.target.value as typeof p.display })}>
            <option value="view">Only show things</option>
            <option value="lights_scenes">Control lights, lamps and light-only scenes</option>
          </Select>
        </Field>
        <Button icon={<ShieldCheck size={18} />} onClick={() => navigate('/smarthome/access')}>
          Choose what each child and display can use
        </Button>
      </div>
    </Card>
  );
}

const HOUR_CHOICES = [6, 12, 24, 48];

function HistoryCard({ setup }: { setup: SmartHomeSetup }) {
  const save = useSaveHistory();
  const saved = setup.history ?? { hours: 48, longerDays: 30, longer: [] };
  const candidates = setup.historyCandidates ?? [];
  const [more, setMore] = useState(saved.longer.length > 0);
  const update = (patch: Partial<SmartHistorySettings>) => save.mutate({ ...saved, ...patch }, { onSuccess: () => toast('Saved', 'success') });
  const toggle = (id: ID, on: boolean) => update({ longer: on ? [...saved.longer, id] : saved.longer.filter((x) => x !== id) });
  return (
    <Card className="sh-card">
      <h3>How long readings are kept</h3>
      <p className="muted">Homewick keeps recent readings for the little charts, then deletes them. Doors, windows, locks, alarms and who is home are never kept for longer than this.</p>
      <div className="sh-stack">
        <Field label="Keep readings for">
          <Select
            value={String(saved.hours)}
            onChange={async (e) => {
              const hours = Number(e.target.value);
              if (hours < saved.hours && !(await confirmDialog({ title: `Keep readings for ${hours} hours?`, body: 'Readings older than that are deleted straight away.', confirmLabel: 'Delete older readings', danger: true }))) return;
              update({ hours });
            }}
          >
            {[...new Set([...HOUR_CHOICES, saved.hours])].sort((a, b) => a - b).map((h) => (
              <option key={h} value={h}>
                {h} hours{h === 48 ? ' (the most)' : ''}
              </option>
            ))}
          </Select>
        </Field>
        {!more ? (
          <Button size="sm" variant="ghost" onClick={() => setMore(true)} disabled={!candidates.length}>
            {candidates.length ? 'More options' : 'No sensors that could be kept for longer'}
          </Button>
        ) : (
          <>
            <Field label="Keep these for longer" hint="Temperatures, humidity, power, energy and heating only.">
              <Select
                value={String(saved.longerDays)}
                onChange={async (e) => {
                  const longerDays = Number(e.target.value);
                  if (longerDays < saved.longerDays && saved.longer.length && !(await confirmDialog({ title: `Keep them for ${longerDays} days?`, body: 'Older readings for these sensors are deleted straight away.', confirmLabel: 'Delete older readings', danger: true }))) return;
                  update({ longerDays });
                }}
              >
                {[7, 30, 90].map((d) => (
                  <option key={d} value={d}>
                    {d} days
                  </option>
                ))}
              </Select>
            </Field>
            <ul className="sh-access__list">
              {candidates.map((c) => (
                <li key={c.id}>
                  <Checkbox
                    checked={saved.longer.includes(c.id)}
                    onChange={(on) => toggle(c.id, on)}
                    label={
                      <span>
                        {c.name}
                        {c.roomName && <span className="sh-access__room muted"> · {c.roomName}</span>}
                      </span>
                    }
                  />
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Card>
  );
}

/* ───────────── The wizard ───────────── */

const STEPS: { step: Step; label: string }[] = [
  { step: 1, label: 'Connect' },
  { step: 2, label: 'The house' },
  { step: 3, label: 'People and alerts' },
];

export function Setup() {
  const { isAdmin } = useAuth();
  const navigate = useNavigate();
  const q = useSmartSetup(isAdmin);
  const finish = useFinishSetup();
  const [step, setStep] = useState<Step | null>(null);
  const setup = q.data;

  useEffect(() => {
    if (setup && step === null) setStep(setup.status.configured ? 2 : 1);
  }, [setup, step]);

  const back = (
    <Button variant="ghost" icon={<ArrowLeft size={18} />} onClick={() => navigate('/smarthome')}>
      Smart home
    </Button>
  );

  if (!isAdmin) {
    return (
      <Page title="Smart home set-up" className="sh" actions={back}>
        <EmptyState icon="🔧" title="This bit is for a family admin" body="An admin chooses what appears in the smart home and who can control it." />
      </Page>
    );
  }
  if (!setup || step === null) {
    return (
      <Page title="Smart home set-up" className="sh" actions={back}>
        {q.isError ? <EmptyState icon="🔌" title="Could not load the set-up" action={<Button onClick={() => q.refetch()}>Try again</Button>} /> : <LoadingBlock />}
      </Page>
    );
  }

  const show = (next: Step) => {
    setStep(next);
    window.scrollTo({ top: 0 });
    document.getElementById('main')?.scrollTo?.({ top: 0 });
  };
  const go = (next: Step) => {
    if (next > 1 && !setup.status.configured) {
      toast('Connect to Home Assistant first');
      return;
    }
    show(next);
  };

  return (
    <Page title="Smart home set-up" subtitle="You can come back and change any of this whenever you like." className="sh sh-setup" actions={back}>
      <ol className="sh-steps" aria-label="Set-up steps">
        {STEPS.map((s) => (
          <li key={s.step}>
            <button type="button" className={clsx('sh-step', step === s.step && 'is-current', s.step < step && 'is-done')} aria-current={step === s.step ? 'step' : undefined} onClick={() => go(s.step)}>
              <span className="sh-step__n" aria-hidden>
                {s.step < step ? <Check size={14} strokeWidth={3} /> : s.step}
              </span>
              <span>{s.label}</span>
            </button>
          </li>
        ))}
      </ol>

      {step === 1 && <ConnectStep status={setup.status} onConnected={() => show(2)} />}
      {step === 2 && <ReviewStep setup={setup} />}
      {step === 3 && (
        <div className="sh-setup__cols">
          <div className="sh-stack">
            <PeopleCard setup={setup} />
            <PermissionsCard setup={setup} />
          </div>
          <div className="sh-stack">
            <AppliancesCard setup={setup} />
            <AlertsCard setup={setup} />
            <HistoryCard setup={setup} />
          </div>
        </div>
      )}

      {setup.status.configured && (
        <div className="sh-wizardnav">
          {step > 1 ? (
            <Button icon={<ArrowLeft size={18} />} onClick={() => go((step - 1) as Step)}>
              Back
            </Button>
          ) : (
            <span />
          )}
          {step < 3 ? (
            <Button variant="primary" onClick={() => go((step + 1) as Step)}>
              Next <ArrowRight size={18} aria-hidden />
            </Button>
          ) : (
            <Button
              variant="primary"
              loading={finish.isPending}
              onClick={() =>
                finish.mutate(undefined, {
                  onSuccess: () => {
                    toast(setup.status.setupDone ? 'Saved' : 'The smart home is ready for the family', 'success');
                    navigate('/smarthome');
                  },
                  onError: toastError,
                })
              }
            >
              {setup.status.setupDone ? 'Done' : 'Finish and show the family'}
            </Button>
          )}
        </div>
      )}
    </Page>
  );
}
