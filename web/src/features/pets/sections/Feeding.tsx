import { useState, type FormEvent } from 'react';
import { Pencil, Plus } from 'lucide-react';
import type { PetMeal, PetProfile } from '@hearth/shared';
import { useAuth } from '../../../lib/auth';
import { useSettings } from '../../../lib/hooks';
import { Button, Card, EmptyState, Field, IconButton, Modal, SectionTitle, Switch, TextInput, confirmDialog, toast } from '../../../ui';
import { petsApi, usePetsAction } from '../api';
import { timeLabel } from '../format';
import { Pill, Row } from '../parts';
import { FeedRow } from '../TodayBoard';

const STARTERS = [
  { name: 'Breakfast', time: '07:30' },
  { name: 'Tea', time: '17:30' },
];

export function FeedingSection({ profile }: { profile: PetProfile }) {
  const { isAdult } = useAuth();
  const tf = useSettings()?.timeFormat;
  const act = usePetsAction();
  const { pet, meals, feedsToday } = profile;
  const [editing, setEditing] = useState<PetMeal | 'new' | null>(null);

  if (meals.length === 0) {
    return (
      <>
        <EmptyState
          icon="🥣"
          title={`No meals set up for ${pet.name}`}
          body={
            isAdult
              ? 'Add each meal with its time. Every day it appears with a big "Fed" button, and everyone can see who fed them and when.'
              : 'Ask a grown-up to add their meals. Then you can tick "Fed" here.'
          }
          action={
            isAdult ? (
              <div className="pets-starters">
                <Button
                  variant="primary"
                  loading={act.isPending}
                  onClick={() => act.mutate(() => Promise.all(STARTERS.map((m) => petsApi.createMeal(pet.id, m))), { onSuccess: () => toast('Breakfast and tea added — change the times to suit', 'success') })}
                >
                  Breakfast and tea
                </Button>
                <Button icon={<Plus size={18} />} onClick={() => setEditing('new')}>
                  Add a meal
                </Button>
              </div>
            ) : undefined
          }
        />
        {editing && <MealEditor petId={pet.id} petName={pet.name} meal={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
      </>
    );
  }

  return (
    <div className="pets-cols">
      <div className="pets-col">
        <SectionTitle>Today</SectionTitle>
        <Card>
          {feedsToday.length ? (
            <ul className="pets-rows">
              {feedsToday.map((f) => (
                <FeedRow key={f.mealId} feed={f} showPet={false} />
              ))}
            </ul>
          ) : (
            <p className="pets-quiet">{pet.archived ? 'Nothing to tick off.' : 'Every meal is paused at the moment.'}</p>
          )}
        </Card>
      </div>
      <div className="pets-col">
        <SectionTitle
          action={
            isAdult ? (
              <Button size="sm" icon={<Plus size={16} />} onClick={() => setEditing('new')}>
                Add a meal
              </Button>
            ) : undefined
          }
        >
          Meals
        </SectionTitle>
        <Card padded={false}>
          <ul className="pets-rows pets-rows--inset">
            {meals.map((m) => (
              <Row
                key={m.id}
                icon="🥣"
                title={
                  <>
                    {m.name} <span className="pets-row__time">{timeLabel(m.time, tf)}</span>
                    {!m.active && <Pill>Paused</Pill>}
                  </>
                }
                sub={[m.food, m.amount].filter(Boolean).join(' · ') || 'No food noted'}
                right={
                  isAdult ? (
                    <IconButton label={`Edit ${m.name}`} onClick={() => setEditing(m)}>
                      <Pencil size={18} />
                    </IconButton>
                  ) : undefined
                }
              />
            ))}
          </ul>
        </Card>
        <p className="pets-hint">
          If a meal has not been ticked half an hour after its time, Homewick sends a gentle nudge.{' '}
          {pet.childrenCan.feed ? 'Children and the wall display can tick "Fed".' : 'Only grown-ups can tick "Fed" for this pet.'}
        </p>
      </div>
      {editing && <MealEditor petId={pet.id} petName={pet.name} meal={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function MealEditor({ petId, petName, meal, onClose }: { petId: string; petName: string; meal?: PetMeal; onClose: () => void }) {
  const act = usePetsAction();
  const [name, setName] = useState(meal?.name ?? '');
  const [time, setTime] = useState(meal?.time ?? '08:00');
  const [food, setFood] = useState(meal?.food ?? '');
  const [amount, setAmount] = useState(meal?.amount ?? '');
  const [active, setActive] = useState(meal?.active ?? true);
  const [tried, setTried] = useState(false);
  const nameError = name.trim() ? null : 'Give the meal a name';
  const timeError = /^\d\d:\d\d$/.test(time) ? null : 'Pick a time';

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (nameError || timeError) return;
    const input = { name: name.trim(), time, food: food.trim(), amount: amount.trim(), active };
    act.mutate(() => (meal ? petsApi.updateMeal(meal.id, input) : petsApi.createMeal(petId, input)), { onSuccess: onClose });
  };
  const remove = async () => {
    if (!meal) return;
    if (!(await confirmDialog({ title: `Remove ${meal.name}?`, body: 'Its feeding history goes too. To stop it for a while, pause it instead.', confirmLabel: 'Remove', danger: true }))) return;
    act.mutate(() => petsApi.deleteMeal(meal.id), { onSuccess: onClose });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={meal ? `Edit ${meal.name}` : `A meal for ${petName}`}
      footer={
        <>
          {meal && (
            <Button variant="ghost" onClick={remove} className="pets-footer-left">
              Remove
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="pets-meal-form" loading={act.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="pets-meal-form" className="pets-form" onSubmit={submit} noValidate>
        <div className="pets-form__row">
          <Field label="Meal" error={tried ? nameError : undefined}>
            <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Breakfast" maxLength={60} autoFocus={!meal} />
          </Field>
          <Field label="Time" error={tried ? timeError : undefined}>
            <TextInput type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </Field>
        </div>
        <div className="pets-form__row">
          <Field label="Food">
            <TextInput value={food} onChange={(e) => setFood(e.target.value)} placeholder="Dry kibble" maxLength={120} />
          </Field>
          <Field label="How much">
            <TextInput value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="1 scoop" maxLength={60} />
          </Field>
        </div>
        {meal && <Switch checked={active} onChange={setActive} label="Ask for this meal every day" description="Switch off to pause it without losing it" />}
      </form>
    </Modal>
  );
}
