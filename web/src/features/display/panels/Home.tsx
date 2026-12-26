import { useState } from 'react';
import { DoorOpen, House, Lightbulb, LightbulbOff, WashingMachine } from 'lucide-react';
import clsx from 'clsx';
import { useQueryClient } from '@tanstack/react-query';
import type { SmartCommandResult, SmartLight, SmartScene } from '@homewick/shared';
import type { SmartHomeSummary } from '@homewick/shared';
import { api } from '../../../lib/api';
import { toast, toastError } from '../../../ui';
import { useSettings } from '../../../lib/hooks';
import { useStepUp } from '../../auth/StepUpDialog';
import { followCommand } from '../../smarthome/api';
import { useDisplaySmartControls } from '../data';
import '../../smarthome/display.css';
import { pathId } from '../../../lib/apiPath';

function listOf(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Something to show only once Home Assistant is connected and set up (the server sends an empty headline until then). */
export const hasSmartHome = (s: SmartHomeSummary | null | undefined): s is SmartHomeSummary => !!s && typeof s.headline === 'string' && s.headline.length > 0;

/** At most this many buttons fit on the strip. */
const MAX_CONTROLS = 4;

/**
 * The lights and light-only scenes a grown-up chose for this display (nothing until they do).
 * A light switches straight away; a scene asks for a family member's PIN first. A slow device shows
 * "Confirmation pending" and then whether it worked — never "done" before Homewick has seen it.
 */
function HomeControls() {
  const qc = useQueryClient();
  const stepUp = useStepUp();
  // On a look-only screen even a light needs someone's PIN.
  const lookOnly = useSettings()?.display.lookOnly === true;
  const [busy, setBusy] = useState<string | null>(null);
  const q = useDisplaySmartControls();
  const view = q.data;
  const lights = (view?.lights ?? []).filter((l) => l.canControl === true).slice(0, MAX_CONTROLS);
  const scenes = (view?.scenes ?? []).filter((s) => s.canControl === true).slice(0, MAX_CONTROLS - lights.length);
  if (!view || (!lights.length && !scenes.length)) return stepUp.dialog;
  const offline = !view.status.connected;

  const done = async (result: SmartCommandResult | undefined, label: string, quiet: boolean) => {
    if (!result) return;
    if (result.outcome === 'pending' || result.confirmed === false) await followCommand(result, label);
    else if (!quiet) toast(`${label}: done.`, 'success');
  };
  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(null);
      void qc.invalidateQueries({ queryKey: ['smarthome'] });
    }
  };
  const toggle = (l: SmartLight) =>
    run(l.id, async () => {
      const url = `/api/smarthome/lights/${pathId(l.id)}`;
      const change = { on: !l.on };
      const r = lookOnly ? await stepUp.run({ title: `Turn ${change.on ? 'on' : 'off'} “${l.name}”` }, (c) => c.post<SmartCommandResult>(url, change)) : await api.post<SmartCommandResult>(url, change);
      await done(r, l.name, true);
    });
  const activate = (s: SmartScene) =>
    run(s.id, async () => {
      const url = `/api/smarthome/scenes/${pathId(s.id)}/activate`;
      const r = s.needsPin ? await stepUp.run({ title: `Turn on “${s.name}”`, adultsOnly: s.grownUpsOnly, memberIds: s.pinMemberIds }, (c) => c.post<SmartCommandResult>(url)) : await api.post<SmartCommandResult>(url);
      await done(r, s.name, false);
    });

  return (
    <div className="wd-home__controls">
      {lights.map((l) => {
        const pending = l.confirmation === 'pending';
        return (
          <button
            key={l.id}
            type="button"
            className={clsx('wd-home__control', l.on && 'is-on')}
            aria-pressed={l.on}
            disabled={offline || !l.available || pending || busy === l.id}
            onClick={() => void toggle(l)}
          >
            {l.on ? <Lightbulb aria-hidden /> : <LightbulbOff aria-hidden />}
            <span>{l.name}</span>
            {pending && <span className="wd-home__note">Confirmation pending</span>}
            {!l.available && <span className="wd-home__note">Not responding</span>}
          </button>
        );
      })}
      {scenes.map((s) => (
        <button key={s.id} type="button" className="wd-home__control" disabled={offline || busy === s.id || s.confirmation === 'pending'} onClick={() => void activate(s)}>
          <span aria-hidden>{s.icon}</span>
          <span>{s.name}</span>
          {s.confirmation === 'pending' && <span className="wd-home__note">Confirmation pending</span>}
        </button>
      ))}
      {stepUp.dialog}
    </div>
  );
}

/**
 * The smart home at a glance, as a slim strip: the one-line headline, the heating, anything left open
 * and a finished washing machine. The server decides what a wall display may see; any lights or
 * scenes a grown-up allowed for this display appear as buttons on the right.
 */
export function HomePanel({ summary }: { summary: SmartHomeSummary }) {
  const appliances = Array.isArray(summary.appliances) ? summary.appliances : [];
  const open = Array.isArray(summary.open) ? summary.open : [];
  const finished = appliances.filter((a) => a.state === 'finished');
  const alert = finished.length > 0 || open.length > 0;
  const details = [summary.heating, !summary.connected ? 'Not hearing from the house just now' : null].filter(Boolean) as string[];

  return (
    <section className={clsx('wd-strip wd-home', alert && 'is-alert')} aria-label="At home">
      <span className="wd-strip__icon">
        <House aria-hidden />
      </span>
      <div className="wd-strip__text">
        <p className="wd-strip__kicker">At home</p>
        <p className="wd-strip__title">{summary.headline}</p>
        {details.map((d) => (
          <p className="wd-strip__sub" key={d}>
            <span>{d}</span>
          </p>
        ))}
        {/* The headline already names a single open door or window. */}
        {open.length > 1 && (
          <p className="wd-strip__sub wd-home__open">
            <DoorOpen aria-hidden />
            <span>Open: {listOf(open)}</span>
          </p>
        )}
        {finished.map((a) => (
          <p className="wd-strip__sub wd-home__done" key={a.id}>
            {a.icon ? <span aria-hidden>{a.icon}</span> : <WashingMachine aria-hidden />}
            <span>{a.name} has finished</span>
          </p>
        ))}
      </div>
      {/* Nothing was chosen for this display: do not ask for buttons. (A server from before `controls` does not say.) */}
      {summary.controls !== false && <HomeControls />}
    </section>
  );
}
