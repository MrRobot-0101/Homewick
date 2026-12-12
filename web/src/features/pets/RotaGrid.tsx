import { useState } from 'react';
import type { ID, PetWalkRotaEntry, PetWalkSlot } from '@hearth/shared';
import { useMemberMap, useSettings } from '../../lib/hooks';
import { Avatar, Button, MemberPicker, Modal, SegmentedControl } from '../../ui';
import { petsApi, usePetsAction } from './api';
import { WEEKDAYS, WEEKDAYS_SHORT, timeLabel } from './format';

type Spread = 'day' | 'weekdays' | 'all';

/** The usual week for one pet: a day on each row, a walk time in each column, a person in each cell. */
export function RotaGrid({ petId, petName, slots, rota, editable }: { petId: ID; petName: string; slots: PetWalkSlot[]; rota: PetWalkRotaEntry[]; editable: boolean }) {
  const settings = useSettings();
  const members = useMemberMap();
  const act = usePetsAction();
  const [cell, setCell] = useState<{ weekday: number; slot: PetWalkSlot } | null>(null);
  const [memberId, setMemberId] = useState<ID | null>(null);
  const [spread, setSpread] = useState<Spread>('day');

  const first = settings?.weekStartsOn ?? 1;
  const days = Array.from({ length: 7 }, (_, i) => (first + i) % 7);
  const entry = (weekday: number, slotId: ID) => rota.find((r) => r.petId === petId && r.weekday === weekday && r.slotId === slotId);
  const walker = (weekday: number, slotId: ID) => entry(weekday, slotId)?.memberId ?? null;

  const open = (weekday: number, slot: PetWalkSlot) => {
    setCell({ weekday, slot });
    setMemberId(walker(weekday, slot.id));
    setSpread('day');
  };
  const save = () => {
    if (!cell) return;
    const which = spread === 'day' ? [cell.weekday] : spread === 'weekdays' ? [1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5, 6];
    act.mutate(() => petsApi.setRota(petId, { entries: which.map((weekday) => ({ weekday, slotId: cell.slot.id, memberId })) }), { onSuccess: () => setCell(null) });
  };

  return (
    <>
      <div className="pets-rota" role="table" aria-label={`${petName}'s usual week of walks`}>
        <div className="pets-rota__row pets-rota__row--head" role="row" style={{ gridTemplateColumns: `3rem repeat(${slots.length}, minmax(0, 1fr))` }}>
          <span role="columnheader" className="sr-only">
            Day
          </span>
          <span aria-hidden />
          {slots.map((s) => (
            <span key={s.id} role="columnheader" className="pets-rota__slot">
              {s.name}
              <small>{timeLabel(s.time, settings?.timeFormat)}</small>
            </span>
          ))}
        </div>
        {days.map((d) => (
          <div key={d} className="pets-rota__row" role="row" style={{ gridTemplateColumns: `3rem repeat(${slots.length}, minmax(0, 1fr))` }}>
            <span role="rowheader" className="pets-rota__day">
              <abbr title={WEEKDAYS[d]}>{WEEKDAYS_SHORT[d]}</abbr>
            </span>
            {slots.map((s) => {
              const m = members.get(walker(d, s.id) ?? '');
              // Planned, but the person who had it has left the family: the walk still needs someone.
              const orphan = !m && entry(d, s.id) !== undefined;
              const label = `${WEEKDAYS[d]} ${s.name.toLowerCase()}: ${m ? m.name : orphan ? 'nobody yet' : 'nobody'}`;
              const inner = m ? (
                <>
                  <Avatar member={m} size={24} />
                  <span>{m.name}</span>
                </>
              ) : orphan ? (
                <span className="pets-rota__orphan">Nobody yet</span>
              ) : (
                <span className="pets-rota__none">{editable ? '+' : '–'}</span>
              );
              return editable ? (
                // The cell holds the button (a button cannot itself be a table cell).
                <span key={s.id} role="cell" className="pets-rota__cellwrap">
                  <button type="button" className="pets-rota__cell" aria-label={`${label}. Change`} onClick={() => open(d, s)}>
                    {inner}
                  </button>
                </span>
              ) : (
                <span key={s.id} role="cell" className="pets-rota__cell" aria-label={label}>
                  {inner}
                </span>
              );
            })}
          </div>
        ))}
      </div>

      {cell && (
        <Modal
          open
          onClose={() => setCell(null)}
          title={`Who walks ${petName}?`}
          size="sm"
          footer={
            <>
              <Button variant="ghost" onClick={() => setCell(null)}>
                Cancel
              </Button>
              <Button variant="primary" onClick={save} loading={act.isPending}>
                Save
              </Button>
            </>
          }
        >
          <p className="muted">
            {WEEKDAYS[cell.weekday]}, {cell.slot.name.toLowerCase()} ({timeLabel(cell.slot.time, settings?.timeFormat)}). Tap the person again to leave it empty.
          </p>
          <MemberPicker value={memberId} onChange={setMemberId} />
          <div className="pets-fieldset">
            <span className="h-field__label">Use this for</span>
            <SegmentedControl
              size="sm"
              value={spread}
              onChange={setSpread}
              options={[
                { value: 'day', label: `${WEEKDAYS_SHORT[cell.weekday]} only` },
                { value: 'weekdays', label: 'Mon–Fri' },
                { value: 'all', label: 'Every day' },
              ]}
            />
          </div>
        </Modal>
      )}
    </>
  );
}
