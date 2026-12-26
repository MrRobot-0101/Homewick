import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { format } from 'date-fns';
import { AlignLeft, Bell, Bike, Cake, CalendarClock, Car, Footprints, Images, MapPin, Pencil, PoundSterling, Repeat, Rss, Tag, TrainFront, Trash2, UserRound, Users } from 'lucide-react';
import { mayDeleteEvent, type EventPlace, type TravelMode } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { useCategories, useMemberMap, useSettings } from '../../lib/hooks';
import { Avatar, Button, Chip, EmptyState, LoadingBlock, Modal, toastError } from '../../ui';
import { safeHref } from '../../lib/safeLink';
import { pathId } from '../../lib/apiPath';
import { useAlbums } from '../photos/data';
import { CostSplitView } from '../costs/CostSplitView';
import { bookingWithPaid } from '../costs/costModel';
import { poundsShort, toPence } from '../costs/split';
import { useGuestMap } from '../guests/data';
import { useMapStatus } from '../places/data';
import { LazyPlaceMap } from '../places/LazyPlaceMap';
import { directionsLinks, locationFor } from '../places/links';
import { isTempId, useEventMutations, useFeedName, useTravelEstimate, type Scope } from './data';
import { describeWhen, joinList, parseDay, relativeDay, type Occ, type TimeFormatter } from './dates';
import { reminderLabel } from './editorModel';
import { useModuleEnabled } from '../../shell/areas';
import { useModalFocus } from './hooks';
import { eventColor } from './parts';
import { describeRRule } from './recurrence';

const TRAVEL: Record<TravelMode, { icon: typeof Car; noun: string }> = {
  drive: { icon: Car, noun: 'drive' },
  walk: { icon: Footprints, noun: 'walk' },
  cycle: { icon: Bike, noun: 'cycle' },
  transit: { icon: TrainFront, noun: 'by public transport' },
};

function duration(minutes: number): string {
  const m = Math.max(1, Math.round(minutes));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} hr ${rest} min` : `${h} hr`;
}

function DetailRow({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <div className="cal-detail__row">
      <span className="cal-detail__icon" title={label} aria-hidden="true">
        {icon}
      </span>
      <div className="cal-detail__content">
        <span className="sr-only">{label}: </span>
        {children}
      </div>
    </div>
  );
}

/**
 * The button to an event's photo album, only for someone who can see that album: a private album is never
 * mentioned to anyone else. Without the albums list (offline, say) the album page decides.
 */
export function AlbumRow({ albumId, onOpen }: { albumId: string; onOpen: (path: string) => void }) {
  const albums = useAlbums();
  if (!(albums.isError && !albums.data) && !albums.data?.some((a) => a.id === albumId)) return null;
  return (
    <DetailRow icon={<Images size={20} />} label="Photos">
      <Button size="sm" onClick={() => onOpen(`/photos/${pathId(albumId)}`)}>
        Open the photo album
      </Button>
    </DetailRow>
  );
}

/**
 * Where it is. The words can change after a spot was picked on the map (typed over, or changed in Google Calendar):
 * they then lead, and the spot is shown as the one saved earlier.
 */
export function WhereRow({ location, place, mapStatus, children }: { location: string; place: EventPlace | null; mapStatus: ReturnType<typeof useMapStatus>; children?: ReactNode }) {
  const same = (a: string) => a.trim().toLowerCase() === location.trim().toLowerCase();
  const words = location.trim() && !(place && (same(locationFor(place)) || same(place.name) || same(place.address))) ? location : null;
  return (
    <DetailRow icon={<MapPin size={20} />} label="Where">
      {words && (
        <p className={place ? 'cal-detail__strong' : undefined}>
          <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(words)}`} target="_blank" rel="noopener noreferrer">
            {words}
          </a>
        </p>
      )}
      {place && (
        <>
          {words ? <p className="muted">Spot saved on the map: {place.name}</p> : <p className="cal-detail__strong">{place.name}</p>}
          {place.address && <p className="muted">{place.address}</p>}
          {mapStatus?.tiles && (
            <div className="place-detail">
              <LazyPlaceMap pin={{ lat: place.lat, lon: place.lon }} status={mapStatus} className="place-map--small" label={`Map showing ${place.name}`} unavailableNote="The address above and the directions below still work." />
            </div>
          )}
          <p className="place-directions">
            <span className="muted">{words ? 'Directions to the saved spot:' : 'Directions:'}</span>
            {directionsLinks(place.lat, place.lon).map((l) => (
              <a key={l.label} href={safeHref(l.href)} target="_blank" rel="noopener noreferrer">
                {l.label}
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            ))}
          </p>
        </>
      )}
      {children}
    </DetailRow>
  );
}

