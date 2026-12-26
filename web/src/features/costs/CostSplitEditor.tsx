import { useEffect, useId, useMemo } from 'react';
import { X } from 'lucide-react';
import type { ID } from '@homewick/shared';
import { useMembers } from '../../lib/hooks';
import { Avatar, Checkbox, Select, SegmentedControl, Switch, TextInput } from '../../ui';
import { useGuests, useGuestsLoaded } from '../guests/data';
import { addPerson, checkCost, guestRef, memberRef, removePerson, rowAmounts, syncRows, type CostDraft, type PersonRef } from './costModel';
import { gapText, paidSummary, poundsText } from './split';
import './costs.css';

interface Props {
  value: CostDraft;
  onChange: (next: CostDraft) => void;
  /** Who is going, so each starts with a share. Updates as the event's people change. */
  going: PersonRef[];
  /** "event": a group booking with its own total. "trip": splits the booking's cost, given as `totalText`. */
  kind: 'event' | 'trip';
  /** Trip bookings: the booking's cost as typed. */
  totalText?: string;
  /** Show what is wrong (after a save was tried). */
  showErrors?: boolean;
}

/** The shared cost form: used for group bookings on events and for splitting a trip booking's cost. */
export function CostSplitEditor({ value, onChange, going, kind, totalText, showErrors }: Props) {
  const members = useMembers();
  const guests = useGuests();
  const guestsLoaded = useGuestsLoaded();
  const addId = useId();
  const total = kind === 'event' ? value.total : (totalText ?? '');
  const check = checkCost(value, total);
  const amounts = useMemo(() => (check.totalPence === null ? value.rows.map(() => 0) : rowAmounts(value, check.totalPence)), [value, check.totalPence]);

  // Keep the people in step with who is going (only while it is switched on). A saved split is first matched once
  // the family (and, for an event, the guests) have arrived: until then `going` can be short of people.
  const goingSig = going.map((p) => p.key).join('|');
  const waiting = value.asSaved === true && (members.length === 0 || (kind === 'event' && !guestsLoaded));
  useEffect(() => {
    if (!value.on || waiting) return;
    const next = syncRows(value, going);
    if (next !== value) onChange(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goingSig, value.on, waiting]);

  const label = kind === 'event' ? 'Group booking' : 'Split the cost';
  const description = kind === 'event' ? 'Share a cost between everyone going, and tick who has paid.' : 'Share this cost between the people going, and tick who has paid.';

  const toggle = (on: boolean) => onChange(on ? syncRows({ ...value, on: true }, going) : { ...value, on: false });
  const setRow = (key: string, patch: Partial<{ amount: string; paid: boolean }>) => onChange({ ...value, rows: value.rows.map((r) => (r.key === key ? { ...r, ...patch } : r)) });

  const present = new Set(value.rows.map((r) => r.key));
  const canAdd: PersonRef[] = [...members.map(memberRef), ...guests.map(guestRef)].filter((p) => !present.has(p.key));
  const grownUps = members.filter((m) => m.role !== 'child');
  const memberById = new Map(members.map((m) => [m.id, m]));
  const paidPence = value.rows.reduce((sum, r, i) => sum + (r.paid ? amounts[i] : 0), 0);
  const gap = value.split === 'custom' ? gapText(check.gap ?? 0) : null;

  return (
    <div className="cost">
      <Switch checked={value.on} onChange={toggle} label={label} description={value.on ? undefined : description} />
      {value.on && (
        <div className="cost__body">
          {kind === 'event' && (
            <label className="h-field">
              <span className="h-field__label">Total cost</span>
              <span className="cost__money">
                <span aria-hidden="true">£</span>
                <TextInput data-field="cost" value={value.total} onChange={(e) => onChange({ ...value, total: e.target.value })} inputMode="decimal" placeholder="0.00" aria-invalid={showErrors && Boolean(check.totalError)} />
              </span>
              {showErrors && check.totalError && <span className="h-field__error">{check.totalError}</span>}
            </label>
          )}
          {kind === 'trip' && check.totalPence !== null && <p className="cost__note muted">Sharing {poundsText(check.totalPence)} between everyone below.</p>}

          <SegmentedControl
            size="sm"
            value={value.split}
            onChange={(split) => onChange({ ...value, split })}
            options={[
              { value: 'equal', label: 'Equal split' },
              { value: 'custom', label: 'Custom amounts' },
            ]}
          />

          <ul className="cost__rows" aria-label="Who pays what">
            {value.rows.map((r, i) => (
              <li key={r.key} className="cost__row">
                <span className="cost__who">
                  {r.memberId ? <Avatar member={memberById.get(r.memberId)} size={28} /> : <span className="cost__guest" aria-hidden="true">{r.name.slice(0, 1).toUpperCase()}</span>}
                  <span className="cost__name">{r.name}</span>
                </span>
                {value.split === 'custom' ? (
                  <span className="cost__money cost__money--sm">
                    <span aria-hidden="true">£</span>
                    <TextInput value={r.amount} onChange={(e) => setRow(r.key, { amount: e.target.value })} inputMode="decimal" placeholder="0.00" aria-label={`${r.name}’s share in pounds`} />
                  </span>
                ) : (
                  <span className="cost__amount">{check.totalPence === null ? '—' : poundsText(amounts[i])}</span>
                )}
                <Checkbox checked={r.paid} onChange={(paid) => setRow(r.key, { paid })} label={<span className="sr-only">{r.name} has paid</span>} />
                <button type="button" className="cost__remove" aria-label={`Take ${r.name} out of the split`} onClick={() => onChange(removePerson(value, r.key))}>
                  <X size={16} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          {value.rows.length > 0 && (
            <p className="cost__legend muted" aria-hidden="true">
              Tick the box when someone has paid.
            </p>
          )}
          {showErrors && check.peopleError && (
            <p className="h-field__error" role="alert">
              {check.peopleError}
            </p>
          )}

          {canAdd.length > 0 && (
            <label className="cost__add" htmlFor={addId}>
              <span className="sr-only">Add someone to the split</span>
              <Select
                id={addId}
                value=""
                onChange={(e) => {
                  const p = canAdd.find((x) => x.key === e.target.value);
                  if (p) onChange(addPerson(value, p));
                }}
              >
                <option value="">Add someone else…</option>
                {canAdd.map((p) => (
                  <option key={p.key} value={p.key}>
                    {p.name}
                    {p.guestId ? ' (guest)' : ''}
                  </option>
                ))}
              </Select>
            </label>
          )}

          {value.split === 'custom' && check.totalPence !== null && value.rows.length > 0 && (
            <p className={gap ? 'cost__gap is-off' : 'cost__gap is-ok'} role="status" aria-live="polite">
              {gap ?? 'Adds up to the total'}
            </p>
          )}

          <div className="cost__pair">
            {kind === 'event' && (
              <label className="h-field">
                <span className="h-field__label">Booked by</span>
                <Select value={value.bookedBy ?? ''} onChange={(e) => onChange({ ...value, bookedBy: (e.target.value || null) as ID | null })}>
                  <option value="">Not said</option>
                  {grownUps.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </Select>
              </label>
            )}
            <label className="h-field">
              <span className="h-field__label">Pay by</span>
              <TextInput type="date" value={value.dueBy} onChange={(e) => onChange({ ...value, dueBy: e.target.value })} />
            </label>
          </div>

          {check.totalPence !== null && value.rows.length > 0 && <p className="cost__summary">{paidSummary(paidPence, check.totalPence)}</p>}
        </div>
      )}
    </div>
  );
}
