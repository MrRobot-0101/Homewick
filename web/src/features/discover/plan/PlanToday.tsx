import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Sparkles } from 'lucide-react';
import type { PlanRequestPatch } from '@homewick/shared';
import { useAuth } from '../../../lib/auth';
import { Button, TextInput } from '../../../ui';
import { usePlans, useProactive, useProactiveAct, useStartPlan } from './data';
import './plan.css';

/**
 * Plan my day on Today: a sentence box, at most one proactive suggestion, and a gentle "how did it go?".
 * Personal, so never on a wall display.
 */
export function PlanToday() {
  const { me, isDisplay } = useAuth();
  const nav = useNavigate();
  const [text, setText] = useState('');
  const proactive = useProactive();
  const act = useProactiveAct();
  const start = useStartPlan();
  const plans = usePlans();
  if (!me || isDisplay) return null;
  const due = (plans.data ?? []).find((p) => p.feedbackDue);
  const s = proactive.data;
  const plan = (request: PlanRequestPatch | null) => request && start.mutate({ request }, { onSuccess: (p) => nav(`/discover/plan/${p.id}`) });

  return (
    <div className="pln-today">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          nav(`/discover/plan${text.trim() ? `?text=${encodeURIComponent(text.trim())}` : ''}`);
        }}
        aria-label="Plan my day"
      >
        <TextInput aria-label="What would you like to do?" placeholder="Plan my day: “Saturday, two of us, £60…”" value={text} onChange={(e) => setText(e.target.value)} maxLength={500} />
        <Button type="submit" variant="secondary" icon={<Sparkles size={16} />}>
          Plan
        </Button>
      </form>
      {s && (
        <section className="pln-nudge" aria-label="A suggestion from Ember">
          <p>
            <strong>{s.title}</strong>
            <br />
            {s.reason}
          </p>
          <div className="pln-chips">
            <Button size="sm" variant="primary" loading={start.isPending} onClick={() => act.mutate({ id: s.id, action: 'show' }, { onSuccess: (r) => plan(r.request) })}>
              Show me
            </Button>
            <Button size="sm" onClick={() => act.mutate({ id: s.id, action: 'cheaper' }, { onSuccess: (r) => plan(r.request) })}>
              Cheaper
            </Button>
            <Button size="sm" onClick={() => act.mutate({ id: s.id, action: 'another-weekend' }, { onSuccess: (r) => plan(r.request) })}>
              Another weekend
            </Button>
            <Button size="sm" variant="ghost" onClick={() => act.mutate({ id: s.id, action: 'stop' })}>
              Stop suggesting this
            </Button>
          </div>
        </section>
      )}
      {due && (
        <p className="pln-small">
          How was <Link to={`/discover/plan/${due.id}`}>{due.title}</Link>? Telling Ember is optional.
        </p>
      )}
    </div>
  );
}
