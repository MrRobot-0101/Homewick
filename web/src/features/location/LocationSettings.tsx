import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { format, parseISO } from 'date-fns';
import { BellRing, EyeOff, LocateFixed, Pause, Play, Radio, Smartphone } from 'lucide-react';
import clsx from 'clsx';
import type { LocationPrefsInput, LocationRecipient, LocationShareWith, LocationSharingState, LocationUpdate, MemberLocation, TravelMode } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap, useMembers } from '../../lib/hooks';
import { sameSession } from '../../lib/sessionOwner';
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
  useChildSharing,
  useNow,
  useSaveLocationPrefs,
  useSaveLocationSettings,
  useSetChildSharing,
} from './data';
import { MAX_ACCURACY_M, PositionError, currentPosition, isNativeShell, toLocationUpdate, useDevicePermission, type DevicePermission } from './device';
import { LoadProblem, LocNote } from './parts';
import { PlacesManager } from './PlacesManager';
import { PlaceRemindersManager } from './PlaceRemindersManager';
import { isRefusal } from '../../lib/api';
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
      {isAdmin && <ChildrenPanel />}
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
          <strong>Off.</strong> Nobody can see where you are.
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
  const who = recipients.length === 0 ? 'Only you can see it.' : `Shared with ${AUDIENCE_WORDS[shareWith]} (${recipients.length} ${recipients.length === 1 ? 'person' : 'people'}).`;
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
    return <span className="loc-field__hint">Nobody else can see where you are.</span>;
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

