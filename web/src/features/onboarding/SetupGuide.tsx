import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import clsx from 'clsx';
import { ArrowLeft, ArrowRight, Check, CircleCheck, PartyPopper } from 'lucide-react';
import type { FeatureId, OnboardingStepId } from '@homewick/shared';
import { Button, Card, EmptyState, LoadingBlock } from '../../ui';
import { useOnboarding, useUpdateOnboarding } from './api';
import { ErrorNote, Notice, UnsavedFormContext, type UnsavedForm } from '../settings/components';
import { PlusBadge, PlusNotice, useLicence } from '../../lib/licence';
import { AreasSection } from '../settings/AreasSection';
import { FamilySection } from '../settings/FamilySection';
import { HouseholdSection } from '../settings/HouseholdSection';
import { STEPS } from './steps';
import { DietaryStep, EmberStep, IntegrationsStep, PetsStep, PropertyStep, VehiclesStep } from './StepAreas';
import { isRefusal } from '../../lib/api';
import './onboarding.css';

/** Steps that need Homewick Plus to add anything (on Free they can be looked at and skipped). */
const STEP_FEATURE: Partial<Record<OnboardingStepId, FeatureId>> = { property: 'house.property', vehicles: 'vehicles.manage' };

/** Settings → Finish setting up: one short step at a time, each skippable, picking up where it was left. */
export function SetupGuide() {
  const q = useOnboarding();
  const update = useUpdateOnboarding();
  const navigate = useNavigate();
  const licence = useLicence();
  const [viewing, setViewing] = useState<OnboardingStepId | null>(null);
  // The step's form with changes not saved yet (Your household): "Done, next" saves them first.
  const unsaved = useRef<UnsavedForm | null>(null);
  const needsPlus = (id: OnboardingStepId) => {
    const f = STEP_FEATURE[id];
    return Boolean(f && licence.data && licence.data.features[f] !== 'full');
  };

  // Back from Google's sign-in (?google=…): reopen "Connect services". Otherwise start at the first step
  // still to do (or the first step, when everything is done).
  const [params] = useSearchParams();
  const fromGoogle = params.has('google');
  useEffect(() => {
    if (q.data && viewing === null) setViewing(fromGoogle && q.data.steps.some((x) => x.id === 'integrations') ? 'integrations' : (q.data.current ?? q.data.steps[0]?.id ?? null));
  }, [q.data, viewing, fromGoogle]);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [viewing]);

  if (q.isLoading) return <LoadingBlock />;
  if (!q.data || isRefusal(q.error)) return <ErrorNote message={q.error?.message} onRetry={() => q.refetch()} />;
  const s = q.data;
  const index = Math.max(0, s.steps.findIndex((x) => x.id === viewing));
  const step = s.steps[index];
  if (!step) return <EmptyState title="Nothing to set up" />;
  const def = STEPS[step.id];
  const done = s.steps.filter((x) => x.state !== 'todo').length;
  const allDone = s.current === null;

  /** Leaving a step with unsaved changes some other way than "Done, next": ask first. */
  const mayLeave = () => !unsaved.current?.dirty || window.confirm('You have unsaved changes on this step. Leave without saving them?');
  const go = (id: OnboardingStepId | undefined) => id && mayLeave() && setViewing(id);
  const mark = async (state: 'done' | 'skipped') => {
    if (unsaved.current?.dirty) {
      if (state === 'done') {
        // "Done" means done: save what was changed, and stay here if it can't be saved.
        if (!(await unsaved.current.save())) return;
      } else if (!mayLeave()) return;
    }
    update.mutate(
      { step: step.id, state },
      {
        onSuccess: (next) => {
          // The last step ends the guide: back to Today.
          if (index === next.steps.length - 1) {
            navigate('/');
            return;
          }
          // On to the next step still to do after this one, else the next one along.
          const after = next.steps.slice(index + 1).find((x) => x.state === 'todo') ?? next.steps[index + 1];
          if (after) setViewing(after.id);
        },
      },
    );
  };

  return (
    <div className="onb">
      <div className="onb-progress" aria-label={`${done} of ${s.steps.length} steps done`}>
        <ol className="onb-dots">
          {s.steps.map((x, i) => (
            <li key={x.id}>
              <button
                type="button"
                className={clsx('onb-dot', x.state === 'done' && 'onb-dot--done', x.state === 'skipped' && 'onb-dot--skipped', i === index && 'onb-dot--current')}
                // Starts with the number it shows, so "click 2" works with voice control.
                aria-label={`${i + 1}: ${STEPS[x.id].title}${x.state === 'done' ? ', done' : x.state === 'skipped' ? ', skipped' : ''}${needsPlus(x.id) ? ', needs Plus' : ''}`}
                aria-current={i === index ? 'step' : undefined}
                onClick={() => go(x.id)}
              >
                {x.state === 'done' ? <Check size={14} /> : i + 1}
              </button>
            </li>
          ))}
        </ol>
        <span className="muted onb-count">
          {done} of {s.steps.length} done
        </span>
      </div>

      {allDone && index === 0 && (
        <Notice tone="success" icon={<PartyPopper size={18} />} title="All set up">
          Every step is done or skipped.
        </Notice>
      )}

      <Card className="onb-step">
        <div className="onb-step__head">
          <span className="onb-step__icon" aria-hidden>
            <def.icon size={24} />
          </span>
          <div>
            <p className="onb-step__eyebrow muted">
              Step {index + 1} of {s.steps.length}
              {step.state === 'done' && ' · done'}
              {step.state === 'skipped' && ' · skipped'}
            </p>
            <h2 className="onb-step__title">
              {def.title} {needsPlus(step.id) && <PlusBadge />}
            </h2>
          </div>
        </div>
        {def.intro && <p className="onb-step__intro">{def.intro}</p>}
        {step.hasData && def.hasDataNote && (
          <p className="onb-step__has">
            <CircleCheck size={16} aria-hidden /> {def.hasDataNote}
          </p>
        )}
      </Card>

      {needsPlus(step.id) && (
        <PlusNotice feature={STEP_FEATURE[step.id]!} compact>
          Needs Plus. You can skip this step.
        </PlusNotice>
      )}

      <UnsavedFormContext.Provider value={unsaved}>
        <StepBody id={step.id} />
      </UnsavedFormContext.Provider>

      <div className="onb-actions">
        <Button variant="ghost" icon={<ArrowLeft size={18} />} disabled={index === 0} onClick={() => go(s.steps[index - 1]?.id)}>
          Back
        </Button>
        <span className="onb-actions__right">
          <Button variant="ghost" disabled={update.isPending} onClick={() => void mark('skipped')}>
            Skip
          </Button>
          <Button variant="primary" icon={<ArrowRight size={18} />} loading={update.isPending} onClick={() => void mark('done')}>
            {index === s.steps.length - 1 ? 'Finish' : 'Done, next'}
          </Button>
        </span>
      </div>
    </div>
  );
}