/** Where a birthday on the calendar comes from, in words a child can follow. */
function birthdayNote(name: string | undefined, grownUp: boolean): string {
  const whose = name ? `${name}’s birthday` : 'a birthday';
  return grownUp ? `From ${whose} in Settings → Family.` : `From ${whose}.`;
}

/**
 * The sheet's buttons. An event from elsewhere is read-only, and someone who may not change this one (a child, on the
 * grown-ups' plans) is offered neither Edit nor Delete: the server says the same.
 */
export function DetailsFooter({ mayChange, pending, onClose, onEdit, onDelete }: { mayChange: boolean; pending: boolean; onClose: () => void; onEdit: () => void; onDelete: () => void }) {
  if (!mayChange) return <Button onClick={onClose}>Close</Button>;
  return (
    <>
      <Button variant="ghost" className="cal-detail__delete" icon={<Trash2 size={18} />} onClick={onDelete} disabled={pending}>
        Delete
      </Button>
      <Button variant="primary" icon={<Pencil size={18} />} onClick={onEdit} disabled={pending}>
        Edit
      </Button>
    </>
  );
}

interface EventDetailsProps {
  open: boolean;
  occ: Occ | null;
  loading: boolean;
  fmt: TimeFormatter;
  today: Date;
  todayKey: string;
  onClose: () => void;
  onEdit: (occ: Occ) => void;
  onDelete: (occ: Occ) => void;
}

