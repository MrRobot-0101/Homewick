import { useEffect, useMemo, useState } from 'react';
import clsx from 'clsx';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { BatteryCharging, CircleAlert, CircleHelp, Droplets, Flame, Lightbulb, LightbulbOff, Lock, LockOpen, Power, Rocket, Settings2, ShieldCheck, Sun, UtilityPole, Zap } from 'lucide-react';
import { labelInName } from '@homewick/shared';
import type { ID, SmartAppliance, SmartHeatingZone, SmartHomeCan, SmartHomeView, SmartHotWater, SmartLight, SmartOpening, SmartRoom, SmartScene, SmartConfirmation } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { isPlusRequired } from '../../lib/licence';
import { useMemberMap, useTimeFormatter } from '../../lib/hooks';
import { Avatar, Button, Card, EmptyState, LoadingBlock, Modal, Page, Switch, confirmDialog } from '../../ui';
import { useActivateScene, useAllOff, useHeatingCommand, useHotWaterCommand, useLightCommand, useNotTheirs, usePresencePref, useReleaseMatch, useSmartHome } from './api';
import { Pill, Section, Slider, Sparkline, Stepper, agoText, degrees, formatPower, kwh, listOf, pounds, powerText } from './parts';
import { SimulatedTag } from '../demo';

/* ───────────── Shared bits ───────────── */

/** What Homewick knows about the last command sent to a device, as a small label. */
function ConfirmationPill({ value }: { value: SmartConfirmation | null | undefined }) {
  if (!value || value === 'confirmed') return null;
  if (value === 'pending') return <Pill tone="info">Confirmation pending</Pill>;
  if (value === 'unsuccessful') return <Pill tone="danger">Didn’t work</Pill>;
  return <Pill tone="warning">Couldn’t confirm</Pill>;
}

/** "Last updated 3 hours ago" for a reading Home Assistant has not refreshed for a while. */
function staleText(stale: boolean | undefined, at: string | null | undefined): string | null {
  if (!stale) return null;
  const ago = agoText(at ?? null);
  return ago && ago !== 'just now' ? `Last updated ${ago} ago` : 'Not updated for a while';
}

/* ───────────── At home now ───────────── */

