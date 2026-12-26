import { useState } from 'react';
import { format } from 'date-fns';
import { Link } from 'react-router-dom';
import { ChevronDown, Flag, History, PencilLine, Plus, Trophy, Undo2, X } from 'lucide-react';
import type { ChallengeTemplate } from '@homewick/shared';
import { useAuth } from '../../../lib/auth';
import { useModuleEnabled } from '../../../shell/areas';
import { Button, Card, Select, TextInput } from '../../../ui';
import { planDay, titleWithoutDay, draftToContinue } from './format';
import { useChallengeChange, useChallenges, useMemories, usePlans } from './data';
import { PlanStart } from './PlanStart';
import './plan.css';

/** A plan the person started and has not put on the calendar: one tap to carry on, with its day and title. */
function ContinuePlan() {
  const plans = usePlans();
  const draft = draftToContinue(plans.data ?? [], format(new Date(), 'yyyy-MM-dd'));
  if (!draft) return null;
  return (
    <Link to={`/discover/plan/${draft.id}`} className="pln-continue">
      <PencilLine size={18} aria-hidden="true" />
      <span>
        <strong>Continue your plan</strong>
        <small>{planDay(draft.date)} · {titleWithoutDay(draft.title)}</small>
      </span>
    </Link>
  );
}

const STATUS_WORD = { draft: 'Draft', shared: 'Shared', confirmed: 'On the calendar', cancelled: 'Cancelled', done: 'Done' } as const;