/** The event sheet: everything about one occurrence, with Edit / Delete for events made in Homewick. */
export function EventDetails({ open, occ, loading, fmt, today, todayKey, onClose, onEdit, onDelete }: EventDetailsProps) {
  useModalFocus(open);
  const navigate = useNavigate();
  const photosOn = useModuleEnabled()('photos');
  const settings = useSettings();
  const categories = useCategories();
  const memberMap = useMemberMap();
  const guestMap = useGuestMap();
  const { role, me, isAdult } = useAuth();
  const { update } = useEventMutations(me?.id ?? null);
  const mapStatus = useMapStatus(Boolean(open && occ?.place));
  const feedName = useFeedName(open && occ?.source === 'feed' ? occ.feedId : null);
  const upcoming = Boolean(occ && occ.e.getTime() > Date.now());
  const travel = useTravelEstimate(occ?.id ?? null, occ?.occurrenceStart ?? null, Boolean(open && occ && occ.location && occ.source !== 'birthday' && !isTempId(occ.id) && upcoming));

  if (!open) return null;

  if (!occ) {
    return (
      <Modal open onClose={onClose} title={loading ? 'Event' : 'Event not found'} size="sm">
        {loading ? <LoadingBlock /> : <EmptyState icon={<CalendarClock size={36} />} title="This event has gone" action={<Button onClick={onClose}>Close</Button>} />}
      </Modal>
    );
  }

  const when = describeWhen(occ, fmt, today);
  const relative = relativeDay(occ.startDay, todayKey);
  const recurrence = occ.source === 'birthday' ? 'Every year' : describeRRule(occ.rrule, occ.allDay ? parseDay(occ.start) : new Date(occ.start));
  const category = occ.categoryId ? categories.find((c) => c.id === occ.categoryId) : undefined;
  const people = occ.memberIds.map((id) => memberMap.get(id)).filter((m): m is NonNullable<typeof m> => Boolean(m));
  const guests = (occ.guestIds ?? []).map((id) => guestMap.get(id)).filter((g): g is NonNullable<typeof g> => Boolean(g));
  const creator = occ.createdBy ? memberMap.get(occ.createdBy) : undefined;
  const readOnly = occ.source !== 'local';
  // Children can change and delete only their own events or ones they are on.
  const mayChange = !readOnly && role !== null && mayDeleteEvent(occ, { role, memberId: me?.id ?? null });
  const pending = isTempId(occ.id);
  const imperial = settings?.units === 'imperial';
  const TravelIcon = travel ? TRAVEL[travel.mode]?.icon ?? Car : Car;

  const footer = <DetailsFooter mayChange={mayChange} pending={pending} onClose={onClose} onEdit={() => onEdit(occ)} onDelete={() => onDelete(occ)} />;

  return (
    <Modal
      open
      onClose={onClose}
      title={
        <span className="cal-detail__title" style={eventColor(occ.color)}>
          <span className="cal-detail__swatch" aria-hidden="true" />
          <span>{occ.title || 'Untitled event'}</span>
        </span>
      }
      footer={footer}
    >
      <div className="cal-detail">
        <DetailRow icon={<CalendarClock size={20} />} label="When">
          <p className="cal-detail__strong">
            {relative && <span className="cal-detail__rel">{relative} · </span>}
            {when.date}
          </p>
          {when.time && <p className="muted">{when.time}</p>}
        </DetailRow>

        {recurrence && (
          <DetailRow icon={<Repeat size={20} />} label="Repeats">
            <p>{recurrence}</p>
          </DetailRow>
        )}

        {(occ.place || occ.location) && (
          <WhereRow location={occ.location} place={occ.place} mapStatus={mapStatus}>
            {travel && travel.minutes !== null && (
              <p className="cal-detail__travel muted">
                <TravelIcon size={15} aria-hidden="true" />
                <span>
                  About {duration(travel.minutes)} {TRAVEL[travel.mode]?.noun ?? 'away'}
                  {travel.distanceKm !== null && ` (${imperial ? `${(travel.distanceKm * 0.621371).toFixed(travel.distanceKm < 16 ? 1 : 0)} miles` : `${travel.distanceKm.toFixed(travel.distanceKm < 10 ? 1 : 0)} km`})`}
                  {travel.leaveAt && ` — leave by ${fmt(travel.leaveAt)}`}
                </span>
              </p>
            )}
          </WhereRow>
        )}

        <DetailRow icon={<Users size={20} />} label="Who">
          {people.length ? (
            <div className="cal-detail__people">
              {people.map((m) => (
                <span key={m.id} className="cal-detail__person">
                  <Avatar member={m} size={28} />
                  {m.name}
                </span>
              ))}
            </div>
          ) : (
            <span className="cal-detail__person">
              <Avatar member={null} size={28} />
              Everyone
            </span>
          )}
        </DetailRow>

        {guests.length > 0 && (
          <DetailRow icon={<UserRound size={20} />} label="Guests">
            <div className="cal-detail__people">
              {guests.map((g) => (
                <span key={g.id} className="cal-detail__person">
                  {g.name}
                </span>
              ))}
            </div>
          </DetailRow>
        )}

        {isAdult && occ.booking && (
          <DetailRow icon={<PoundSterling size={20} />} label="Group booking">
            <p className="cal-detail__strong">{poundsShort(toPence(occ.booking.total))} in total</p>
            <CostSplitView
              split={occ.booking}
              total={occ.booking.total}
              bookedByName={occ.booking.bookedBy ? memberMap.get(occ.booking.bookedBy)?.name : null}
              busy={update.isPending || pending}
              onTogglePaid={
                readOnly || pending
                  ? undefined
                  : (index, paid) => {
                      const booking = occ.booking && bookingWithPaid(occ.booking, index, paid);
                      if (booking) update.mutate({ occ, scope: 'all', input: { booking } }, { onError: toastError });
                    }
              }
            />
          </DetailRow>
        )}

        {category && (
          <DetailRow icon={<Tag size={20} />} label="Category">
            <Chip color={category.color}>
              <span aria-hidden="true">{category.icon}</span> {category.name}
            </Chip>
          </DetailRow>
        )}

        {occ.description && (
          <DetailRow icon={<AlignLeft size={20} />} label="Notes">
            <p className="cal-detail__notes">{occ.description}</p>
          </DetailRow>
        )}

        {occ.reminders.length > 0 && (
          <DetailRow icon={<Bell size={20} />} label="Reminders">
            <p>{joinList([...occ.reminders].sort((a, b) => a - b).map((r, i) => (i === 0 ? reminderLabel(r, occ.allDay, fmt) : reminderLabel(r, occ.allDay, fmt).toLowerCase())))}</p>
          </DetailRow>
        )}

        {occ.albumId && photosOn && <AlbumRow albumId={occ.albumId} onOpen={navigate} />}

        {occ.source === 'feed' && (
          <p className="cal-detail__source">
            <Rss size={16} aria-hidden="true" />
            <span>
              From {feedName ? <strong>{feedName}</strong> : 'a subscribed calendar'}. Read-only here.
            </span>
          </p>
        )}
        {occ.source === 'birthday' && (
          <p className="cal-detail__source">
            <Cake size={16} aria-hidden="true" />
            <span>{birthdayNote(people[0]?.name, role === 'admin' || role === 'adult')}</span>
          </p>
        )}
        {occ.source === 'local' && creator && (
          <p className="cal-detail__foot muted">
            Added by {creator.name}
            {occ.createdAt && ` on ${format(new Date(occ.createdAt), 'd MMM yyyy')}`}
          </p>
        )}
      </div>
    </Modal>
  );
}

