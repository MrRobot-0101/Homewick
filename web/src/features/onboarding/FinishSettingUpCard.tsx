import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Sparkles, X } from 'lucide-react';
import type { OnboardingState } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { Card, IconButton, toast } from '../../ui';
import { useOnboarding, useUpdateOnboarding } from './api';
import { SetupChecklist } from './SetupChecklist';
import { STEPS } from './steps';
import './onboarding.css';

/**
 * "Finish setting up" on Today, for admins only. A new household gets the short checklist. One that was set up before
 * the checklist existed keeps the card it had: the guide's next step, until every step is done or skipped.
 * `children` are the cards about installing the app and notifications. The checklist has both, so they wait until it
 * has gone, and until it is known whether there is one.
 */
export function FinishSettingUpCard({ children }: { children?: ReactNode }) {
  const { isAdmin } = useAuth();
  const q = useOnboarding(isAdmin, true);
  if (!isAdmin) return <>{children}</>;
  if (q.isLoading) return null;
  if (q.data?.checklist) return <SetupChecklist list={q.data.checklist} />;
  return (
    <>
      {q.data && <NextStepCard s={q.data} />}
      {children}
    </>
  );
}

function NextStepCard({ s }: { s: OnboardingState }) {
  const update = useUpdateOnboarding();
  if (s.finished || !s.current) return null;
  const done = s.steps.filter((x) => x.state !== 'todo').length;
  const next = STEPS[s.current];

  return (
    <Card className="onb-card">
      <span className="onb-card__icon" aria-hidden>
        <Sparkles size={20} />
      </span>
      <Link to="/settings/setup" className="onb-card__main">
        <strong>Finish setting up</strong>
        <span className="muted">
          Next: {next.title.toLowerCase()} · {done} of {s.steps.length} done
        </span>
      </Link>
      <ArrowRight size={18} className="onb-card__arrow" aria-hidden />
      <IconButton label="Hide this" size="sm" onClick={() => update.mutate({ dismissed: true }, { onSuccess: () => toast('Hidden. Finish any time in Settings.') })}>
        <X size={18} />
      </IconButton>
    </Card>
  );
}
