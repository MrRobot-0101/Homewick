import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CalendarPlus, Clock, MapPin } from 'lucide-react';
import type { ID, LocalEvent } from '@hearth/shared';
import { useCategories, useMembers, useTimeFormatter } from '../../../lib/hooks';
import { Button, Field, MemberPicker, Modal, Select, Switch } from '../../../ui';
import { showActionToast } from '../actionToast';
import { pickCategory } from '../drafts';
import { shortDay } from '../format';
import { useAddToCalendar } from './data';
import { LOCAL_CATEGORY_LABEL, localDays, localTimes, mainCategory } from './format';

/**
 * Confirm before a discovered event goes on the household calendar (never automatic). The copy keeps the
 * event's title, times, venue, price and links; Hearth remembers the link so the card shows "On calendar".
 */
export function AddLocalSheet({ event, onClose }: { event: LocalEvent | null; onClose: () => void }) {
  if (!event) return null;
  return <Sheet key={event.id} event={event} onClose={onClose} />;
}

function Sheet({ event: e, onClose }: { event: LocalEvent; onClose: () => void }) {
  const navigate = useNavigate();
  const members = useMembers();
  const categories = useCategories();
  const fmt = useTimeFormatter();
  const add = useAddToCalendar();
  const [memberIds, setMemberIds] = useState<ID[]>([]);
  const [categoryChoice, setCategoryChoice] = useState<string | null>(null);
  const suggested = useMemo(() => pickCategory(categories, [LOCAL_CATEGORY_LABEL[mainCategory(e)], 'Family', 'Social', 'Outing', 'Event']), [categories, e]);
  const categoryId = categoryChoice ?? suggested ?? '';
  const [allDay, setAllDay] = useState(e.allDay);
  const time = localTimes(e, fmt);

  const save = () =>
    add.mutate(
      { id: e.id, input: { memberIds, categoryId: categoryId || null, allDay } },
      {
        onSuccess: () => {
          onClose();
          showActionToast({
            message: `Added to the calendar for ${shortDay(e.startDate).replace(/^(Today|Tomorrow)$/, (w) => w.toLowerCase())}`,
            actionLabel: 'View',
            onAction: () => navigate(`/calendar?date=${e.startDate}`),
            duration: 6000,
          });
        },
      },
    );

  return (
    <Modal
      open
      onClose={onClose}
      title="Add to the family calendar"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={add.isPending} icon={<CalendarPlus size={18} />} onClick={save}>
            Add to calendar
          </Button>
        </>
      }
    >
      <div className="dsc-sheet">
        <p className="lev-sheet__title">{e.title}</p>
        <p className="dsc-sheet__where muted">
          <Clock size={16} aria-hidden="true" />
          <span>{[localDays(e, ''), time].filter(Boolean).join(' · ')}</span>
        </p>
        {(e.venue || e.town) && (
          <p className="dsc-sheet__where muted">
            <MapPin size={16} aria-hidden="true" />
            <span>{[e.venue, e.town].filter(Boolean).join(', ')}</span>
          </p>
        )}
        {!e.allDay && <Switch checked={allDay} onChange={setAllDay} label="Put it in as all day" description="Handy for a show you might go to on any night of its run." />}

        {members.length > 1 && (
          <div className="h-field" role="group" aria-label="Who's going">
            <span className="h-field__label">Who's going</span>
            <MemberPicker multiple value={memberIds} onChange={setMemberIds} />
            <span className="h-field__hint">{memberIds.length === 0 ? 'Nobody picked — it goes in for the whole family.' : 'Tap again to remove someone.'}</span>
          </div>
        )}

        {categories.length > 0 && (
          <Field label="Category">
            <Select value={categoryId} onChange={(ev) => setCategoryChoice(ev.target.value)}>
              <option value="">No category</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.icon} {c.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <p className="muted lev-sheet__note">Nothing is booked. Tickets are bought on the event's own website.</p>
      </div>
    </Modal>
  );
}
