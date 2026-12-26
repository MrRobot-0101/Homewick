import { useState } from 'react';
import { Pin, PinOff, Trash2 } from 'lucide-react';
import type { InferredTopic, TasteExplicit } from '@homewick/shared';
import { Button, Checkbox, confirmDialog, Field, LoadingBlock, Select, Switch, TextInput, toast } from '../../ui';
import { parseTypedNumber } from '../../lib/typedNumber';
import { useProactiveSettings, useTaste, useTasteChange } from '../discover/plan/data';
import '../discover/plan/plan.css';
import { ErrorNote } from './components';
import { NOT_USED_YET, UNUSED_ANSWERS } from './notUsedYet';

const INTEREST_CHOICES = ['Wildlife', 'Walks', 'Beaches', 'Museums', 'History', 'Food', 'Markets', 'Making things', 'Theatre', 'Films', 'Swimming', 'Stargazing', 'Gardens', 'Sport'];
const STRENGTH: Record<InferredTopic['strength'], string> = { light: 'A little', some: 'Some', strong: 'A lot' };
const FROM: Record<InferredTopic['from'][number], string> = { opened: 'ideas you opened', saved: 'things you saved', calendar: 'your calendar', feedback: 'how outings went', plans: 'your plans' };
const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

/** The boxes that are typed into: kept as typed, and read only on Save. */
type TypedKey = 'foodLikes' | 'foodDislikes' | 'memberships' | 'routines' | 'usualSpendMinor' | 'maxTravelMinutes' | 'walkingKm';
type Typed = Partial<Record<TypedKey, string>>;

const NUMBERS = {
  usualSpendMinor: { min: 0, max: 1000, whole: false, help: 'Type an amount from 0 to 1,000, like 12.50.' },
  maxTravelMinutes: { min: 5, max: 240, whole: true, help: 'Type whole minutes from 5 to 240.' },
  walkingKm: { min: 0, max: 50, whole: false, help: 'Type a distance from 0 to 50, like 2.5.' },
} as const;

/** What is left of the changes once those that were saved are taken out. One changed again since it was sent stays. */
const without = <T extends object>(now: T, sent: T): T => Object.fromEntries(Object.entries(now).filter(([k, v]) => (sent as Record<string, unknown>)[k] !== v)) as T;

/** What was typed, added to the changes to save; or what is wrong with a number. */
function readTyped(edits: Partial<TasteExplicit>, typed: Typed): { explicit: Partial<TasteExplicit>; errors: Typed } {
  const explicit = { ...edits };
  const errors: Typed = {};
  for (const key of ['foodLikes', 'foodDislikes', 'memberships', 'routines'] as const) {
    const text = typed[key];
    if (text !== undefined) explicit[key] = list(text);
  }
  for (const key of ['usualSpendMinor', 'maxTravelMinutes', 'walkingKm'] as const) {
    const text = typed[key];
    if (text === undefined) continue;
    const n = parseTypedNumber(text);
    const { min, max, whole, help } = NUMBERS[key];
    if (n !== null && !(n >= min && n <= max && (!whole || Number.isInteger(n)))) errors[key] = help;
    else explicit[key] = n === null || key !== 'usualSpendMinor' ? n : Math.round(n * 100);
  }
  return { explicit, errors };
}

const ENERGY = { easy: 'Easy-going', moderate: 'Moderate', active: 'Active' } as const;

/** The line under a question whose answer plans do not read yet, after any example it already gives. */
const unusedHint = (key: keyof TasteExplicit, example?: string): string | undefined =>
  UNUSED_ANSWERS.fields.includes(key) ? [example, `${NOT_USED_YET}.`].filter(Boolean).join(' ') : example;

/** A tick box's words, with the mark under them when that answer is not read yet. Both are read out as its name. */
const tickLabel = (words: string, unused: boolean) =>
  unused ? (
    <>
      {words} <small className="pln-unused">{NOT_USED_YET}</small>
    </>
  ) : (
    words
  );