export function PresenceSection({ view }: { view: SmartHomeView }) {
  const members = useMemberMap();
  const pref = usePresencePref();
  const release = useReleaseMatch();
  const answer = useNotTheirs();
  const nameOf = (id: ID) => members.get(id)?.name ?? 'someone';
  const questions = view.matchQuestions ?? [];
  const notTheirs = async (q: NonNullable<SmartHomeView['matchQuestions']>[number]) => {
    const ok = await confirmDialog({
      title: q.own ? 'Not yours?' : 'Not theirs?',
      body: `${nameOf(q.memberId)} will be able to show the family whether “${q.name}” is home. Only say yes if it is ${nameOf(q.memberId)}’s phone.`,
      confirmLabel: q.own ? 'It isn’t mine' : 'It isn’t theirs',
    });
    if (ok) answer.mutate(q.id);
  };
  const notMe = async () => {
    const ok = await confirmDialog({ title: 'Not you?', body: 'Home Assistant will no longer be matched to you, and the other grown-ups are told. An admin can match it again in the Smart home set-up.', confirmLabel: 'This isn’t me' });
    if (ok) release.mutate();
  };
  if (!view.presence.length && !view.me && !questions.length) return null;
  const home = view.presence.filter((p) => p.home === true);
  // "Nobody" only when it is known that each of them is out.
  const allOut = view.presence.every((p) => p.home === false);
  const headline = !view.presence.length ? '' : home.length === view.presence.length ? 'Everyone is home' : allOut ? 'Nobody is home' : !home.length ? 'Not sure who is home' : `${listOf(home.map((p) => p.name))} ${home.length === 1 ? 'is' : 'are'} home`;
  return (
    <Section title="At home now" id="sh-presence">
      <Card className="sh-card">
        {view.presence.length > 0 && (
          <>
            <p className="sh-lead">{headline}</p>
            <ul className="sh-people">
              {view.presence.map((p) => {
                const member = p.memberId ? members.get(p.memberId) : null;
                return (
                  <li key={p.id} className={clsx('sh-person', p.home === true && 'is-home')}>
                    <Avatar member={member ?? { name: p.name, color: 'var(--text-3)', avatar: '🙂' }} size={40} ring={p.home === true} />
                    <span className="sh-person__text">
                      <strong>{member?.name ?? p.name}</strong>
                      <span className="muted">{p.home === true ? 'Home' : p.home === false ? (p.place ? `Out · ${p.place}` : 'Out') : 'Not sure'}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {view.me && (
          <div className="sh-divided">
            <Switch
              checked={view.me.presenceShown}
              onChange={(show) => pref.mutate(show)}
              label="Show whether I’m home"
              description={
                view.me.presenceShown
                  ? 'Grown-ups can see if you’re in, or the name of the place you’re at.'
                  : 'Hidden from everyone. Turn on to let grown-ups see if you’re in, or the name of the place you’re at (such as School or Work).'
              }
            />
            {view.canReleaseMatch && (
              <Button size="sm" variant="ghost" onClick={() => void notMe()}>
                This isn’t me
              </Button>
            )}
          </div>
        )}
        {questions.map((q) => (
          <div key={q.id} className="sh-divided">
            <p className="muted">
              “{q.name}” in Home Assistant is matched to {nameOf(q.memberId)} now, and was matched to {q.own ? 'you' : listOf(q.earlier.map(nameOf))} before.
            </p>
            <Button size="sm" variant="ghost" onClick={() => void notTheirs(q)}>
              {q.own ? 'It isn’t mine' : 'It isn’t theirs'}
            </Button>
          </div>
        ))}
      </Card>
    </Section>
  );
}

/* ───────────── Energy now ───────────── */

function EnergySection({ view }: { view: SmartHomeView }) {
  const fmt = useTimeFormatter();
  const e = view.energy;
  if (!e) return null;
  const power = e.powerNow === null ? null : formatPower(e.powerNow);
  const partial = e.electricityToday?.since ?? e.gasToday?.since ?? null;
  return (
    <Section title="Energy now" id="sh-energy">
      <Card className="sh-card sh-energy">
        <div className="sh-energy__now">
          <span className="sh-tile__icon sh-tile__icon--accent" aria-hidden>
            <Zap size={22} />
          </span>
          <div>
            <p className="sh-hero tabular">
              {power ? (
                <>
                  {power.value}
                  <span className="sh-hero__unit">{power.unit}</span>
                </>
              ) : (
                '–'
              )}
            </p>
            <p className="muted">{e.comparison ?? 'No live reading at the moment.'}</p>
            {staleText(e.stale, e.powerAt) && <Pill tone="warning">{staleText(e.stale, e.powerAt)}</Pill>}
          </div>
        </div>
        {e.powerNow !== null && <Sparkline points={e.spark} label="Electricity, last few hours" formatTime={fmt} />}
        <dl className="sh-stats">
          {e.electricityToday && (
            <div>
              <dt>Electricity {e.electricityToday.since ? `since ${fmt(e.electricityToday.since)}` : 'today'}</dt>
              <dd className="tabular">
                {kwh(e.electricityToday.kwh)}
                {e.electricityToday.cost !== null && <span className="muted"> · {pounds(e.electricityToday.cost)}</span>}
              </dd>
            </div>
          )}
          {e.gasToday && (
            <div>
              <dt>Gas {e.gasToday.since ? `since ${fmt(e.gasToday.since)}` : 'today'}</dt>
              <dd className="tabular">
                {kwh(e.gasToday.kwh)}
                {e.gasToday.cost !== null && <span className="muted"> · {pounds(e.gasToday.cost)}</span>}
              </dd>
            </div>
          )}
          {e.costToday !== null && (
            <div>
              <dt>Cost so far today</dt>
              <dd className="tabular">{pounds(e.costToday)}</dd>
            </div>
          )}
        </dl>
        {(e.costToday !== null || partial) && (
          <p className="sh-note muted">
            {e.costToday !== null && (e.costSource === 'tariff' ? 'Excludes standing charge.' : 'Cost as Home Assistant reports it.')}
            {partial && ' Today’s figures started part-way through the day.'}
          </p>
        )}
      </Card>
    </Section>
  );
}

/* ───────────── Solar and battery ───────────── */

function SolarSection({ view }: { view: SmartHomeView }) {
  const fmt = useTimeFormatter();
  const s = view.solar;
  if (!s) return null;
  return (
    <Section title="Solar and battery" id="sh-solar">
      <Card className="sh-card">
        <p className="sh-lead">{s.summary}</p>
        <dl className="sh-stats sh-stats--tiles">
          {s.solarNow !== null && (
            <div>
              <dt>
                <Sun size={16} aria-hidden /> Solar now
              </dt>
              <dd className="tabular">{powerText(s.solarNow)}</dd>
              {s.solarToday !== null && <dd className="sh-stats__note muted tabular">{kwh(s.solarToday)} today</dd>}
            </div>
          )}
          {(s.batteryLevel !== null || s.batteryState) && (
            <div>
              <dt>
                <BatteryCharging size={16} aria-hidden /> Battery
              </dt>
              <dd className="tabular">{s.batteryLevel !== null ? `${s.batteryLevel}%` : '–'}</dd>
              {s.batteryLevel !== null && (
                <dd className="sh-stats__note" aria-hidden>
                  <span className="sh-meter">
                    <span style={{ width: `${s.batteryLevel}%` }} />
                  </span>
                </dd>
              )}
              {s.batteryState && (
                <dd className="sh-stats__note muted tabular">
                  {s.batteryState === 'charging' ? 'Charging' : s.batteryState === 'discharging' ? 'Powering the house' : 'Resting'}
                  {s.batteryState !== 'idle' && s.batteryPower !== null ? ` · ${powerText(s.batteryPower)}` : ''}
                </dd>
              )}
            </div>
          )}
          {s.grid && (
            <div>
              <dt>
                <UtilityPole size={16} aria-hidden /> Grid
              </dt>
              <dd className="tabular">{s.grid.direction === 'idle' ? '0 W' : powerText(s.grid.watts)}</dd>
              <dd className="sh-stats__note muted">{s.grid.direction === 'import' ? 'Coming in' : s.grid.direction === 'export' ? 'Going out' : 'Nothing coming in or going out'}</dd>
            </div>
          )}
        </dl>
        {s.solarNow !== null && s.spark.length >= 2 && <Sparkline points={s.spark} label="Solar, last few hours" formatTime={fmt} tone="sun" />}
      </Card>
    </Section>
  );
}

/* ───────────── Lights ───────────── */

function LightRow({ light, canControl, offline }: { light: SmartLight; canControl: boolean; offline?: boolean }) {
  const command = useLightCommand();
  const locked = !canControl || !light.available || !!offline || light.confirmation === 'pending';
  return (
    <li className={clsx('sh-light', light.on && 'is-on', !light.available && 'is-off-air')}>
      <div className="sh-light__top">
        <span className="sh-light__icon" aria-hidden>
          {light.kind === 'switch' ? <Power size={18} /> : light.on ? <Lightbulb size={18} /> : <LightbulbOff size={18} />}
        </span>
        <Switch
          checked={light.on}
          disabled={locked}
          onChange={(on) => command.mutate({ id: light.id, command: { on } })}
          label={light.name}
          description={!light.available ? 'Not responding' : light.on ? (light.brightness !== null ? `On · ${light.brightness}%` : 'On') : 'Off'}
        />
      </div>
      {light.confirmation && light.confirmation !== 'confirmed' && (
        <div className="sh-light__confirm">
          <ConfirmationPill value={light.confirmation} />
        </div>
      )}
      {light.dimmable && light.on && light.available && (
        <Slider value={light.brightness ?? 100} label={`${light.name} brightness`} disabled={locked} onCommit={(brightness) => command.mutate({ id: light.id, command: { brightness } })} />
      )}
      {light.colourTemp && light.on && light.available && canControl && !offline && (
        <Slider
          className="sh-slider--warmth"
          value={light.colourTemp.kelvin ?? Math.round((light.colourTemp.min + light.colourTemp.max) / 2)}
          min={light.colourTemp.min}
          max={light.colourTemp.max}
          step={50}
          label={`${light.name}: warm to cool white`}
          onCommit={(colourTemp) => command.mutate({ id: light.id, command: { colourTemp } })}
        />
      )}
      {light.colourTemp && light.on && light.available && canControl && !offline && (
        <span className="sh-slider__ends muted" aria-hidden>
          <span>Warm</span>
          <span>Cool</span>
        </span>
      )}
    </li>
  );
}

/**
 * Whether this viewer may change this light. The server says so per device (children and wall
 * displays only get what a grown-up chose for them); older servers only sent the household groups.
 */
const mayControl = (light: SmartLight, can: SmartHomeCan) => light.canControl ?? (light.kind === 'switch' ? can.plugs : can.lights);
const mayRun = (scene: SmartScene, can: SmartHomeCan) => scene.canControl ?? (scene.grownUpsOnly ? can.scripts : can.scenes);

function SceneButtons({ scenes, can, offline }: { scenes: SmartScene[]; can: SmartHomeCan; offline?: boolean }) {
  const activate = useActivateScene();
  if (!scenes.length) return null;
  return (
    <ul className="sh-scenes">
      {scenes.map((s) => (
        <li key={s.id}>
          <button
            type="button"
            className="sh-scene"
            disabled={!mayRun(s, can) || !!offline || activate.isPending || s.confirmation === 'pending'}
            title={s.grownUpsOnly ? 'Grown-ups only: this changes more than lights' : undefined}
            onClick={() => activate.mutate({ scene: s })}
          >
            <span className="sh-scene__icon" aria-hidden>
              {s.icon}
            </span>
            <span>{s.name}</span>
            {s.confirmation === 'pending' && <span className="sh-scene__note muted">Confirmation pending</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

function LightsSection({ view, onRoom }: { view: SmartHomeView; onRoom: (id: ID) => void }) {
  const { isAdult } = useAuth();
  const allOff = useAllOff();
  const offline = !view.status.connected;
  const lights = view.lights;
  if (!lights.length && !view.scenes.length) return null;
  // "All off" only switches off lights this person may change (a child's or display's own list).
  const offable = (l: SmartLight) => l.kind === 'light' && l.on && mayControl(l, view.can);
  const onCount = lights.filter(offable).length;
  const roomName = new Map(view.rooms.map((r) => [r.id, r]));
  const groups = new Map<string, SmartLight[]>();
  for (const l of lights) {
    const key = l.roomId && roomName.has(l.roomId) ? l.roomId : '';
    groups.set(key, [...(groups.get(key) ?? []), l]);
  }
  const ordered = [...view.rooms.map((r) => r.id).filter((id) => groups.has(id)), ...(groups.has('') ? [''] : [])];
  return (
    <Section
      title="Lights and scenes"
      id="sh-lights"
      action={
        view.can.lights && lights.some((l) => l.kind === 'light') ? (
          <Button size="sm" icon={<LightbulbOff size={16} />} disabled={!onCount || offline} onClick={() => allOff.mutate({ roomId: null })}>
            All off
          </Button>
        ) : undefined
      }
    >
      <SceneButtons scenes={view.scenes} can={view.can} offline={offline} />
      {lights.length > 0 && !lights.some((l) => mayControl(l, view.can)) && <p className="sh-note muted">{isAdult ? 'View only.' : 'View only. Ask a grown-up.'}</p>}
      <div className="sh-lightgroups">
        {ordered.map((roomId) => {
          const room = roomId ? roomName.get(roomId) : null;
          const list = groups.get(roomId)!;
          const roomOn = list.filter(offable).length;
          return (
            <Card key={roomId || 'other'} className="sh-card sh-lightgroup">
              <div className="sh-lightgroup__head">
                {room ? (
                  <button type="button" className="sh-lightgroup__name" onClick={() => onRoom(room.id)}>
                    <span aria-hidden>{room.icon}</span> {room.name}
                  </button>
                ) : (
                  <span className="sh-lightgroup__name">Around the house</span>
                )}
                {view.can.lights && room && roomOn > 0 && (
                  <Button size="sm" variant="ghost" disabled={offline} onClick={() => allOff.mutate({ roomId: room.id })}>
                    All off
                  </Button>
                )}
              </div>
              <ul className="sh-lights">
                {list.map((l) => (
                  <LightRow key={l.id} light={l} canControl={mayControl(l, view.can)} offline={offline} />
                ))}
              </ul>
            </Card>
          );
        })}
      </div>
    </Section>
  );
}

/* ───────────── Heating ───────────── */

function ZoneCard({ zone, canControl, compact, offline }: { zone: SmartHeatingZone; canControl: boolean; compact?: boolean; offline?: boolean }) {
  const command = useHeatingCommand();
  const fmt = useTimeFormatter();
  const locked = !canControl || !zone.available || !!offline || zone.confirmation === 'pending';
  const old = staleText(zone.stale, zone.updatedAt);
  const send = (c: Parameters<typeof command.mutate>[0]['command']) => command.mutate({ id: zone.id, command: c });
  const status = !zone.available ? 'Not responding' : !zone.on ? 'Off' : zone.boost.active ? `Boosting${zone.boost.until ? ` until ${fmt(zone.boost.until)}` : ''}` : zone.heatingNow ? 'Heating' : zone.mode === 'auto' ? 'On its schedule' : 'Up to temperature';
  return (
    <Card className={clsx('sh-card sh-zone', zone.on && zone.heatingNow && 'is-heating', compact && 'sh-zone--compact')}>
      <div className="sh-zone__head">
        <div className="sh-zone__title">
          <strong>{zone.name}</strong>
          <Pill tone={!zone.available ? 'warning' : zone.on && (zone.heatingNow || zone.boost.active) ? 'accent' : 'quiet'}>
            {zone.on && zone.heatingNow && <Flame size={12} aria-hidden />} {status}
          </Pill>
          <ConfirmationPill value={zone.confirmation} />
        </div>
        <p className="sh-zone__now tabular">
          {zone.current !== null ? degrees(zone.current) : '–'}
          <span className="muted"> now</span>
        </p>
      </div>
      {(old || zone.safeRange) && (
        <p className="sh-note muted">
          {[old, zone.safeRange ? `Family’s safe range: ${degrees(zone.safeRange.min)} to ${degrees(zone.safeRange.max)}` : null].filter(Boolean).join(' · ')}
        </p>
      )}
      <div className="sh-zone__controls">
        <Stepper value={zone.on ? zone.target : null} min={zone.min} max={zone.max} step={zone.step} disabled={locked || !zone.on} label={`${zone.name} target`} onChange={(target) => send({ target })} />
        <div className="sh-zone__buttons">
          <Button size="sm" variant={zone.on ? 'secondary' : 'primary'} icon={<Power size={16} />} disabled={locked} onClick={() => send({ on: !zone.on })}>
            {zone.on ? 'Turn off' : 'Turn on'}
          </Button>
          {zone.boost.available && zone.on && (zone.boost.active || !zone.boost.blocked) && (
            <Button size="sm" variant={zone.boost.active ? 'primary' : 'secondary'} icon={<Rocket size={16} />} disabled={locked} onClick={() => send({ boost: !zone.boost.active })}>
              {zone.boost.active ? 'Stop boost' : 'Boost for an hour'}
            </Button>
          )}
          {zone.on && zone.modes.includes('auto') && zone.modes.includes('heat') && (
            <Button size="sm" variant="ghost" disabled={locked} onClick={() => send({ mode: zone.mode === 'auto' ? 'heat' : 'auto' })}>
              {zone.mode === 'auto' ? 'Hold this temperature' : 'Back to schedule'}
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}

function HotWaterCard({ water, canControl, offline }: { water: SmartHotWater; canControl: boolean; offline?: boolean }) {
  const command = useHotWaterCommand();
  return (
    <Card className="sh-card sh-row">
      <span className="sh-tile__icon sh-tile__icon--info" aria-hidden>
        <Droplets size={20} />
      </span>
      <div className="sh-row__main">
        <Switch
          checked={water.on}
          disabled={!canControl || !water.available || !!offline || water.confirmation === 'pending'}
          onChange={(on) => command.mutate({ id: water.id, on })}
          label={water.name}
          description={!water.available ? 'Not responding' : `${water.on ? 'On' : 'Off'}${water.current !== null ? ` · ${degrees(water.current)} in the tank` : ''}`}
        />
      </div>
      <ConfirmationPill value={water.confirmation} />
    </Card>
  );
}

function HeatingSection({ view }: { view: SmartHomeView }) {
  if (!view.heating.length && !view.hotWater.length) return null;
  return (
    <Section title="Heating" id="sh-heating">
      {![...view.heating, ...view.hotWater].some((z) => z.canControl ?? view.can.heating) && <p className="sh-note muted">View only.</p>}
      <div className="sh-zones">
        {view.heating.map((z) => (
          <ZoneCard key={z.id} zone={z} canControl={z.canControl ?? view.can.heating} offline={!view.status.connected} />
        ))}
      </div>
      {view.hotWater.map((w) => (
        <HotWaterCard key={w.id} water={w} canControl={w.canControl ?? view.can.heating} offline={!view.status.connected} />
      ))}
    </Section>
  );
}

/* ───────────── Rooms ───────────── */

function RoomTile({ room, silentLight, onOpen }: { room: SmartRoom; silentLight: boolean; onOpen: () => void }) {
  const bits: string[] = [];
  if (room.lightsTotal) bits.push(room.lightsOn ? `${room.lightsOn} ${room.lightsOn === 1 ? 'light' : 'lights'} on` : silentLight ? 'A light is not responding' : 'Lights off');
  if (room.humidity !== null) bits.push(`${room.humidity}% humidity`);
  const old = staleText(room.stale, room.readingAt);
  const temp = room.temperature !== null ? degrees(room.temperature) : '';
  const openText = room.open.length === 0 ? null : room.open.length === 1 ? `${room.open[0]} open` : `${room.open.length} things open`;
  // The name follows the tile's text in order, then says what pressing it does.
  return (
    <button
      type="button"
      className={clsx('sh-room', room.lightsOn > 0 && 'is-lit')}
      onClick={onOpen}
      aria-haspopup="dialog"
      aria-label={labelInName([temp, room.name, bits.join(' · '), old, openText], 'show the room')}
    >
      <span className="sh-room__top">
        <span className="sh-room__icon" aria-hidden>
          {room.icon}
        </span>{' '}
        <span className="sh-room__temp tabular">{temp}</span>
      </span>{' '}
      <strong className="sh-room__name">{room.name}</strong>{' '}
      <span className="sh-room__meta muted">{bits.join(' · ') || ' '}</span>{' '}
      {old && <span className="sh-room__meta sh-stale">{old}</span>}{' '}
      {openText && <Pill tone="warning">{openText}</Pill>}
    </button>
  );
}

function RoomSheet({ view, roomId, onClose }: { view: SmartHomeView; roomId: ID | null; onClose: () => void }) {
  const allOff = useAllOff();
  const room = view.rooms.find((r) => r.id === roomId);
  if (!room) return null;
  const lights = view.lights.filter((l) => l.roomId === room.id);
  const zones = view.heating.filter((z) => z.roomId === room.id);
  const water = view.hotWater.filter((w) => w.roomId === room.id);
  const scenes = view.scenes.filter((s) => s.roomId === room.id);
  const openings = view.openings.filter((o) => o.roomId === room.id);
  const facts = [room.temperature !== null ? `${degrees(room.temperature)}` : null, room.humidity !== null ? `${room.humidity}% humidity` : null].filter(Boolean);
  const old = staleText(room.stale, room.readingAt);
  const offline = !view.status.connected;
  const nothing = !lights.length && !zones.length && !water.length && !scenes.length && !openings.length;
  return (
    <Modal
      open
      onClose={onClose}
      title={
        <>
          <span aria-hidden>{room.icon}</span> {room.name}
        </>
      }
    >
      {facts.length > 0 && <p className="sh-lead tabular">{facts.join(' · ')}</p>}
      {old && <p className="sh-note sh-stale">{old}</p>}
      {nothing && <p className="muted">Nothing to control here.</p>}
      {scenes.length > 0 && <SceneButtons scenes={scenes} can={view.can} offline={offline} />}
      {zones.map((z) => (
        <ZoneCard key={z.id} zone={z} canControl={z.canControl ?? view.can.heating} offline={offline} compact />
      ))}
      {water.map((w) => (
        <HotWaterCard key={w.id} water={w} canControl={w.canControl ?? view.can.heating} offline={offline} />
      ))}
      {lights.length > 0 && (
        <div className="sh-sheetblock">
          <div className="sh-lightgroup__head">
            <span className="sh-lightgroup__name">Lights</span>
            {view.can.lights && lights.some((l) => l.kind === 'light' && l.on && mayControl(l, view.can)) && (
              <Button size="sm" variant="ghost" disabled={offline} onClick={() => allOff.mutate({ roomId: room.id })}>
                All off
              </Button>
            )}
          </div>
          <ul className="sh-lights">
            {lights.map((l) => (
              <LightRow key={l.id} light={l} canControl={mayControl(l, view.can)} offline={offline} />
            ))}
          </ul>
        </div>
      )}
      {openings.length > 0 && (
        <ul className="sh-openings sh-openings--plain">
          {openings.map((o) => (
            <OpeningRow key={o.id} opening={o} />
          ))}
        </ul>
      )}
    </Modal>
  );
}

export function RoomsSection({ view, onRoom }: { view: SmartHomeView; onRoom: (id: ID) => void }) {
  if (!view.rooms.length) return null;
  return (
    <Section title="Rooms" id="sh-rooms">
      <div className="sh-rooms">
        {view.rooms.map((r) => (
          <RoomTile key={r.id} room={r} silentLight={view.lights.some((l) => l.roomId === r.id && l.kind === 'light' && !l.available)} onOpen={() => onRoom(r.id)} />
        ))}
      </div>
    </Section>
  );
}

/* ───────────── Appliances ───────────── */

function ApplianceRow({ appliance }: { appliance: SmartAppliance }) {
  const fmt = useTimeFormatter();
  const text =
    appliance.state === 'running'
      ? `Running${appliance.startedAt ? ` since ${fmt(appliance.startedAt)}` : ''}`
      : appliance.state === 'finished'
        ? `Finished${appliance.finishedAt ? ` at ${fmt(appliance.finishedAt)}` : ''}`
        : appliance.state === 'unknown'
          ? 'No signal'
          : 'Not running';
  return (
    <li className={clsx('sh-appliance', `sh-appliance--${appliance.state}`)}>
      <span className="sh-appliance__icon" aria-hidden>
        {appliance.icon}
      </span>
      <span className="sh-appliance__text">
        <strong>{appliance.name}</strong>
        <span className="muted tabular">
          {text}
          {appliance.state === 'running' && appliance.powerNow !== null ? ` · ${powerText(appliance.powerNow)}` : ''}
        </span>
      </span>
      {appliance.state === 'running' && <Pill tone="info">Running</Pill>}
      {appliance.state === 'finished' && <Pill tone="good">Finished</Pill>}
    </li>
  );
}

function AppliancesSection({ view }: { view: SmartHomeView }) {
  if (!view.appliances.length) return null;
  return (
    <Section title="Appliances" id="sh-appliances">
      <Card className="sh-card" padded={false}>
        <ul className="sh-appliances">
          {view.appliances.map((a) => (
            <ApplianceRow key={a.id} appliance={a} />
          ))}
        </ul>
      </Card>
    </Section>
  );
}

/* ───────────── Doors and windows ───────────── */

const OPENING_ICON: Record<SmartOpening['kind'], string> = { door: '🚪', window: '🪟', garage: '🚗', lock: '🔒', alarm: '🛡️' };

function OpeningRow({ opening }: { opening: SmartOpening }) {
  const since = opening.open ? agoText(opening.since) : null;
  return (
    <li className={clsx('sh-opening', opening.open && 'is-open', !opening.available && 'is-off-air')}>
      <span className="sh-opening__icon" aria-hidden>
        {opening.kind !== 'lock' ? OPENING_ICON[opening.kind] : !opening.available ? <CircleHelp size={18} /> : opening.open ? <LockOpen size={18} /> : <Lock size={18} />}
      </span>
      <span className="sh-opening__name">{opening.name}</span>
      <span className="sh-opening__state">
        {since && since !== 'just now' && <span className="muted tabular">{since}</span>}
        <Pill tone={!opening.available ? 'quiet' : opening.open ? 'warning' : 'good'}>{opening.stateText}</Pill>
      </span>
    </li>
  );
}

export function OpeningsSection({ view }: { view: SmartHomeView }) {
  if (!view.openings.length) return null;
  const countable = view.openings.filter((o) => o.kind !== 'alarm');
  const open = countable.filter((o) => o.open);
  // No signal is not the same as shut.
  const silent = countable.filter((o) => !o.available);
  const openWords = !open.length ? null : open.length === 1 ? `${open[0].name} is ${open[0].kind === 'lock' ? 'unlocked' : 'open'}.` : `${open.length} things are open: ${listOf(open.map((o) => o.name))}.`;
  const silentWords = silent.length ? `No signal from ${listOf(silent.map((o) => o.name))}.` : null;
  const summary = !countable.length ? null : openWords || silentWords ? [openWords ?? 'Nothing is open that Homewick can see.', silentWords].filter(Boolean).join(' ') : 'Everything is closed.';
  return (
    <Section title="Doors and windows" id="sh-openings">
      <Card className="sh-card" padded={false}>
        {summary && (
          <p className={clsx('sh-openings__summary', open.length > 0 && 'is-open')}>
            {(open.length > 0 || silent.length > 0) && <CircleAlert size={18} aria-hidden />} {summary}
          </p>
        )}
        <ul className="sh-openings">
          {view.openings.map((o) => (
            <OpeningRow key={o.id} opening={o} />
          ))}
        </ul>
      </Card>
    </Section>
  );
}

/* ───────────── The page ───────────── */

export function Dashboard() {
  const { isAdmin, isAdult } = useAuth();
  const navigate = useNavigate();
  const q = useSmartHome();
  const [params, setParams] = useSearchParams();
  const [roomId, setRoomIdState] = useState<ID | null>(() => params.get('room'));
  const view = q.data;

  // A search result opens its room: /smarthome?room=<id>.
  const roomParam = params.get('room');
  useEffect(() => {
    if (roomParam) setRoomIdState(roomParam);
  }, [roomParam]);
  const setRoomId = (id: ID | null) => {
    setRoomIdState(id);
    if (!id && params.has('room')) {
      const next = new URLSearchParams(params);
      next.delete('room');
      setParams(next, { replace: true });
    }
  };

  const setupButton = useMemo(
    () =>
      isAdult ? (
        <div className="sh-actions">
          <Button icon={<ShieldCheck size={18} />} onClick={() => navigate('/smarthome/access')}>
            Who can use what
          </Button>
          {isAdmin && (
            <Button icon={<Settings2 size={18} />} onClick={() => navigate('/smarthome/setup')}>
              Set-up
            </Button>
          )}
        </div>
      ) : undefined,
    [isAdmin, isAdult, navigate],
  );

  if (!view) {
    return (
      <Page title="Smart home" className="sh">
        {q.isError && isPlusRequired(q.error) ? (
          <EmptyState icon="🔒" title="Part of Homewick Plus" body="Lights, heating and energy from Home Assistant." />
        ) : q.isError ? (
          <EmptyState icon="🔌" title="Could not load the smart home" body="Homewick could not be reached just now." action={<Button onClick={() => q.refetch()}>Try again</Button>} />
        ) : (
          <LoadingBlock />
        )}
      </Page>
    );
  }

  const { status } = view;
  if (!status.configured) {
    return (
      <Page title="Smart home" className="sh">
        <EmptyState
          icon="🏡"
          title={isAdmin ? 'Connect your Home Assistant' : 'Not connected yet'}
          body={
            isAdmin
              ? 'See and control lights, heating and energy.'
              : 'Ask a family admin to connect Home Assistant.'
          }
          action={
            isAdmin ? (
              <Button variant="primary" onClick={() => navigate('/smarthome/setup')}>
                Get started
              </Button>
            ) : undefined
          }
        />
      </Page>
    );
  }
  if (!status.setupDone) {
    return (
      <Page title="Smart home" className="sh" actions={setupButton}>
        <EmptyState
          icon="🧰"
          title={isAdmin ? 'Nearly there' : 'Being set up'}
          body={isAdmin ? 'Review what was found.' : 'Check back soon.'}
          action={
            isAdmin ? (
              <Button variant="primary" onClick={() => navigate('/smarthome/setup')}>
                Review what Homewick found
              </Button>
            ) : undefined
          }
        />
      </Page>
    );
  }

  const empty = !view.presence.length && !view.energy && !view.rooms.length && !view.heating.length && !view.lights.length && !view.scenes.length && !view.appliances.length && !view.openings.length && !view.solar;
  return (
    <Page
      title="Smart home"
      subtitle={status.houseName || status.simulated ? <>{status.houseName}{status.simulated && <SimulatedTag label="Simulated Home Assistant" />}</> : undefined}
      className="sh"
      actions={setupButton}
    >
      {status.problem && (
        <p className="sh-banner" role="status">
          <CircleAlert size={18} aria-hidden />
          <span>
            {status.problem}
            {status.state === 'unreachable' && ' Showing last known state.'}
          </span>
        </p>
      )}
      {!status.problem && status.connected && !status.live && <p className="sh-note muted">Changes may take a little while to show.</p>}
      {empty && (
        <EmptyState
          icon="🕯️"
          title="Nothing chosen yet"
          body={isAdmin ? 'Pick what to show in set-up.' : 'Nothing to show yet.'}
          action={isAdmin ? <Button onClick={() => navigate('/smarthome/setup')}>Open set-up</Button> : undefined}
        />
      )}
      <div className="sh-columns">
        <div className="sh-column">
          <PresenceSection view={view} />
          <EnergySection view={view} />
          <SolarSection view={view} />
          <AppliancesSection view={view} />
          <OpeningsSection view={view} />
        </div>
        <div className="sh-column">
          <RoomsSection view={view} onRoom={setRoomId} />
          <HeatingSection view={view} />
          <LightsSection view={view} onRoom={setRoomId} />
        </div>
      </div>
      <RoomSheet view={view} roomId={roomId} onClose={() => setRoomId(null)} />
    </Page>
  );
}
