import { Link } from 'react-router-dom';
import { ArrowRight, Sparkles, X } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { Card, IconButton, toast } from '../../ui';
import { useOnboarding, useUpdateOnboarding } from './api';
import { STEPS } from './steps';
import './onboarding.css';

/** "Finish setting up" on Today: admins only, until every step is done or skipped, or it is dismissed. */
export function FinishSettingUpCard() {
  const { isAdmin } = useAuth();
  const q = useOnboarding(isAdmin);
  const update = useUpdateOnboarding();
  const s = q.data;
  if (!isAdmin || !s || s.finished || !s.current) return null;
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
      <IconButton label="Hide this" size="sm" onClick={() => update.mutate({ dismissed: true }, { onSuccess: () => toast('Hidden. You can finish setting up any time in Settings.') })}>
        <X size={18} />
      </IconButton>
    </Card>
  );
}