/* ───────── "Which events?" for repeating series ───────── */

interface ScopeDialogProps {
  open: boolean;
  action: 'edit' | 'delete';
  occ: Occ | null;
  today: Date;
  onPick: (scope: Scope) => void;
  onClose: () => void;
}

export function ScopeDialog({ open, action, occ, today, onPick, onClose }: ScopeDialogProps) {
  useModalFocus(open);
  if (!open || !occ) return null;
  const first = occ.occurrenceStart === occ.start;
  const day = format(parseDay(occ.startDay), parseDay(occ.startDay).getFullYear() === today.getFullYear() ? 'EEE d MMM' : 'EEE d MMM yyyy');
  const verb = action === 'edit' ? 'Change' : 'Delete';
  const options: { scope: Scope; title: string; body: string }[] = [
    { scope: 'one', title: 'Just this one', body: `${verb} only ${day}` },
    ...(first ? [] : [{ scope: 'following' as const, title: 'This and following', body: `${verb} ${day} and every one after it` }]),
    { scope: 'all', title: 'All events', body: `${verb} the whole series` },
  ];
  return (
    <Modal open onClose={onClose} title={action === 'edit' ? 'Edit repeating event' : 'Delete repeating event'} size="sm" footer={<Button variant="ghost" onClick={onClose}>Cancel</Button>}>
      <div className="cal-scope" role="group" aria-label="Which events">
        {options.map((o) => (
          <button key={o.scope} type="button" className={action === 'delete' ? 'cal-scope__option is-danger' : 'cal-scope__option'} onClick={() => onPick(o.scope)}>
            <strong>{o.title}</strong>
            <span className="muted">{o.body}</span>
          </button>
        ))}
      </div>
    </Modal>
  );
}