function YourPlans() {
  const plans = usePlans();
  const list = (plans.data ?? []).filter((p) => p.status !== 'cancelled').slice(0, 8);
  if (!list.length) return null;
  return (
    <section className="pln-section" aria-labelledby="pln-yours">
      <h2 id="pln-yours" className="pln-h">Your plans</h2>
      <ul className="pln-list">
        {list.map((p) => (
          <li key={p.id}>
            <Link to={`/discover/plan/${p.id}`} className="pln-listitem">
              <strong>{p.title}</strong>
              <span>{planDay(p.date)} · {STATUS_WORD[p.status]}{p.feedbackDue ? ' · how did it go?' : ''}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

const TEMPLATES: { value: ChallengeTemplate; label: string }[] = [
  { value: 'twelve-dates', label: '12 dates this year' },
  { value: 'explore-your-county', label: 'Explore your county' },
  { value: 'ten-free-outings', label: 'Ten free family outings' },
  { value: 'seasonal-adventures', label: 'An adventure every season' },
  { value: 'milestones', label: 'Our milestone list' },
  { value: 'custom', label: 'Something else' },
];

export function Challenges() {
  const { role } = useAuth();
  const challenges = useChallenges();
  const change = useChallengeChange();
  const [template, setTemplate] = useState<ChallengeTemplate>('ten-free-outings');
  const [title, setTitle] = useState('');
  const [tick, setTick] = useState<Record<string, string>>({});
  const all = challenges.data ?? [];
  const shown = all.filter((c) => !c.dismissed);
  const hidden = all.filter((c) => c.dismissed);
  return (
    <details className="pln-fold">
      <summary id="pln-challenges" className="pln-fold__summary">
        <Trophy size={18} aria-hidden="true" /> Family challenges · {shown.length} active
        <ChevronDown size={16} aria-hidden="true" className="pln-fold__chev" />
      </summary>
      <p className="pln-small">Progress counts outings you mark “We went”, and anything you tick yourselves. Nothing is shared outside the household.</p>
      <ul className="pln-challenges">
        {shown.map((c) => (
          <li key={c.id}>
            <Card className="pln-challenge">
              <div className="pln-challenge__head">
                <strong>{c.title}</strong>
                <span>{c.scope === 'personal' ? 'Just you' : 'Household'}</span>
                {c.canManage !== false && (
                  <button type="button" className="h-iconbtn h-iconbtn--ghost h-iconbtn--sm" aria-label={`Hide ${c.title}`} onClick={() => change.patch.mutate({ id: c.id, patch: { dismissed: true } })}>
                    <X size={16} />
                  </button>
                )}
              </div>
              <progress max={c.target} value={Math.min(c.progress, c.target)} aria-label={`${c.progress} of ${c.target}`} />
              <p className="pln-small">
                {c.progress} of {c.target}
                {c.completedAt ? ' · done!' : ''} · {c.rule}
              </p>
              {c.entries.length > 0 && (
                <ul className="pln-entries">
                  {c.entries.slice(-5).map((e) => (
                    <li key={e.id}>
                      {e.title} <small>{planDay(e.date)}</small>
                      {e.source === 'manual' && c.canManage !== false && (
                        <Button size="sm" variant="ghost" icon={<Undo2 size={16} />} onClick={() => change.untick.mutate({ id: c.id, entryId: e.id })}>
                          Undo
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <form
                className="pln-tick"
                onSubmit={(e) => {
                  e.preventDefault();
                  // One at a time, so that one tick counts once.
                  if (!tick[c.id]?.trim() || change.tick.isPending) return;
                  change.tick.mutate({ id: c.id, title: tick[c.id]! }, { onSuccess: () => setTick({ ...tick, [c.id]: '' }) });
                }}
              >
                <TextInput aria-label={`Tick off something for ${c.title}`} placeholder="Tick something off" value={tick[c.id] ?? ''} onChange={(e) => setTick({ ...tick, [c.id]: e.target.value })} />
                <Button type="submit" size="sm" disabled={change.tick.isPending}>Add</Button>
              </form>
            </Card>
          </li>
        ))}
      </ul>
      {hidden.some((c) => c.canManage !== false) && (
        <p className="pln-small">
          Hidden:{' '}
          {hidden.filter((c) => c.canManage !== false).map((c) => (
            <button key={c.id} type="button" className="dsc-textlink" onClick={() => change.patch.mutate({ id: c.id, patch: { dismissed: false } })}>
              {c.title} (show again)
            </button>
          ))}
        </p>
      )}
      <form
        className="pln-newchallenge"
        onSubmit={(e) => {
          e.preventDefault();
          change.create.mutate({ template, title: title.trim() || undefined, scope: role === 'child' ? 'personal' : undefined }, { onSuccess: () => setTitle('') });
        }}
      >
        <Select aria-label="Challenge" value={template} onChange={(e) => setTemplate(e.target.value as ChallengeTemplate)}>
          {TEMPLATES.filter((t) => role !== 'child' || t.value !== 'twelve-dates').map((t) => (
            <option key={t.value} value={t.value}>{t.label}</option>
          ))}
        </Select>
        <TextInput aria-label="Your own name for it (optional)" placeholder="Name it (optional)" value={title} onChange={(e) => setTitle(e.target.value)} />
        <Button type="submit" icon={<Plus size={16} />} loading={change.create.isPending}>
          Start
        </Button>
      </form>
    </details>
  );
}

function Memories() {
  const photosOn = useModuleEnabled()('photos');
  const [range, setRange] = useState<'all' | 'year'>('year');
  const memories = useMemories(range);
  const list = memories.data ?? [];
  return (
    <details className="pln-fold">
      <summary id="pln-memories" className="pln-fold__summary">
        <History size={18} aria-hidden="true" /> {range === 'year' ? 'Our year together' : 'Remember when'}
        <ChevronDown size={16} aria-hidden="true" className="pln-fold__chev" />
      </summary>
      <div className="pln-chips">
        <button type="button" className={`h-chip h-chip--clickable${range === 'year' ? ' is-selected' : ''}`} aria-pressed={range === 'year'} onClick={() => setRange('year')}>This year</button>
        <button type="button" className={`h-chip h-chip--clickable${range === 'all' ? ' is-selected' : ''}`} aria-pressed={range === 'all'} onClick={() => setRange('all')}>All outings</button>
      </div>
      {!list.length ? (
        <p className="pln-small">Outings you mark “We went” appear here, for you only.</p>
      ) : (
        <ul className="pln-list">
          {list.map((m) => (
            <li key={m.planId} className="pln-memory">
              <strong>{m.title}</strong> <small>{planDay(m.date)}</small>
              {m.memory && <p>{m.memory}</p>}
              {m.albumId && photosOn && <Link to={`/photos/${m.albumId}`}>Photos</Link>}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

export function PlanHub() {
  const occasionsOn = useModuleEnabled()('occasions');
  return (
    <div className="pln-hub">
      <PlanStart />
      <ContinuePlan />
      <YourPlans />
      <Challenges />
      <Memories />
      <p className="pln-small">
        {occasionsOn && (
          <>
            <Flag size={14} aria-hidden="true" /> Bucket list ideas live in <Link to="/occasions/bucket">Occasions</Link>.{' '}
          </>
        )}
        What Ember has learned about you is in <Link to="/settings/ember-knows">Settings</Link>.
      </p>
    </div>
  );
}
