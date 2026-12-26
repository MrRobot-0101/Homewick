import { useCallback, useState } from 'react';
import { BellRing, Pencil, Plus, Repeat, Trash2 } from 'lucide-react';
import type { ID, Member, Place, PlaceReminder, PlaceReminderInput } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap, useMembers } from '../../lib/hooks';
import { Button, Chip, EmptyState, Field, IconButton, LoadingBlock, Modal, SegmentedControl, Select, Switch, TextInput, confirmDialog, toast, toastError } from '../../ui';
import {
  timeAgo,
  useCreatePlaceReminder,
  useDeletePlaceReminder,
  useListsForReminders,
  useNow,
  usePlaceReminders,
  usePlaces,
  useUpdatePlaceReminder,
} from './data';
import { LoadProblem } from './parts';
import { PlusButton, PlusNotice } from '../../lib/licence';

/** Value used in the "who" picker for "whoever gets there first". */
const ANYONE = '__anyone__';

/** "When Sam arrives at 🏫 School" / "When anyone leaves 🏠 Home" / "When I arrive at …". */
function whenSentence(r: Pick<PlaceReminder, 'memberId' | 'trigger'>, place: Place | undefined, who: Member | undefined, meId: ID | undefined): string {
  const where = place ? `${place.icon} ${place.name}` : 'a place that has gone';
  if (r.memberId === null) return `When anyone ${r.trigger === 'arrive' ? 'arrives at' : 'leaves'} ${where}`;
  if (r.memberId === meId) return `When I ${r.trigger === 'arrive' ? 'arrive at' : 'leave'} ${where}`;
  return `When ${who?.name ?? 'someone'} ${r.trigger === 'arrive' ? 'arrives at' : 'leaves'} ${where}`;
}

/** A one-off that has gone off and switched itself off. */
const usedUp = (r: PlaceReminder): boolean => !r.repeat && !r.active && r.lastFiredAt !== null;

