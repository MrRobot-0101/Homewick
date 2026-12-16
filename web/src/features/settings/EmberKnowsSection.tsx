import { useEffect, useState } from 'react';
import { Pin, PinOff, Trash2 } from 'lucide-react';
import type { InferredTopic, TasteExplicit } from '@homewick/shared';
import { Button, Checkbox, confirmDialog, Field, LoadingBlock, Select, Switch, TextInput, toast } from '../../ui';
import { useProactiveSettings, useTaste, useTasteChange } from '../discover/plan/data';
import '../discover/plan/plan.css';

const INTEREST_CHOICES = ['Wildlife', 'Walks', 'Beaches', 'Museums', 'History', 'Food', 'Markets', 'Making things', 'Theatre', 'Films', 'Swimming', 'Stargazing', 'Gardens', 'Sport'];
const STRENGTH: Record<InferredTopic['strength'], string> = { light: 'A little', some: 'Some', strong: 'A lot' };
const FROM: Record<InferredTopic['from'][number], string> = { opened: 'ideas you opened', saved: 'things you saved', calendar: 'your calendar', feedback: 'how outings went', plans: 'your plans' };
const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

/** Settings → What Ember knows about me. Everything here is the member's own; admins do not see it. */
export function EmberKnowsSection() {
  const taste = useTaste();
  const { save, act } = useTasteChange();
  const { q: pq, save: savePrefs } = useProactiveSettings();
  const [draft, setDraft] = useState<TasteExplicit | null>(null);
  useEffect(() => {
    if (taste.data && !draft) setDraft(taste.data.explicit);
  }, [taste.data, draft]);
  if (taste.isPending || !draft) return <LoadingBlock />;
  if (!taste.data) return null;
  const t = taste.data;
  const set = (p: Partial<TasteExplicit>) => setDraft({ ...draft, ...p });
  const toggleInterest = (i: string) => set({ interests: draft.interests.includes(i) ? draft.interests.filter((x) => x !== i) : [...draft.interests, i] });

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
            <Button variant="primary" size="sm" onClick={() => save.mutate({ explicit: draft, onboarded: true })}>Save</Button>
            <Button variant="ghost" size="sm" onClick={() => save.mutate({ explicit: {}, onboarded: true })}>Skip</Button>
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
          <Field label="Food you love (commas)"><TextInput value={draft.foodLikes.join(', ')} onChange={(e) => set({ foodLikes: list(e.target.value) })} /></Field>
          <Field label="Food to avoid (commas)"><TextInput value={draft.foodDislikes.join(', ')} onChange={(e) => set({ foodDislikes: list(e.target.value) })} /></Field>
          <Field label="Usual spend for an outing (£)"><TextInput inputMode="decimal" value={draft.usualSpendMinor === null ? '' : String(draft.usualSpendMinor / 100)} onChange={(e) => set({ usualSpendMinor: e.target.value ? Math.round(Number(e.target.value) * 100) || 0 : null })} /></Field>
          <Field label="Longest journey each way (minutes)"><TextInput inputMode="numeric" value={draft.maxTravelMinutes ?? ''} onChange={(e) => set({ maxTravelMinutes: e.target.value ? Number(e.target.value) : null })} /></Field>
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
          <Field label="Energy">
            <Select value={draft.energy ?? ''} onChange={(e) => set({ energy: (e.target.value || null) as TasteExplicit['energy'] })}>
              <option value="">No preference</option><option value="easy">Easy-going</option><option value="moderate">Moderate</option><option value="active">Active</option>
            </Select>
          </Field>
          <Field label="Comfortable walking (km)"><TextInput inputMode="decimal" value={draft.walkingKm ?? ''} onChange={(e) => set({ walkingKm: e.target.value ? Number(e.target.value) : null })} /></Field>
          <Field label="Memberships, names only (commas)" hint="For example National Trust. Ember suggests checking them only when relevant."><TextInput value={draft.memberships.join(', ')} onChange={(e) => set({ memberships: list(e.target.value) })} /></Field>
          <Field label="Weekly routines (commas)" hint="For example “swimming on Saturday mornings”."><TextInput value={draft.routines.join(', ')} onChange={(e) => set({ routines: list(e.target.value) })} /></Field>
        </div>
        <div className="pln-needs" role="group" aria-label="Access needs (optional)">
          {(['step-free', 'seating', 'quiet-space', 'accessible-toilet', 'short-walks'] as const).map((n) => (
            <Checkbox key={n} checked={draft.accessNeeds.includes(n)} onChange={(v) => set({ accessNeeds: v ? [...draft.accessNeeds, n] : draft.accessNeeds.filter((x) => x !== n) })} label={n.replace('-', ' ')} />
          ))}
          <Checkbox checked={draft.pets === true} onChange={(v) => set({ pets: v })} label="Often bring a dog" />
        </div>
        <div className="pln-needs" role="group" aria-label="Seasons you love">
          {(['spring', 'summer', 'autumn', 'winter'] as const).map((n) => (
            <Checkbox key={n} checked={draft.seasonal.includes(n)} onChange={(v) => set({ seasonal: v ? [...draft.seasonal, n] : draft.seasonal.filter((x) => x !== n) })} label={n} />
          ))}
        </div>
        <div className="pln-actions">
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate({ explicit: draft }, { onSuccess: () => toast('Saved', 'success') })}>Save</Button>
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
              <Field label="Quiet from"><TextInput type="time" value={pq.data.quietStart} onChange={(e) => savePrefs.mutate({ quietStart: e.target.value })} /></Field>
              <Field label="Quiet until"><TextInput type="time" value={pq.data.quietEnd} onChange={(e) => savePrefs.mutate({ quietEnd: e.target.value })} /></Field>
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
