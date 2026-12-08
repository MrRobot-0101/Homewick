import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { format, parseISO } from 'date-fns';
import { BellRing, Clock, EyeOff, LocateFixed, MapPin, Pause, Play, Radio, Smartphone, Trash2, Users } from 'lucide-react';
import clsx from 'clsx';
import type { LocationPrefsInput, LocationRecipient, LocationShareWith, LocationSharingState, TravelMode } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap, useMembers } from '../../lib/hooks';
import { Avatar, Button, Chip, Field, LoadingBlock, SegmentedControl, Select, Switch, toast, toastError } from '../../ui';
import {
  DEFAULT_PREFS,
  TRAVEL_MODES,
  hoursText,
  sendLocation,
  timeAgo,
  useFamilyLocations,
  useLocationPrefs,
  useLocationSettings,
  useNow,
  useSaveLocationPrefs,
  useSaveLocationSettings,
} from './data';
import { PositionError, currentPosition, isNativeShell, toLocationUpdate, useDevicePermission, type DevicePermission } from './device';
import { LoadProblem, LocNote } from './parts';
import { PlacesManager } from './PlacesManager';
import { PlaceRemindersManager } from './PlaceRemindersManager';
import './location.css';

/**
 * Everything about location in Settings: the opt-in (with a plain account of
 * what is shared and with whom), who can see you, how you travel, the family's
 * saved places and arrive/leave reminders.
 */
export function LocationSettings() {
  const { isAdmin } = useAuth();
  return (
    <div className="loc-settings">
      <SharingPanel />
      <PlacesManager />
      <PlaceRemindersManager />
      {isAdmin && <RetentionPanel />}
    </div>
  );
}

const AUDIENCE: { value: LocationShareWith; label: string }[] = [
  { value: 'everyone', label: 'Everyone' },
  { value: 'adults', label: 'Grown-ups' },
  { value: 'chosen', label: 'Chosen' },
  { value: 'nobody', label: 'Only me' },
];

const AUDIENCE_WORDS: Record<LocationShareWith, string> = {
  everyone: 'everyone in the family',
  adults: 'the grown-ups',
  chosen: 'the people you chose',
  nobody: 'nobody else',
};

/** The clear "you are sharing" line at the top of the page. */
function SharingBanner({ state, shareWith, recipients, pausedUntil, onResume, busy }: { state: LocationSharingState; shareWith: LocationShareWith; recipients: LocationRecipient[]; pausedUntil: string | null; onResume: () => void; busy: boolean }) {
  if (state === 'off') {
    return (
      <div className="loc-banner loc-banner--off" role="status">
        <EyeOff size={20} aria-hidden />
        <span>
          <strong>You're not sharing your location.</strong> Nobody can see where you are.
        </span>
      </div>
    );
  }
  if (state === 'paused') {
    return (
      <div className="loc-banner loc-banner--paused" role="status">
        <Pause size={20} aria-hidden />
        <span>
          <strong>Sharing is paused{pausedUntil ? ` until ${format(parseISO(pausedUntil), 'EEE d MMM, HH:mm')}` : ''}.</strong> Nothing is sent or shown until then.
        </span>
        <Button size="sm" icon={<Play size={16} />} onClick={onResume} loading={busy}>
          Resume now
        </Button>
      </div>
    );
  }
  const who = recipients.length === 0 ? 'Only you can see it — it is used for your own reminders.' : `Shared with ${AUDIENCE_WORDS[shareWith]} (${recipients.length} ${recipients.length === 1 ? 'person' : 'people'}).`;
  return (
    <div className="loc-banner loc-banner--on" role="status">
      <Radio size={20} aria-hidden />
      <span>
        <strong>You're sharing your location.</strong> {who}
      </span>
    </div>
  );
}

