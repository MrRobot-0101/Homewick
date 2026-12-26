import { useEffect, useState } from 'react';
import { AlertTriangle, Pencil } from 'lucide-react';
import type { Allergen, Diet, MealSettings, MealSlot, Member, MemberFoodPrefs } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { useMembers, useSettings } from '../../lib/hooks';
import { useModuleEnabled } from '../../shell/areas';
import { Avatar, Button, Card, EmptyState, Field, LoadingBlock, Modal, Page, Select, Switch, TextInput, toast, toastError } from '../../ui';
import { useFoodPrefs, useLists, useMealSettings, useRecipes, useSaveFoodPrefs, useSaveMealSettings } from './api';
import { ALLERGENS, DIET_LABEL, DIETS, FLAG_LABEL, changedPrefs, prefsForm } from './format';
import { Group, LABEL_CAVEAT, MealsTabs, Pill, ToggleChip, WordList } from './parts';
import { DietarySharingSwitch, useDietarySharing } from '../assistant/DietarySharing';
import { readFailed } from '../../lib/api';

/** Children of this age and over choose their own diet (matches the server). */
const OWN_DIET_AGE = 12;
function yearsOld(birthday: string | null | undefined): number | null {
  if (!birthday) return null;
  const today = new Date();
  const [y, m, d] = birthday.split('-').map(Number);
  let age = today.getFullYear() - y;
  if (today.getMonth() + 1 < m || (today.getMonth() + 1 === m && today.getDate() < d)) age -= 1;
  return age;
}

/** Who eats what: each person's diets, allergies, dislikes and favourites — and, for grown-ups, how the family plans meals. */
export function PeoplePage() {
  const { isAdult } = useAuth();
  return (
    <Page title="Who eats what" subtitle="Diets, allergies and favourites" className="meals">
      <MealsTabs />
      <FoodPeople />
      {isAdult && <SettingsCard />}
    </Page>
  );
}

/** Each person's diets, allergies and dislikes, with the sheet to change them. Also used in the setup guide. */
export function FoodPeople() {
  const { isAdult, me } = useAuth();
  const members = useMembers();
  const prefs = useFoodPrefs();
  const recipes = useRecipes();
  // Whether each grown-up's allergies and diets are shared with Ember: their own choice. Children's never are.
  const sharing = useDietarySharing(Boolean(me));
  const [editing, setEditing] = useState<Member | null>(null);

  const byMember = new Map((prefs.data ?? []).map((p) => [p.memberId, p]));
  const titles = new Map((recipes.data ?? []).map((r) => [r.id, r.title]));

  return (
    <>
      {prefs.isLoading && <LoadingBlock />}
      {readFailed(prefs) && <EmptyState icon="🥗" title="This would not load" body="Check your connection and try again." action={<Button onClick={() => prefs.refetch()}>Try again</Button>} />}
      {prefs.data && members.length === 0 && <EmptyState icon="🥗" title="No family members yet" body="Add the family in Settings first." />}

      {prefs.data && (
        <div className="meals-people">
          {members.map((m) => {
            const p = byMember.get(m.id);
            const canEdit = isAdult || me?.id === m.id;
            const allergies = [...(p?.allergies ?? []).map((a) => FLAG_LABEL[a]), ...(p?.otherAllergies ?? [])];
            const favourites = (p?.favouriteRecipeIds ?? []).map((id) => titles.get(id)).filter((t): t is string => !!t);
            const empty = !p || (!p.diets.length && !allergies.length && !p.dislikes.length && !p.notes);
            return (
              <Card key={m.id} className="meals-person">
                <header>
                  <Avatar member={m} size={40} />
                  <strong>{m.name}</strong>
                  {canEdit && (
                    <Button size="sm" icon={<Pencil size={15} />} onClick={() => setEditing(m)}>
                      {me?.id === m.id ? 'Edit mine' : 'Edit'}
                    </Button>
                  )}
                </header>
                {allergies.length > 0 && (
                  <p className="meals-person__allergy">
                    <AlertTriangle size={16} aria-hidden />
                    <span>
                      <strong>Allergic to {allergies.join(', ').toLowerCase()}</strong>
                    </span>
                  </p>
                )}
                {p && p.diets.length > 0 && (
                  <div className="meals-chips">
                    {p.diets.map((d) => (
                      <Pill key={d} tone="ok">
                        {DIET_LABEL[d]}
                      </Pill>
                    ))}
                  </div>
                )}
                {p && p.dislikes.length > 0 && <p className="muted">Not keen on {p.dislikes.join(', ')}</p>}
                {favourites.length > 0 && <p className="muted">Favourites: {favourites.join(', ')}</p>}
                {p?.notes && <p className="muted">{p.notes}</p>}
                {empty && <p className="muted">Eats anything — nothing noted.</p>}
                {sharing.data && <DietarySharingSwitch memberId={m.id} meId={me?.id} state={sharing.data} />}
              </Card>
            );
          })}
        </div>
      )}

      {editing && <PrefsSheet member={editing} prefs={byMember.get(editing.id)} isMe={me?.id === editing.id} canChangeHealth={isAdult} onClose={() => setEditing(null)} />}
    </>
  );
}