/** Admins only: a child's sharing is off until an admin turns it on here. The child can always turn it off. */
function ChildrenPanel() {
  const children = useChildSharing();
  const set = useSetChildSharing();
  if (!children.data?.length) return null;
  return (
    <section className="loc-block" aria-label="Children's location sharing">
      <h2 className="loc-field__label">Children</h2>
      <p className="loc-field__hint">
        Off unless you turn it on. They are told when you do, they see the sharing sign, and they can turn it off themselves. Their phone still asks before it
        sends anything. To begin with only the grown-ups receive it.
      </p>
      <div className="loc-controls">
        {children.data.map((c) => (
          <Switch
            key={c.memberId}
            checked={c.sharing}
            disabled={set.isPending || (c.ownSay && !c.sharing)}
            onChange={(sharing) =>
              set.mutate(
                { memberId: c.memberId, sharing },
                { onSuccess: () => toast(sharing ? `Location sharing is on for ${c.name}` : `Location sharing is off for ${c.name}. Last position deleted`, 'success'), onError: toastError },
              )
            }
            label={`${c.name} shares their location`}
            description={c.state === 'paused' ? 'Paused by them for now' : c.sharing ? 'On' : c.ownSay ? 'Off. Only they can turn it on' : 'Off: nothing is sent or stored'}
          />
        ))}
      </div>
    </section>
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
          ) : !settings.data || isRefusal(settings.error) ? (
            <LoadProblem what="this setting" onRetry={() => settings.refetch()} />
          ) : (
            <Field label="Keep each person's latest position for at most" hint="Applies to everyone.">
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
  ? "Allow Location for Homewick in your phone's Settings."
  : "Allow Location in this browser's site settings.";

const ROUGH_POSITION = 'Your device only knows roughly where you are, so this was not saved. Turn on precise location and try again.';
const NOT_SAVED = 'Your position was not saved. Try again in a moment.';

const UNSUPPORTED_HELP =
  "Needs an https address.";

/**
 * Whether the position the server answered with is the one just sent. Otherwise it kept an earlier answer: a later
 * one, or the one shown before. A time ahead of the server's own is brought back to it, so it may be a little earlier.
 */
function wasKept(sent: LocationUpdate, stored: MemberLocation | null, shownBefore: string | undefined): boolean {
  if (!stored) return false;
  if (stored.latitude !== sent.latitude || stored.longitude !== sent.longitude) return false;
  const at = Date.parse(stored.recordedAt);
  const sentAt = Date.parse(sent.recordedAt ?? stored.recordedAt);
  return at === sentAt || (at < sentAt && stored.recordedAt !== shownBefore);
}

export function SharingPanel() {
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

  /** Send a position, saying whether it was kept. */
  const send = async (pos: GeolocationPosition): Promise<'sent' | 'rough' | 'not-saved'> => {
    if (pos.coords.accuracy > MAX_ACCURACY_M) return 'rough';
    const update = toLocationUpdate(pos);
    const stored = await sendLocation({ ...update, forMember: me?.id });
    qc.invalidateQueries({ queryKey: ['locations'] });
    return wasKept(update, stored, mine?.recordedAt) ? 'sent' : 'not-saved';
  };

  /** Read this device's position (this is what may show the browser's prompt) and send it. */
  const reportOnce = async (): Promise<'sent' | 'rough' | 'not-saved' | 'denied' | 'unsupported' | 'unavailable' | 'signed-out'> => {
    // The wait for the device (or for an answer to its question) can outlast the person who tapped.
    const still = sameSession();
    try {
      const pos = await currentPosition();
      if (!still()) return 'signed-out';
      setProblem(null);
      return await send(pos);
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
    const still = sameSession();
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
      if (!still()) return;
      await save.mutateAsync({ sharing: true, forMember: me?.id });
      if (!still()) return;
      if (pos) {
        const result = await send(pos);
        if (result === 'sent') toast('Location sharing is on', 'success');
        else toast(`Sharing is on. ${result === 'rough' ? ROUGH_POSITION : NOT_SAVED}`);
      } else {
        toast("Sharing is on. Couldn't find you yet.");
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
      await save.mutateAsync({ sharing: false, forMember: me?.id });
      setProblem(null);
      toast('Sharing off. Last location deleted', 'success');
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
      else if (result === 'rough') toast(ROUGH_POSITION);
      else if (result === 'not-saved') toast(NOT_SAVED);
      else if (result === 'unavailable') toast("Couldn't find you just now");
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };

  const setPref = (patch: LocationPrefsInput) => save.mutate({ ...patch, forMember: me?.id }, { onError: toastError });

  const state = prefs.state ?? (prefs.sharing ? 'on' : 'off');
  const shareWith: LocationShareWith = prefs.shareWith ?? (prefs.visibleToFamily ? 'everyone' : 'nobody');
  const recipients = prefs.recipients ?? [];
  const others = members.filter((m) => m.id !== me?.id);
  const chosen = prefs.shareWithMemberIds ?? [];

  const pause = (minutes: number) =>
    save.mutate(
      { pauseMinutes: minutes, forMember: me?.id },
      {
        onSuccess: (next) => toast(next.pausedUntil ? `Paused until ${format(parseISO(next.pausedUntil), 'EEE d MMM, HH:mm')}. Last position deleted` : 'Sharing again', 'success'),
        onError: toastError,
      },
    );

  // Only the one tapped is sent, so a tap never brings back someone taken off a moment ago.
  const toggleChosen = (id: string) => setPref({ shareWith: 'chosen', chosen: { id, on: !chosen.includes(id) } });

  return (
    <section className="loc-block" aria-label="Location sharing">
      <SharingBanner state={state} shareWith={shareWith} recipients={recipients} pausedUntil={prefs.pausedUntil ?? null} onResume={() => pause(0)} busy={save.isPending} />


      <div className="loc-controls">
        <Switch
          checked={prefs.sharing}
          disabled={busy || !!prefs.needsParent}
          onChange={(on) => (on ? turnOn() : turnOff())}
          label="Share my location"
          description={state === 'on' ? 'Sending roughly where you are' : 'Nothing is sent or stored'}
        />

        {prefs.needsParent && (
          <LocNote title="A parent or guardian can turn this on for you">
            If they do, you will be told, and you can turn it off again here.
          </LocNote>
        )}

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
            Tap “Use this device” to report from it.
          </LocNote>
        )}
        {prefs.sharing && problem === 'unavailable' && (
          <LocNote tone="info" title="Couldn't find you just now">
            Try near a window or outside.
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
          description={shareWith === 'everyone' ? 'Never the place itself.' : 'Needs sharing with everyone.'}
        />

        <div className="loc-field">
          <span className="loc-field__label" id="loc-travel-label">
            How I usually get about
          </span>
          <div aria-labelledby="loc-travel-label">
            <SegmentedControl<TravelMode> options={TRAVEL_MODES} value={prefs.travelMode} onChange={(travelMode) => setPref({ travelMode })} />
          </div>
        </div>

        <p className="loc-hint">
          <BellRing size={16} aria-hidden />
          <span>
            Switch these nudges on or off in <Link to="/settings/notifications">Notifications</Link>.
          </span>
        </p>
      </div>
    </section>
  );
}