/** A quiet-hours time, saved once the box is left: saving each keystroke would store the times passed on the way. */
function QuietTime({ label, saved, onSave }: { label: string; saved: string; onSave: (time: string) => Promise<unknown> }) {
  const [typed, setTyped] = useState<string | null>(null);
  const commit = () => {
    // Left empty or unfinished: the saved time stays.
    if (!typed || typed === saved) return setTyped(null);
    const sent = typed;
    void onSave(sent)
      .catch(() => undefined) // said by the save itself
      .finally(() => setTyped((now) => (now === sent ? null : now)));
  };
  return (
    <Field label={label}>
      <TextInput type="time" value={typed ?? saved} onChange={(e) => setTyped(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
    </Field>
  );
}

/** Settings → What Ember knows about me. Everything here is the member's own; admins do not see it. */
export function EmberKnowsSection() {
  const taste = useTaste();
  const { save, act } = useTasteChange();
  const { q: pq, save: savePrefs } = useProactiveSettings();
  // Only what has been changed here. The rest follows the server, and only changes are saved, so an older
  // page does not put back what was changed on another device.
  const [edits, setEdits] = useState<Partial<TasteExplicit>>({});
  const [typed, setTyped] = useState<Typed>({});
  const [errors, setErrors] = useState<Typed>({});
  if (taste.isError && !taste.data) return <ErrorNote message={taste.error.message} onRetry={() => void taste.refetch()} />;
  if (!taste.data) return <LoadingBlock />;
  const t = taste.data;
  const draft: TasteExplicit = { ...t.explicit, ...edits };
  const set = (p: Partial<TasteExplicit>) => setEdits((e) => ({ ...e, ...p }));
  const toggleInterest = (i: string) => set({ interests: draft.interests.includes(i) ? draft.interests.filter((x) => x !== i) : [...draft.interests, i] });
  const type = (key: TypedKey, text: string) => {
    setTyped({ ...typed, [key]: text });
    setErrors({ ...errors, [key]: undefined });
  };
  const words = (key: 'foodLikes' | 'foodDislikes' | 'memberships' | 'routines') => typed[key] ?? draft[key].join(', ');
  const figure = (key: keyof typeof NUMBERS, value: number | null) => typed[key] ?? (value === null ? '' : String(value));
  const saveTold = (extra: { onboarded?: boolean }, done?: () => void) => {
    const read = readTyped(edits, typed);
    setErrors(read.errors);
    if (Object.keys(read.errors).length) return toast('Check the numbers under “What you have told Ember”.', 'error');
    save.mutate(
      { explicit: read.explicit, ...extra },
      {
        onSuccess: () => {
          // Saved: these follow the server again.
          setEdits((now) => without(now, edits));
          setTyped((now) => without(now, typed));
          done?.();
        },
      },
    );
  };
  /** Skip drops the interests picked above, which were not saved. */
  const skip = () => {
    setEdits(({ interests: _skipped, ...rest }) => rest);
    save.mutate({ explicit: {}, onboarded: true });
  };

  return (
    <div className="pln-hub">
      {!t.onboarded && (
        <section className="pln-nudge" aria-label="Getting started">
          <p>
            <strong>Tell Ember a few things you enjoy (optional).</strong> Pick any that fit, or skip: plans work either way.
          </p>
          <div className="pln-chips">
            {INTEREST_CHOICES.slice(0, 8).map((i) => (
              <button key={i} type="button" className={`h-chip h-chip--clickable${draft.interests.includes(i) ? ' is-selected' : ''}`} aria-pressed={draft.interests.includes(i)} onClick={() => toggleInterest(i)}>
                {i}
              </button>
            ))}
          </div>
          <div className="pln-actions">
            <Button variant="primary" size="sm" onClick={() => saveTold({ onboarded: true })}>Save</Button>
            <Button variant="ghost" size="sm" onClick={skip}>Skip</Button>
          </div>
        </section>
      )}

      <section className="pln-section" aria-labelledby="ek-learning">
        <h2 id="ek-learning" className="pln-h">Learning</h2>
        {!t.householdLearning ? (
          <p className="pln-note">Learning is switched off for this household. Plans use only what you tell Ember below.</p>
        ) : t.needsParent ? (
          <p className="pln-note">Learning is off for you. A parent or guardian can turn it on. Plans use only what you tell Ember below.</p>
        ) : (
          <Switch
            checked={t.learning}
            onChange={(on) => act.mutate({ action: on ? 'learning-on' : 'learning-off' })}
            label="Learn from what I do"
            description="Off: nothing new is recorded, what was learned is cleared and not used anywhere: plans, Discover, Ember, suggestions or background jobs."
          />
        )}
        {t.learning && (
          <div className="pln-actions">
            {t.pausedUntil ? (
              <Button size="sm" onClick={() => act.mutate({ action: 'resume' })}>Resume learning (paused until {t.pausedUntil})</Button>
            ) : (
              <Button size="sm" onClick={() => act.mutate({ action: 'pause' })}>Pause for 30 days</Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              icon={<Trash2 size={16} />}
              onClick={async () => {
                if (await confirmDialog({ title: 'Clear what Ember has learned?', body: 'Your own choices below stay. Older activity will not be used to learn it again.', confirmLabel: 'Clear', danger: true })) {
                  act.mutate({ action: 'reset' }, { onSuccess: () => toast('Cleared', 'success') });
                }
              }}
            >
              Clear what was learned
            </Button>
          </div>
        )}
      </section>

      <section className="pln-section" aria-labelledby="ek-learned">
        <h2 id="ek-learned" className="pln-h">What Ember has picked up</h2>
        <p className="pln-small">Guesses from your activity. Correct them, pin the ones that matter, or forget them.</p>
        {t.sample && <p className="pln-note">Demo: these are samples, the same for everyone. Nothing is learned from visitors.</p>}
        {t.inferred.length === 0 ? (
          <p className="pln-small">Nothing yet.</p>
        ) : (
          <ul className="pln-list">
            {t.inferred.map((x) => (
              <li key={x.topic} className="pln-listitem">
                <span>
                  <strong>{x.label}</strong> <small>from {x.from.map((f) => FROM[f]).join(', ')}</small>
                </span>
                <span className="pln-actions" hidden={t.sample}>
                  <Select aria-label={`How much you like ${x.label}`} value={x.strength} onChange={(e) => act.mutate({ action: 'correct', topic: x.topic, strength: e.target.value as InferredTopic['strength'] })}>
                    {(['light', 'some', 'strong'] as const).map((s) => <option key={s} value={s}>{STRENGTH[s]}</option>)}
                  </Select>
                  <button type="button" className="h-iconbtn h-iconbtn--ghost h-iconbtn--sm" aria-pressed={x.pinned} aria-label={x.pinned ? `Unpin ${x.label}` : `Pin ${x.label}`} onClick={() => act.mutate({ action: x.pinned ? 'unpin' : 'pin', topic: x.topic })}>
                    {x.pinned ? <PinOff size={16} /> : <Pin size={16} />}
                  </button>
                  <Button size="sm" variant="ghost" onClick={() => act.mutate({ action: 'forget', topic: x.topic })}>Forget</Button>
                </span>
              </li>
            ))}
          </ul>
        )}
        {t.forgotten.length > 0 && <p className="pln-small">Forgotten: {t.forgotten.join(', ')}. Old activity about these is not used again.</p>}
      </section>

      <section className="pln-section" aria-labelledby="ek-explicit">
        <h2 id="ek-explicit" className="pln-h">What you have told Ember</h2>
        <p className="pln-small">These always come first. Access needs and memberships are only ever what you choose here; Ember never guesses them. No membership numbers or log-ins.</p>
        <div className="pln-chips" role="group" aria-label="Interests">
          {INTEREST_CHOICES.map((i) => (
            <button key={i} type="button" className={`h-chip h-chip--clickable${draft.interests.includes(i) ? ' is-selected' : ''}`} aria-pressed={draft.interests.includes(i)} onClick={() => toggleInterest(i)}>{i}</button>
          ))}
        </div>
        <div className="pln-form">
          <Field label="Food you love (commas)" hint={unusedHint('foodLikes')}><TextInput value={words('foodLikes')} onChange={(e) => type('foodLikes', e.target.value)} /></Field>
          <Field label="Food to avoid (commas)"><TextInput value={words('foodDislikes')} onChange={(e) => type('foodDislikes', e.target.value)} /></Field>
          <Field label="Usual spend for an outing (£)" hint={unusedHint('usualSpendMinor')} error={errors.usualSpendMinor}><TextInput inputMode="decimal" value={figure('usualSpendMinor', draft.usualSpendMinor === null ? null : draft.usualSpendMinor / 100)} onChange={(e) => type('usualSpendMinor', e.target.value)} /></Field>
          <Field label="Longest journey each way (minutes)" error={errors.maxTravelMinutes}><TextInput inputMode="numeric" value={figure('maxTravelMinutes', draft.maxTravelMinutes)} onChange={(e) => type('maxTravelMinutes', e.target.value)} /></Field>
          <Field label="Getting about">
            <Select value={draft.transport ?? ''} onChange={(e) => set({ transport: (e.target.value || null) as TasteExplicit['transport'] })}>
              <option value="">No preference</option><option value="car">Car</option><option value="public-transport">Bus or train</option><option value="walk">On foot</option><option value="cycle">Bike</option>
            </Select>
          </Field>
          <Field label="Crowds">
            <Select value={draft.crowds ?? ''} onChange={(e) => set({ crowds: (e.target.value || null) as TasteExplicit['crowds'] })}>
              <option value="">No preference</option><option value="avoid">Rather avoid</option><option value="dont-mind">Don’t mind</option>
            </Select>
          </Field>
          <Field label="Energy" hint={`${UNUSED_ANSWERS.energy.map((e) => ENERGY[e]).join(' and ')}: ${NOT_USED_YET.toLowerCase()}.`}>
            <Select value={draft.energy ?? ''} onChange={(e) => set({ energy: (e.target.value || null) as TasteExplicit['energy'] })}>
              <option value="">No preference</option>
              {Object.entries(ENERGY).map(([value, words]) => <option key={value} value={value}>{words}</option>)}
            </Select>
          </Field>
          <Field label="Comfortable walking (km)" hint={unusedHint('walkingKm')} error={errors.walkingKm}><TextInput inputMode="decimal" value={figure('walkingKm', draft.walkingKm)} onChange={(e) => type('walkingKm', e.target.value)} /></Field>
          <Field label="Memberships, names only (commas)" hint={unusedHint('memberships', 'For example National Trust.')}><TextInput value={words('memberships')} onChange={(e) => type('memberships', e.target.value)} /></Field>
          <Field label="Weekly routines (commas)" hint={unusedHint('routines', 'For example “swimming on Saturday mornings”.')}><TextInput value={words('routines')} onChange={(e) => type('routines', e.target.value)} /></Field>
        </div>
        <div className="pln-needs" role="group" aria-label="Access needs (optional)">
          {(['step-free', 'seating', 'quiet-space', 'accessible-toilet', 'short-walks'] as const).map((n) => (
            <Checkbox key={n} checked={draft.accessNeeds.includes(n)} onChange={(v) => set({ accessNeeds: v ? [...draft.accessNeeds, n] : draft.accessNeeds.filter((x) => x !== n) })} label={tickLabel(n.replace('-', ' '), UNUSED_ANSWERS.accessNeeds.includes(n))} />
          ))}
          <Checkbox checked={draft.pets === true} onChange={(v) => set({ pets: v })} label={tickLabel('Often bring a dog', UNUSED_ANSWERS.fields.includes('pets'))} />
        </div>
        <div className="pln-needs" role="group" aria-label="Seasons you love" aria-describedby={UNUSED_ANSWERS.fields.includes('seasonal') ? 'ek-seasons-unused' : undefined}>
          {UNUSED_ANSWERS.fields.includes('seasonal') && (
            <p className="pln-small pln-needs__note" id="ek-seasons-unused">Seasons you love: {NOT_USED_YET.toLowerCase()}.</p>
          )}
          {(['spring', 'summer', 'autumn', 'winter'] as const).map((n) => (
            <Checkbox key={n} checked={draft.seasonal.includes(n)} onChange={(v) => set({ seasonal: v ? [...draft.seasonal, n] : draft.seasonal.filter((x) => x !== n) })} label={n} />
          ))}
        </div>
        <div className="pln-actions">
          <Button variant="primary" loading={save.isPending} onClick={() => saveTold({}, () => toast('Saved', 'success'))}>Save</Button>
        </div>
      </section>

      {pq.data && (
        <section className="pln-section" aria-labelledby="ek-proactive">
          <h2 id="ek-proactive" className="pln-h">Suggestions from Ember</h2>
          {!pq.data.enabled ? (
            <p className="pln-small">Switched off for the household.</p>
          ) : (
            <div className="pln-form">
              <Field label="How often">
                <Select value={pq.data.frequency} onChange={(e) => savePrefs.mutate({ frequency: e.target.value as 'off' | 'weekly' | 'fortnightly' })}>
                  <option value="weekly">At most once a week</option><option value="fortnightly">At most once a fortnight</option><option value="off">Never</option>
                </Select>
              </Field>
              <QuietTime label="Quiet from" saved={pq.data.quietStart} onSave={(quietStart) => savePrefs.mutateAsync({ quietStart })} />
              <QuietTime label="Quiet until" saved={pq.data.quietEnd} onSave={(quietEnd) => savePrefs.mutateAsync({ quietEnd })} />
              <Switch checked={pq.data.notify} onChange={(v) => savePrefs.mutate({ notify: v })} label="Also send a notification" description="Off: suggestions only appear in the app, on Today and in Discover." />
            </div>
          )}
        </section>
      )}

      <section className="pln-section" aria-labelledby="ek-how">
        <h2 id="ek-how" className="pln-h">How this works</h2>
        <ul className="pln-small">
          <li><strong>What you told Ember</strong> always counts most and stays until you change it.</li>
          <li><strong>Trip and plan settings</strong> (a dog on one outing, a budget for one day) apply to that plan only and never change this page.</li>
          <li><strong>What Ember picked up</strong> is a guess from your own activity in Homewick. Doing nothing is never read as a dislike, and “too expensive” changes price, not what you like.</li>
          <li>Group plans combine only what each person going allows. Nobody sees who said no to something.</li>
          <li>All of this stays on your Homewick server. AI providers and Homewick Cloud never receive it.</li>
          <li>{t.retention}</li>
        </ul>
      </section>
    </div>
  );
}
