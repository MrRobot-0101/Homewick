import type { ID, MedicinePerson, MedicineSettingsInput } from '@hearth/shared';
import { useMembers } from '../../lib/hooks';
import { Avatar, Card, Checkbox, Field, Select, Switch, toast } from '../../ui';
import { medicinesApi, useMedicinesAction } from './api';
import { usePeopleWords } from './parts';

const FOLLOW_UPS = [15, 30, 45, 60, 90, 120];

/**
 * Who sees and looks after these medicines, and how reminders work. A grown-up chooses their own carers
 * (nobody else can, admins included); a child's settings are for the grown-ups.
 */
export function SettingsCard({ person }: { person: MedicinePerson }) {
  const members = useMembers();
  const { isMe, whose } = usePeopleWords();
  const act = useMedicinesAction();
  const owner = members.find((m) => m.id === person.memberId);
  const child = owner?.role === 'child';
  const { settings } = person;
  const can = person.canChangeSettings;
  const save = (input: MedicineSettingsInput, message = 'Saved') => act.mutate(() => medicinesApi.saveSettings(person.memberId, input), { onSuccess: () => toast(message, 'success') });

  const grownUps = members.filter((m) => m.id !== person.memberId && (m.role === 'admin' || m.role === 'adult'));
  const carers = grownUps.filter((m) => settings.carerIds.includes(m.id));
  const toggleCarer = (id: ID, on: boolean) => save({ carerIds: on ? [...settings.carerIds, id] : settings.carerIds.filter((x) => x !== id) }, on ? 'They can now see and log these medicines' : 'They can no longer see these medicines');

  return (
    <Card className="meds-settings">
      <h2 className="meds-settings__title">Who sees these, and reminders</h2>

      {child ? (
        <p className="pets-hint">{owner?.name ?? 'This child'} and every grown-up in the household can see these medicines.</p>
      ) : can ? (
        <div className="pets-fieldset" role="group" aria-labelledby="meds-carers">
          <span className="h-field__label" id="meds-carers">
            Grown-ups who can see and help with your medicines
          </span>
          {grownUps.length === 0 ? (
            <p className="pets-hint">There are no other grown-ups in the household.</p>
          ) : (
            grownUps.map((m) => (
              <Checkbox
                key={m.id}
                checked={settings.carerIds.includes(m.id)}
                onChange={(on) => toggleCarer(m.id, on)}
                label={
                  <span className="meds-carer">
                    <Avatar member={m} size={24} /> {m.name}
                  </span>
                }
              />
            ))
          )}
          <span className="h-field__hint">Nobody else sees them, admins included. Whoever you pick also gets your reminders.</span>
        </div>
      ) : (
        <p className="pets-hint">
          Seen by {isMe(person.memberId) ? 'you' : (owner?.name ?? 'them')}
          {carers.length ? ` and ${carers.map((m) => (isMe(m.id) ? 'you' : m.name)).join(', ')}` : ''}. Only {owner?.name ?? 'they'} can change who sees {whose(person.memberId)} medicines.
        </p>
      )}

      {child && (
        <Switch
          checked={settings.childMayLog}
          disabled={!can}
          onChange={(on) => save({ childMayLog: on })}
          label={isMe(person.memberId) ? 'I can tick off my own doses' : `${owner?.name ?? 'They'} can tick off their own doses`}
          description={can ? 'Grown-ups can always tick them off. Limits still apply to everyone.' : 'Only a grown-up can change this.'}
        />
      )}
      <Switch
        checked={settings.showNamesInNotifications}
        disabled={!can}
        onChange={(on) => save({ showNamesInNotifications: on })}
        label="Show medicine names in notifications"
        description={`Off: reminders just say “Time for ${isMe(person.memberId) ? 'your' : whose(person.memberId)} medicine”.${can ? '' : ' Only a grown-up can change this.'}`}
      />
      <Field label="If nobody ticks it off, remind again after" hint={can ? 'One more reminder, then Homewick stops asking' : 'One more reminder, then Homewick stops asking. Only a grown-up can change this.'}>
        <Select value={String(settings.followUpMinutes)} disabled={!can} onChange={(e) => save({ followUpMinutes: Number(e.target.value) })}>
          {[...new Set([...FOLLOW_UPS, settings.followUpMinutes])]
            .sort((a, b) => a - b)
            .map((n) => (
              <option key={n} value={n}>
                {n < 60 ? `${n} minutes` : n === 60 ? '1 hour' : `${n / 60} hours`}
              </option>
            ))}
        </Select>
      </Field>
    </Card>
  );
}