/** A child changes their own dislikes; allergies, diets and notes are shown but changed by a grown-up (the server refuses too). */
function PrefsSheet({ member, prefs, isMe, canChangeHealth, onClose }: { member: Member; prefs: MemberFoodPrefs | undefined; isMe: boolean; canChangeHealth: boolean; onClose: () => void }) {
  const save = useSaveFoodPrefs();
  // From 12, children choose their own diet (the server checks the age too).
  const canChangeDiet = canChangeHealth || (isMe && (yearsOld(member.birthday) ?? 0) >= OWN_DIET_AGE);
  const [diets, setDiets] = useState<Diet[]>(prefs?.diets ?? []);
  const [allergies, setAllergies] = useState<Allergen[]>(prefs?.allergies ?? []);
  const [other, setOther] = useState<string[]>(prefs?.otherAllergies ?? []);
  const [dislikes, setDislikes] = useState<string[]>(prefs?.dislikes ?? []);
  const [notes, setNotes] = useState(prefs?.notes ?? '');
  /** As they were when the sheet opened; `prefs` follows what others save meanwhile. */
  const [opened] = useState(() => prefsForm(prefs));

  const flip = <T,>(list: T[], value: T): T[] => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);
  const hints = DIETS.filter((d) => d.hint && diets.includes(d.value));

  const submit = () =>
    save.mutate(
      { memberId: member.id, input: changedPrefs(opened, { diets, allergies, otherAllergies: other, dislikes, notes: notes.trim() }, prefsForm(prefs)) },
      {
        onSuccess: () => {
          onClose();
          toast('Saved', 'success');
        },
        onError: toastError,
      },
    );

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={isMe ? 'What I eat' : `What ${member.name} eats`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={submit} loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      {!canChangeHealth && (
        <p className="meals-note">
          {canChangeDiet
            ? 'Only a grown-up can change allergies and notes.'
            : 'Only a grown-up can change allergies, diets and notes.'}
        </p>
      )}
      <Group label="Allergies" hint="Warnings can miss things, so check labels.">
        <div className="meals-chips meals-chips--danger">
          {canChangeHealth
            ? ALLERGENS.map((a) => (
                <ToggleChip key={a.value} on={allergies.includes(a.value)} onToggle={() => setAllergies(flip(allergies, a.value))}>
                  {a.label}
                </ToggleChip>
              ))
            : allergies.length
              ? ALLERGENS.filter((a) => allergies.includes(a.value)).map((a) => (
                  <Pill key={a.value} tone="danger">
                    {a.label}
                  </Pill>
                ))
              : <span className="muted">None noted</span>}
        </div>
      </Group>
      {canChangeHealth ? (
        <Field label="Allergic to anything else?" hint="Type it and press Enter.">
          <WordList value={other} onChange={(v) => setOther(v.slice(0, 20))} placeholder="Kiwi" tone="danger" />
        </Field>
      ) : (
        other.length > 0 && <p className="muted">Also allergic to {other.join(', ')}</p>
      )}
      <Group label="Diet">
        <div className="meals-chips">
          {canChangeDiet
            ? DIETS.map((d) => (
                <ToggleChip key={d.value} on={diets.includes(d.value)} onToggle={() => setDiets(flip(diets, d.value))}>
                  {d.label}
                </ToggleChip>
              ))
            : diets.length
              ? DIETS.filter((d) => diets.includes(d.value)).map((d) => (
                  <Pill key={d.value} tone="ok">
                    {d.label}
                  </Pill>
                ))
              : <span className="muted">Eats anything</span>}
        </div>
        {hints.map((d) => (
          <span key={d.value} className="meals-group__hint">
            {d.hint}
          </span>
        ))}
      </Group>
      <Field label="Not keen on">
        <WordList value={dislikes} onChange={(v) => setDislikes(v.slice(0, 30))} placeholder="Mushrooms" />
      </Field>
      {canChangeHealth ? (
        <Field label="Anything else worth knowing? (optional)">
          <TextInput value={notes} maxLength={300} placeholder="Likes things mild" onChange={(e) => setNotes(e.target.value)} />
        </Field>
      ) : (
        notes && <p className="muted">{notes}</p>
      )}
      <p className="muted meals-small">{LABEL_CAVEAT}</p>
    </Modal>
  );
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** How the family plans: which meals, the budget, reminders and where shopping goes. Saved as you change it. */
function SettingsCard() {
  const settings = useMealSettings();
  const household = useSettings();
  // The days in the order the family's week runs.
  const firstDay = household?.weekStartsOn === 0 ? 0 : 1;
  const days = Array.from({ length: 7 }, (_v, i) => (firstDay + i) % 7);
  const save = useSaveMealSettings();
  const listsOn = useModuleEnabled()('lists');
  const lists = useLists(listsOn);
  const [budget, setBudget] = useState('');
  const s = settings.data;

  useEffect(() => {
    if (s) setBudget(s.weeklyBudget === null ? '' : String(s.weeklyBudget));
  }, [s?.weeklyBudget]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!s) return null;
  const change = (patch: Partial<MealSettings>) => save.mutate(patch, { onError: toastError });
  const setSlot = (slot: MealSlot, on: boolean) => change({ slots: on ? [...s.slots.filter((x) => x !== slot), slot] : s.slots.filter((x) => x !== slot) });
  const saveBudget = () => {
    const value = budget.trim() === '' ? null : Number(budget);
    if (value !== null && !(value >= 0)) {
      toast('Enter the budget as an amount, like 120', 'error');
      return;
    }
    if (value !== s.weeklyBudget) change({ weeklyBudget: value });
  };
  const openLists = (lists.data ?? []).filter((l) => !l.archived);

  return (
    <Card className="meals-settings">
      <h2 className="meals-settings__title">How we plan</h2>
      <p className="muted">Dinner is always planned.</p>
      <Switch checked={s.slots.includes('breakfast')} onChange={(on) => setSlot('breakfast', on)} label="Plan breakfasts too" />
      <Switch checked={s.slots.includes('lunch')} onChange={(on) => setSlot('lunch', on)} label="Plan lunches too" />

      <Field label="Weekly food budget">
        <div className="meals-money">
          <span>£</span>
          <TextInput inputMode="decimal" value={budget} placeholder="No budget" onChange={(e) => setBudget(e.target.value)} onBlur={saveBudget} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
        </div>
      </Field>

      <Field label="A meal is usually for">
        <Select value={s.defaultServings === null ? '' : String(s.defaultServings)} onChange={(e) => change({ defaultServings: e.target.value === '' ? null : Number(e.target.value) })}>
          <option value="">Everyone in the family</option>
          {Array.from({ length: 12 }, (_v, i) => i + 1).map((n) => (
            <option key={n} value={n}>
              {n} {n === 1 ? 'person' : 'people'}
            </option>
          ))}
        </Select>
      </Field>

      <Switch checked={s.defrostNudge} onChange={(defrostNudge) => change({ defrostNudge })} label="Morning reminder to defrost" description="When tonight’s meal is in the freezer" />
      {s.defrostNudge && (
        <Field label="Remind at">
          <TextInput type="time" value={s.defrostTime} onChange={(e) => e.target.value && change({ defrostTime: e.target.value })} />
        </Field>
      )}
      <Switch checked={s.tonightReminder} onChange={(tonightReminder) => change({ tonightReminder })} label="“Tonight is…” reminder" />
      {s.tonightReminder && (
        <Field label="Remind at">
          <TextInput type="time" value={s.tonightReminderTime} onChange={(e) => e.target.value && change({ tonightReminderTime: e.target.value })} />
        </Field>
      )}

      <Field label="Shopping day">
        <Select value={s.shoppingDay === null ? '' : String(s.shoppingDay)} onChange={(e) => change({ shoppingDay: e.target.value === '' ? null : Number(e.target.value) })}>
          <option value="">No set day</option>
          {days.map((d) => (
            <option key={d} value={d}>
              {DAY_NAMES[d]}
            </option>
          ))}
        </Select>
      </Field>

      {openLists.length > 0 && (
        <Field label="Shopping usually goes on">
          <Select value={s.shoppingListId ?? ''} onChange={(e) => change({ shoppingListId: e.target.value || null })}>
            <option value="">The first shopping list</option>
            {openLists.map((l) => (
              <option key={l.id} value={l.id}>
                {l.icon} {l.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
    </Card>
  );
}