/** The step's own content, always in place: each step reuses the area's own screens and forms. */
function StepBody({ id }: { id: OnboardingStepId }) {
  if (id === 'household') return <HouseholdSection />;
  if (id === 'family') return <FamilySection />;
  if (id === 'areas') return <AreasSection />;
  if (id === 'permissions') return <Permissions />;
  if (id === 'property') return <PropertyStep />;
  if (id === 'vehicles') return <VehiclesStep />;
  if (id === 'pets') return <PetsStep />;
  if (id === 'dietary') return <DietaryStep />;
  if (id === 'ember') return <EmberStep />;
  if (id === 'integrations') return <IntegrationsStep />;
  return null;
}

const ROLES: { who: string; can: string }[] = [
  { who: 'Admin', can: 'Everything, including Settings, adding people and backups.' },
  { who: 'Grown-up', can: 'Everything for the family, except surprises for them.' },
  { who: 'Child', can: 'The calendar, lists, chores and plans. No money, private documents or surprises.' },
  { who: 'Wall display', can: 'Shows the day. Sees nothing private and changes no settings.' },
];

function Permissions() {
  return (
    <Card className="onb-roles">
      <dl>
        {ROLES.map((r) => (
          <div key={r.who} className="onb-roles__row">
            <dt>{r.who}</dt>
            <dd>{r.can}</dd>
          </div>
        ))}
      </dl>
      <p className="muted onb-small">Change anyone’s role in Settings → Family.</p>
    </Card>
  );
}
