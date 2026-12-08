import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import clsx from 'clsx';
import { Check, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { Button, EmptyState, LoadingBlock, Page, toast, toastError } from '../../ui';
import { useMarkCooked, useRecipe } from './api';
import { ingredientText } from './format';
import { Stepper } from './parts';

/** Keep the screen on while cooking, where the browser allows it. Quietly does nothing otherwise. */
function useStayAwake() {
  useEffect(() => {
    type Lock = { release(): Promise<void> };
    const wakeLock = (navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<Lock> } }).wakeLock;
    if (!wakeLock) return;
    let lock: Lock | null = null;
    let gone = false;
    const ask = () => {
      if (document.visibilityState !== 'visible') return;
      wakeLock
        .request('screen')
        .then((l) => {
          if (gone) void l.release().catch(() => undefined);
          else lock = l;
        })
        .catch(() => undefined);
    };
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => {
      gone = true;
      document.removeEventListener('visibilitychange', ask);
      void lock?.release().catch(() => undefined);
    };
  }, []);
}

/** Cook mode: the ingredients to tick off, then one step at a time in big text. */
export function CookMode() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { isDisplay } = useAuth();
  const recipe = useRecipe(id);
  const cooked = useMarkCooked();
  const asked = Number(params.get('servings'));
  const [servings, setServings] = useState<number | null>(Number.isInteger(asked) && asked > 0 && asked <= 100 ? asked : null);
  /** 0 = getting ready; 1…n = steps; n + 1 = finished. */
  const [at, setAt] = useState(0);
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  useStayAwake();

  const r = recipe.data;
  const back = () => navigate(`/meals/recipes/${id}`);

  if (recipe.isLoading) {
    return (
      <Page title="Cook" className="meals">
        <LoadingBlock label="Fetching the recipe…" />
      </Page>
    );
  }
  if (!r) {
    return (
      <Page title="Cook" className="meals">
        <EmptyState icon="📖" title="That recipe is not here" action={<Button onClick={() => navigate('/meals/recipes')}>Back to recipes</Button>} />
      </Page>
    );
  }

  const makes = servings ?? r.servings;
  const factor = makes / r.servings;
  const total = r.steps.length;
  const done = at > total;
  const finish = () => {
    if (isDisplay) return back();
    cooked.mutate(r.id, {
      onSuccess: () => {
        toast('Noted — cooked today. Enjoy!', 'success');
        back();
      },
      onError: toastError,
    });
  };

  return (
    <Page
      title={r.title}
      subtitle={at === 0 ? 'Get everything out first' : done ? 'All done' : `Step ${at} of ${total}`}
      className="meals meals-cook"
      actions={
        <Button icon={<X size={18} />} onClick={back}>
          Stop cooking
        </Button>
      }
    >
      <div className="meals-cook__progress" role="progressbar" aria-valuemin={0} aria-valuemax={total + 1} aria-valuenow={Math.min(at, total + 1)} aria-label="How far through the recipe">
        <span style={{ width: `${(Math.min(at, total + 1) / (total + 1)) * 100}%` }} />
      </div>

      {at === 0 && (
        <div className="meals-cook__panel">
          <div className="meals-sheet__row">
            <div className="meals-sheet__label">
              <strong>How many are you cooking for?</strong>
              <span className="muted">{makes === r.servings ? `The recipe is for ${r.servings}` : `Amounts are scaled from ${r.servings}`}</span>
            </div>
            <Stepper label="Servings" value={makes} max={100} onChange={setServings} />
          </div>
          {r.ingredients.length === 0 ? (
            <p className="muted">No ingredients written down for this one.</p>
          ) : (
            <ul className="meals-cook__ingredients">
              {r.ingredients.map((ing, i) => {
                const t = ingredientText(ing, factor);
                const on = ticked.has(i);
                return (
                  <li key={i}>
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={on}
                      className={clsx(on && 'is-on')}
                      onClick={() =>
                        setTicked((old) => {
                          const next = new Set(old);
                          if (on) next.delete(i);
                          else next.add(i);
                          return next;
                        })
                      }
                    >
                      <span className="meals-cook__box" aria-hidden>
                        {on && <Check size={18} strokeWidth={3} />}
                      </span>
                      <span>
                        {t.amount && <strong>{t.amount} </strong>}
                        {t.name}
                        {t.note && <span className="muted">, {t.note}</span>}
                        {ing.optional && <span className="muted"> (optional)</span>}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {at > 0 && !done && (
        <div className="meals-cook__panel meals-cook__step" aria-live="polite">
          <span className="meals-cook__number">{at}</span>
          <p>{r.steps[at - 1]}</p>
        </div>
      )}

      {done && (
        <div className="meals-cook__panel meals-cook__done">
          <span className="meals-cook__emoji" aria-hidden>
            🎉
          </span>
          <h2>That’s it — enjoy!</h2>
          <p className="muted">{isDisplay ? '' : 'Tell Homewick you cooked it and it will remember when you last had it.'}</p>
        </div>
      )}

      <div className="meals-cook__nav">
        <Button size="lg" icon={<ChevronLeft size={20} />} disabled={at === 0} onClick={() => setAt(at - 1)}>
          Back
        </Button>
        {done ? (
          <Button size="lg" variant="primary" icon={<Check size={20} />} onClick={finish} loading={cooked.isPending}>
            {isDisplay ? 'Finish' : 'We cooked this'}
          </Button>
        ) : (
          <Button size="lg" variant="primary" onClick={() => setAt(at + 1)}>
            {at === 0 ? (total ? 'Start cooking' : 'Finish') : at === total ? 'Finish' : 'Next step'} <ChevronRight size={20} aria-hidden />
          </Button>
        )}
      </div>
    </Page>
  );
}