/** Arrive/leave reminders: members manage their own, grown-ups manage anyone's. */
export function PlaceRemindersManager() {
  const { me, isAdult } = useAuth();
  const reminders = usePlaceReminders();
  const places = usePlaces();
  const lists = useListsForReminders();
  const members = useMemberMap();
  const update = useUpdatePlaceReminder();
  const remove = useDeletePlaceReminder();
  const now = useNow(60_000);
  const [editing, setEditing] = useState<PlaceReminder | 'new' | null>(null);
  // Stable identity: the modal re-focuses itself whenever its onClose changes.
  const closeEditor = useCallback(() => setEditing(null), []);

  const placeMap = new Map((places.data ?? []).map((p) => [p.id, p]));
  const listMap = new Map((lists.data ?? []).map((l) => [l.id, l]));
  const hasPlaces = Boolean(places.data?.length);
  const canManage = (r: PlaceReminder) => isAdult || (r.memberId !== null && r.memberId === me?.id);

  const onDelete = async (r: PlaceReminder) => {
    const ok = await confirmDialog({ title: 'Delete this reminder?', body: `“${r.text}”`, confirmLabel: 'Delete', danger: true });
    if (ok) remove.mutate(r.id, { onError: toastError });
  };

  return (
    <section className="loc-block" aria-label="Place reminders">
      <PlusNotice feature="location.reminders" compact />
      <header className="loc-block__head">
        <div className="loc-block__titles">
          <h2>Place reminders</h2>
        </div>
        {hasPlaces && (
          <PlusButton feature="location.reminders" size="sm" icon={<Plus size={16} />} onClick={() => setEditing('new')}>
            Add reminder
          </PlusButton>
        )}
      </header>

      {reminders.isPending || places.isPending ? (
        <LoadingBlock label="Loading reminders…" />
      ) : reminders.isError && !reminders.data ? (
        <LoadProblem what="the place reminders" onRetry={() => reminders.refetch()} />
      ) : !reminders.data?.length ? (
        <EmptyState
          icon={<BellRing size={28} />}
          title="No place reminders yet"
          body={hasPlaces ? 'Only for people sharing their location.' : 'Add a saved place first.'}
          action={
            hasPlaces ? (
              <PlusButton feature="location.reminders" variant="primary" icon={<Plus size={16} />} onClick={() => setEditing('new')}>
                Add a reminder
              </PlusButton>
            ) : undefined
          }
        />
      ) : (
        <ul className="loc-list">
          {reminders.data.map((r) => {
            const list = r.listId ? listMap.get(r.listId) : undefined;
            const sentence = whenSentence(r, placeMap.get(r.placeId), r.memberId ? members.get(r.memberId) : undefined, me?.id);
            const done = usedUp(r);
            const manageable = canManage(r);
            return (
              <li key={r.id} className={`loc-reminder${r.active ? '' : ' is-off'}`}>
                {manageable ? (
                  <Switch checked={r.active} onChange={(active) => update.mutate({ id: r.id, patch: { active } }, { onError: toastError })} label={r.text} description={sentence} />
                ) : (
                  <div className="loc-row__text">
                    <span className="loc-row__title">{r.text}</span>
                    <span className="loc-row__sub">{sentence}</span>
                  </div>
                )}
                <div className="loc-reminder__foot">
                  <span className="loc-reminder__chips">
                    <Chip icon={r.repeat ? <Repeat size={13} /> : undefined}>{r.repeat ? 'Every time' : 'Once'}</Chip>
                    {list && (
                      <Chip>
                        Opens {list.icon} {list.name}
                      </Chip>
                    )}
                    {r.lastFiredAt && <Chip>{done ? `Done ${timeAgo(r.lastFiredAt, now)}` : `Last sent ${timeAgo(r.lastFiredAt, now)}`}</Chip>}
                  </span>
                  {manageable && (
                    <div className="loc-row__actions">
                      <IconButton label={`Edit reminder: ${r.text}`} onClick={() => setEditing(r)}>
                        <Pencil size={18} />
                      </IconButton>
                      <IconButton label={`Delete reminder: ${r.text}`} onClick={() => onDelete(r)}>
                        <Trash2 size={18} />
                      </IconButton>
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {editing && places.data && (
        <ReminderEditor key={editing === 'new' ? 'new' : editing.id} reminder={editing === 'new' ? null : editing} places={places.data} onClose={closeEditor} />
      )}
    </section>
  );
}

function ReminderEditor({ reminder, places, onClose }: { reminder: PlaceReminder | null; places: Place[]; onClose: () => void }) {
  const { me, isAdult } = useAuth();
  const members = useMembers();
  const lists = useListsForReminders();
  const create = useCreatePlaceReminder();
  const update = useUpdatePlaceReminder();

  const [who, setWho] = useState<string>(reminder ? (reminder.memberId ?? ANYONE) : (me?.id ?? ANYONE));
  const [trigger, setTrigger] = useState<'arrive' | 'leave'>(reminder?.trigger ?? 'arrive');
  const [placeId, setPlaceId] = useState<ID>(reminder && places.some((p) => p.id === reminder.placeId) ? reminder.placeId : (places[0]?.id ?? ''));
  const [text, setText] = useState(reminder?.text ?? '');
  const [listId, setListId] = useState<string>(reminder?.listId ?? '');
  const [repeat, setRepeat] = useState(reminder?.repeat ?? false);
  const [showErrors, setShowErrors] = useState(false);

  const place = places.find((p) => p.id === placeId);
  const memberId = who === ANYONE ? null : who;
  const whoMember = members.find((m) => m.id === memberId);
  const textMissing = !text.trim();
  const saving = create.isPending || update.isPending;
  // A list that has since been deleted still shows, so saving does not silently drop it.
  const listOptions = lists.data ?? [];
  const listGone = Boolean(listId) && lists.isSuccess && !listOptions.some((l) => l.id === listId);

  const submit = () => {
    if (textMissing || !placeId) {
      setShowErrors(true);
      return;
    }
    const input: PlaceReminderInput = { memberId, placeId, trigger, text: text.trim(), listId: listId && !listGone ? listId : null, repeat };
    // Saving a used one-off means it is wanted again. One switched off by hand stays off.
    const again = reminder !== null && usedUp(reminder);
    const done = {
      onSuccess: () => {
        toast(again ? 'Reminder updated and switched on again' : reminder ? 'Reminder updated' : 'Reminder added', 'success');
        onClose();
      },
      onError: toastError,
    };
    if (reminder) update.mutate({ id: reminder.id, patch: again ? { ...input, active: true } : input }, done);
    else create.mutate(input, done);
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={reminder ? 'Edit reminder' : 'Add a place reminder'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <PlusButton feature="location.reminders" variant="primary" onClick={submit} loading={saving}>
            {reminder ? 'Save' : 'Add reminder'}
          </PlusButton>
        </>
      }
    >
      <div className="loc-form">
        {isAdult ? (
          <Field
            label="Who is it for?"
            hint={who === ANYONE ? 'Goes to whoever gets there first.' : whoMember && whoMember.id !== me?.id ? `${whoMember.name} must be sharing their location.` : undefined}
          >
            <Select value={who} onChange={(e) => setWho(e.target.value)}>
              {me && <option value={me.id}>Me</option>}
              <option value={ANYONE}>Whoever gets there first</option>
              {members
                .filter((m) => m.id !== me?.id)
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
            </Select>
          </Field>
        ) : (
          <p className="loc-form__lead">This reminder is just for you.</p>
        )}

        <div className="loc-field">
          <span className="loc-field__label" id="loc-trigger-label">
            When
          </span>
          <div aria-labelledby="loc-trigger-label">
            <SegmentedControl<'arrive' | 'leave'>
              options={[
                { value: 'arrive', label: 'Arriving at' },
                { value: 'leave', label: 'Leaving' },
              ]}
              value={trigger}
              onChange={setTrigger}
            />
          </div>
        </div>

        <Field label="Place" error={showErrors && !placeId ? 'Choose a place' : undefined}>
          <Select value={placeId} onChange={(e) => setPlaceId(e.target.value)}>
            {places.map((p) => (
              <option key={p.id} value={p.id}>
                {p.icon} {p.name}
              </option>
            ))}
          </Select>
        </Field>

        <Field label="Remind with" error={showErrors && textMissing ? 'Say what the reminder is' : undefined}>
          <TextInput value={text} maxLength={200} placeholder={trigger === 'arrive' ? 'Buy stamps' : 'Have you got your PE kit?'} onChange={(e) => setText(e.target.value)} autoFocus={!reminder} />
        </Field>

        <Field label="Open a list (optional)">
          <Select value={listGone ? '' : listId} onChange={(e) => setListId(e.target.value)}>
            <option value="">Don't open a list</option>
            {listOptions.map((l) => (
              <option key={l.id} value={l.id}>
                {l.icon} {l.name}
              </option>
            ))}
          </Select>
        </Field>

        <Switch
          checked={repeat}
          onChange={setRepeat}
          label="Remind every time"
          description={repeat ? 'At most once every six hours' : 'Reminds once, then switches itself off'}
        />

        <p className="loc-preview">
          {whenSentence({ memberId, trigger }, place, whoMember, me?.id)}: <strong>“{text.trim() || '…'}”</strong>
        </p>
      </div>
    </Modal>
  );
}