/** Exactly who receives it right now, and how much each person sees. */
function Recipients({ recipients, state, shareWith }: { recipients: LocationRecipient[]; state: LocationSharingState; shareWith: LocationShareWith }) {
  const members = useMemberMap();
  if (shareWith === 'nobody') {
    return (
      <p className="loc-hint">
        <EyeOff size={16} aria-hidden /> Nobody else can see where you are, not even the grown-ups.
      </p>
    );
  }
  if (recipients.length === 0) {
    return <span className="loc-field__hint">{state === 'on' ? 'Nobody else can see where you are yet.' : 'When sharing is on, the people you choose here will see it.'}</span>;
  }
  return (
    <ul className="loc-recipients" aria-label="Who can see where you are">
      {recipients.map((r) => {
        const m = members.get(r.memberId);
        if (!m) return null;
        return (
          <li key={r.memberId} className="loc-recipients__row">
            <Avatar member={m} size={28} />
            <span className="loc-recipients__name">{m.name}</span>
            <span className={clsx('loc-recipients__sees', r.sees === 'map' && 'is-map')}>{r.sees === 'map' ? 'Sees where you are' : 'Sees the place only'}</span>
          </li>
        );
      })}
    </ul>
  );
}

const RETENTION_CHOICES = [1, 3, 6, 12, 24, 48, 72, 168];

/** Admins only: how long any position may be kept. */
function RetentionPanel() {
  const settings = useLocationSettings();
  const save = useSaveLocationSettings();
  const current = settings.data?.retentionHours ?? 24;
  return (
    <section className="loc-block" aria-label="Keeping positions">
      <details className="loc-more">
        <summary>More options: how long positions are kept</summary>
        <div className="loc-more__body">
          {settings.isPending ? (
            <LoadingBlock label="Loading…" />
          ) : settings.isError ? (
            <LoadProblem what="this setting" onRetry={() => settings.refetch()} />
          ) : (
            <Field label="Keep each person's latest position for at most" hint="Older positions are deleted automatically. This applies to everyone in the family.">
              <Select
                value={current}
                disabled={save.isPending}
                onChange={(e) =>
                  save.mutate(
                    { retentionHours: Number(e.target.value) },
                    { onSuccess: (s) => toast(`Positions are now kept for at most ${hoursText(s.retentionHours)}`, 'success'), onError: toastError },
                  )
                }
              >
                {[...new Set([...RETENTION_CHOICES, current])].sort((a, b) => a - b).map((h) => (
                  <option key={h} value={h}>
                    {hoursText(h)}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>
      </details>
    </section>
  );
}

const BLOCKED_HELP = isNativeShell()
  ? "Location is switched off for Homewick on this phone. Open your phone's Settings, find Homewick under Apps, allow Location, then try again."
  : "This browser has been told not to give Homewick your location. Tap the padlock (or site settings) next to the address bar, set Location to Allow, then try again.";

const UNSUPPORTED_HELP =
  "This device can't give Homewick its location. Browsers only allow it over a secure (https) connection — open Homewick on your phone through its https address, or use the Homewick app.";

function SharingPanel() {
  const { me } = useAuth();
  const members = useMembers();
  const qc = useQueryClient();
  const prefsQuery = useLocationPrefs();
  const save = useSaveLocationPrefs();
  const permission = useDevicePermission();
  const family = useFamilyLocations();
  const now = useNow();
  const [busy, setBusy] = useState(false);
  /** Why the last attempt to read this device's position failed, if it did. */
  const [problem, setProblem] = useState<DevicePermission | 'unavailable' | null>(null);

  if (prefsQuery.isPending) return <LoadingBlock label="Loading your location settings…" />;
  if (prefsQuery.isError && !prefsQuery.data) return <LoadProblem what="your location settings" onRetry={() => prefsQuery.refetch()} />;

  const prefs = prefsQuery.data ?? DEFAULT_PREFS;
  const mine = family.data?.find((l) => l.memberId === me?.id) ?? null;
  const blocked = problem === 'denied' || permission === 'denied';
  const unsupported = problem === 'unsupported' || permission === 'unsupported';

  /** Read this device's position (this is what may show the browser's prompt) and send it. */
  const reportOnce = async (): Promise<'sent' | 'denied' | 'unsupported' | 'unavailable'> => {
    try {
      const pos = await currentPosition();
      setProblem(null);
      await sendLocation(toLocationUpdate(pos));
      qc.invalidateQueries({ queryKey: ['locations'] });
      return 'sent';
    } catch (err) {
      if (err instanceof PositionError) {
        setProblem(err.reason);
        return err.reason;
      }
      throw err;
    }
  };

  const turnOn = async () => {
    setBusy(true);
    try {
      // Ask the device first, so the switch only goes on once the browser has agreed.
      let pos: GeolocationPosition | null = null;
      try {
        pos = await currentPosition();
        setProblem(null);
      } catch (err) {
        if (!(err instanceof PositionError)) throw err;
        setProblem(err.reason);
        // In the Android app the native side can still report, so carry on; in a browser, stop here.
        if (err.reason !== 'unavailable' && !isNativeShell()) return;
      }
      await save.mutateAsync({ sharing: true });
      if (pos) {
        await sendLocation(toLocationUpdate(pos));
        qc.invalidateQueries({ queryKey: ['locations'] });
        toast('Location sharing is on', 'success');
      } else {
        toast("Sharing is on — we couldn't find you just now, but we'll keep trying");
      }
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };

  const turnOff = async () => {
    setBusy(true);
    try {
      await save.mutateAsync({ sharing: false });
      setProblem(null);
      toast('Sharing is off and your last location has been deleted', 'success');
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };

  const updateNow = async () => {
    setBusy(true);
    try {
      const result = await reportOnce();
      if (result === 'sent') toast('Location updated', 'success');
      else if (result === 'unavailable') toast("Couldn't find you just now — try again by a window or outside");
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };

  const setPref = (patch: LocationPrefsInput) => save.mutate(patch, { onError: toastError });

  const state = prefs.state ?? (prefs.sharing ? 'on' : 'off');
  const shareWith: LocationShareWith = prefs.shareWith ?? (prefs.visibleToFamily ? 'everyone' : 'nobody');
  const recipients = prefs.recipients ?? [];
  const keptFor = hoursText(prefs.keptForHours ?? 24);
  const others = members.filter((m) => m.id !== me?.id);
  const chosen = prefs.shareWithMemberIds ?? [];

  const pause = (minutes: number) =>
    save.mutate(
      { pauseMinutes: minutes },
      {
        onSuccess: (next) => toast(next.pausedUntil ? `Paused until ${format(parseISO(next.pausedUntil), 'EEE d MMM, HH:mm')} — your last position has been deleted` : 'Sharing again', 'success'),
        onError: toastError,
      },
    );

  const toggleChosen = (id: string) => setPref({ shareWith: 'chosen', shareWithMemberIds: chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id] });

  return (
    <section className="loc-block" aria-label="Location sharing">
      <SharingBanner state={state} shareWith={shareWith} recipients={recipients} pausedUntil={prefs.pausedUntil ?? null} onResume={() => pause(0)} busy={save.isPending} />

      <ul className="loc-facts">
        <li>
          <BellRing size={18} aria-hidden />
          <span>
            Homewick uses where you are for two things: a nudge when it's <strong>time to leave</strong> for something in the calendar, and reminders when you <strong>arrive at or leave</strong> a saved place.
          </span>
        </li>
        <li>
          <MapPin size={18} aria-hidden />
          <span>It's off until you switch it on, and only you can switch it on — nobody else, not even whoever runs Homewick.</span>
        </li>
        <li>
          <Clock size={18} aria-hidden />
          <span>
            Only your latest position is kept — never a trail of where you've been — and for no more than <strong>{keptFor}</strong>.
          </span>
        </li>
        <li>
          <Users size={18} aria-hidden />
          <span>You choose who sees it. Grown-ups you share with see where you are; children only ever see the place, such as “At School”. It never appears in the activity log or search.</span>
        </li>
        <li>
          <Smartphone size={18} aria-hidden />
          <span>Your phone only sends its location while Homewick is open on it.</span>
        </li>
        <li>
          <Trash2 size={18} aria-hidden />
          <span>Switch it off or pause it and your position is deleted straight away.</span>
        </li>
      </ul>

      <div className="loc-controls">
        <Switch
          checked={prefs.sharing}
          disabled={busy}
          onChange={(on) => (on ? turnOn() : turnOff())}
          label="Share my location"
          description={state === 'on' ? 'On — Homewick knows roughly where you are' : state === 'paused' ? 'Paused — nothing is sent or stored' : 'Off — nothing is sent or stored'}
        />

        {!prefs.sharing && blocked && (
          <LocNote tone="warning" title="Location is blocked on this device">
            {BLOCKED_HELP}
          </LocNote>
        )}
        {!prefs.sharing && !blocked && unsupported && (
          <LocNote tone="warning" title="Location isn't available here">
            {UNSUPPORTED_HELP}
          </LocNote>
        )}

        {state === 'on' && (
          <div className="loc-status">
            <div className="loc-status__where">
              <LocateFixed size={18} aria-hidden />
              {mine ? (
                <span>
                  <strong>{mine.label}</strong>
                  <span className="muted"> · {timeAgo(mine.recordedAt, now)}</span>
                </span>
              ) : (
                <span className="muted">{family.isPending ? 'Checking where you were last seen…' : 'No recent position from you yet'}</span>
              )}
            </div>
            {!blocked && !unsupported && (
              <Button size="sm" onClick={updateNow} loading={busy} icon={<LocateFixed size={16} />}>
                {permission === 'granted' ? 'Update now' : 'Use this device'}
              </Button>
            )}
          </div>
        )}

        {state === 'on' && (
          <div className="loc-pause" role="group" aria-label="Pause sharing">
            <span className="loc-field__label">Need a break?</span>
            <div className="loc-pause__buttons">
              <Button size="sm" icon={<Pause size={16} />} onClick={() => pause(60)} disabled={save.isPending}>
                Pause for 1 hour
              </Button>
              <Button size="sm" icon={<Pause size={16} />} onClick={() => pause(8 * 60)} disabled={save.isPending}>
                Pause for 8 hours
              </Button>
            </div>
          </div>
        )}

        {prefs.sharing && blocked && (
          <LocNote tone="warning" title="This device isn't sending your location">
            {BLOCKED_HELP}
          </LocNote>
        )}
        {prefs.sharing && !blocked && unsupported && (
          <LocNote tone="warning" title="This device can't send your location">
            {UNSUPPORTED_HELP}
          </LocNote>
        )}
        {state === 'on' && !blocked && !unsupported && permission === 'prompt' && (
          <LocNote tone="info" icon={<Smartphone size={18} />} title="This device isn't sending your location yet">
            Sharing is on for you, but this device hasn't been allowed to use its location. Tap “Use this device” if you'd like it to report too.
          </LocNote>
        )}
        {prefs.sharing && problem === 'unavailable' && (
          <LocNote tone="info" title="Couldn't find you just now">
            The device didn't come back with a position. It usually works better near a window or outside.
          </LocNote>
        )}

        <div className="loc-field">
          <span className="loc-field__label" id="loc-audience-label">
            Who can see where I am
          </span>
          <div aria-labelledby="loc-audience-label">
            <SegmentedControl<LocationShareWith> options={AUDIENCE} value={shareWith} onChange={(v) => setPref({ shareWith: v })} />
          </div>
          {shareWith === 'chosen' && (
            <div className="loc-chosen" role="group" aria-label="Choose who can see where you are">
              {others.length === 0 ? (
                <span className="loc-field__hint">There's nobody else in the family yet.</span>
              ) : (
                others.map((m) => (
                  <Chip key={m.id} selected={chosen.includes(m.id)} color={m.color} onClick={() => toggleChosen(m.id)} icon={<Avatar member={m} size={22} />}>
                    {m.name}
                  </Chip>
                ))
              )}
            </div>
          )}
          <Recipients recipients={recipients} state={state} shareWith={shareWith} />
        </div>

        <Switch
          checked={prefs.showOnDisplay === true && shareWith === 'everyone'}
          disabled={shareWith !== 'everyone' || save.isPending}
          onChange={(showOnDisplay) => setPref({ showOnDisplay })}
          label="Show “At home” or “Out” on the wall display"
          description={shareWith === 'everyone' ? 'Just those words — never the place or where you are.' : 'Only when everyone can see where you are, as anyone can read the wall display.'}
        />

        <div className="loc-field">
          <span className="loc-field__label" id="loc-travel-label">
            How I usually get about
          </span>
          <div aria-labelledby="loc-travel-label">
            <SegmentedControl<TravelMode> options={TRAVEL_MODES} value={prefs.travelMode} onChange={(travelMode) => setPref({ travelMode })} />
          </div>
          <span className="loc-field__hint">Used to work out journey times and when it's time to leave.</span>
        </div>

        <p className="loc-hint">
          <BellRing size={16} aria-hidden />
          <span>
            Nudges arrive as notifications — you can switch “time to leave” and place reminders on or off in <Link to="/settings/notifications">Notifications</Link>.
          </span>
        </p>
      </div>
    </section>
  );
}
