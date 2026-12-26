import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import clsx from 'clsx';
import { CalendarCheck, CalendarPlus, CircleHelp, CloudRain, Dog, Eye, Footprints, PiggyBank, Share2, ThumbsDown, ThumbsUp, Trash2, Undo2, Utensils } from 'lucide-react';
import type { Plan, PlanConfirmPreview, PlanEditInput, PlanFeedbackOutcome, PlanFeedbackReason, PlanFeedbackVerdict, PlanOption, PlanRequestPatch } from '@homewick/shared';
import { api, isRefusal } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { useModuleEnabled } from '../../../shell/areas';
import { useMembers } from '../../../lib/hooks';
import { Button, Checkbox, confirmDialog, EmptyState, Field, LoadingBlock, MemberPicker, Modal, TextArea, toast, toastError } from '../../../ui';
import { format } from 'date-fns';
import { clockLabel, headCount, priceLabel } from './format';
import { useSettings, useTimeFormatter } from '../../../lib/hooks';
import { pounds, useCancelPlan, useConfirm, useConfirmPreview, useEditPlan, useFeedback, usePlan, useSharePlan, useUndoPlan, useVote } from './data';
import { ShortForm } from './PlanStart';
import { MoneyBreakdown, Timeline } from './Timeline';
import './plan.css';
import { PROVIDER_CREDITS } from '../ProviderCredits';
import { toIso } from '../format';
import { pathId } from '../../../lib/apiPath';

const STATUS: Record<Plan['status'], string> = { draft: 'Private draft', shared: 'Shared', confirmed: 'On the calendar', cancelled: 'Cancelled', done: 'Done' };
const SOURCE_WORD = { you: 'you said', profile: 'from your profile', settings: 'from settings', calendar: 'from your calendar', default: 'assumed' } as const;

function OptionCard({ plan, option, chosen, onChoose, onVote, me }: { plan: Plan; option: PlanOption; chosen: boolean; onChoose: () => void; onVote: (v: 'yes' | 'maybe' | 'no') => void; me: string | null }) {
  const v = plan.votes[option.id];
  const tf = useSettings()?.timeFormat ?? '24h';
  const shared = plan.sharedWith.length > 0;
  return (
    <li className={clsx('pln-option', chosen && 'is-chosen')}>
      <button type="button" className="pln-option__pick" aria-pressed={chosen} onClick={onChoose}>
        <strong className="pln-option__title">{option.stops.some((s) => s.hidden) ? 'Mystery day out' : option.title}</strong>
        <span className="pln-option__reason">{option.reason}</span>
        <span className="pln-option__facts">
          Leave {clockLabel(option.leaveAt, tf)} · home {clockLabel(option.returnAt, tf)} · {priceLabel(option.money, headCount(plan.request))}
          {option.money.withinBudget === 'uncertain' && ' · may fit budget'}
        </span>
      </button>
      {shared && v && me && (
        <div className="pln-votes" role="group" aria-label={`Votes for ${option.title}`}>
          <button type="button" aria-pressed={v.mine === 'yes'} onClick={() => onVote('yes')}>
            <ThumbsUp size={16} aria-hidden="true" /> Yes {v.yes > 0 && <span>{v.yes}</span>}
          </button>
          <button type="button" aria-pressed={v.mine === 'maybe'} onClick={() => onVote('maybe')}>
            <CircleHelp size={16} aria-hidden="true" /> Maybe {v.maybe > 0 && <span>{v.maybe}</span>}
          </button>
          <button type="button" aria-pressed={v.mine === 'no'} onClick={() => onVote('no')}>
            <ThumbsDown size={16} aria-hidden="true" /> Not for me
          </button>
          {/* Who said no is never shown: only how many said yes or maybe. */}
        </div>
      )}
    </li>
  );
}

function ConfirmSheet({ plan, option, preview, onClose }: { plan: Plan; option: PlanOption; preview: PlanConfirmPreview; onClose: () => void }) {
  const confirm = useConfirm(plan.id);
  const [accept, setAccept] = useState(false);
  const blocking = preview.problems.filter((p) => p.blocking);
  const warnings = preview.problems.filter((p) => !p.blocking);
  const time = useTimeFormatter();
  const fmt = (iso: string) => `${format(new Date(iso), 'EEE d MMM')}, ${time(iso)}`;
  return (
    <Modal
      open
      onClose={onClose}
      title="Add to the calendar?"
      footer={
        <Button
          variant="primary"
          icon={<CalendarCheck size={18} />}
          loading={confirm.isPending}
          disabled={blocking.length > 0 || (warnings.length > 0 && !accept)}
          onClick={() =>
            confirm.mutate(
              { version: preview.version, optionId: option.id, confirmKey: preview.confirmKey, acceptWarnings: accept },
              { onSuccess: () => { toast('On the calendar', 'success'); onClose(); } },
            )
          }
        >
          {plan.calendar.eventId ? 'Update the calendar' : 'Add to calendar'}
        </Button>
      }
    >
      <div className="pln-sheet">
        <p>
          <strong>{preview.entry.title}</strong>
          <br />
          {fmt(preview.entry.start)} to {fmt(preview.entry.end)}
          {preview.entry.location && ` · ${preview.entry.location}`}
        </p>
        <pre className="pln-entry">{preview.entry.description}</pre>
        {blocking.map((p) => (
          <p key={p.message} className="pln-problem pln-problem--blocking" role="alert">{p.message}</p>
        ))}
        {warnings.map((p) => (
          <p key={p.message} className="pln-problem">{p.message}</p>
        ))}
        {warnings.length > 0 && blocking.length === 0 && <Checkbox checked={accept} onChange={setAccept} label="I have read these and still want to add it" />}
        <p className="pln-small">This only adds a calendar entry. Nothing is booked or paid for.</p>
      </div>
    </Modal>
  );
}

const VERDICTS: { value: PlanFeedbackVerdict; label: string }[] = [
  { value: 'would-return', label: 'Would go back' },
  { value: 'liked-it', label: 'Liked it' },
  { value: 'been-before', label: 'Been before' },
  { value: 'not-for-us', label: 'Not for us' },
  { value: 'never-suggest-again', label: 'Never suggest again' },
];
const REASONS: { value: PlanFeedbackReason; label: string }[] = [
  { value: 'too-expensive', label: 'Too expensive' }, { value: 'too-far', label: 'Too far' }, { value: 'too-busy', label: 'Too busy' },
  { value: 'weather', label: 'The weather' }, { value: 'too-tiring', label: 'Too tiring' }, { value: 'not-our-thing', label: 'Not our thing' }, { value: 'closed', label: 'It was closed' },
];

const ANSWERED = { went: 'you said you went', 'didnt-go': "you said you didn't go", cancelled: 'you said it was cancelled' } as const;
/** Which verdicts make sense for an answer to "Did you go?". */
const verdictFits = (outcome: PlanFeedbackOutcome, verdict: PlanFeedbackVerdict) => outcome === 'went' || verdict === 'been-before' || verdict === 'never-suggest-again';

export function FeedbackPanel({ plan }: { plan: Plan }) {
  const fb = useFeedback(plan.id);
  const [outcome, setOutcome] = useState<PlanFeedbackOutcome | null>(null);
  const [verdict, setVerdict] = useState<PlanFeedbackVerdict | undefined>();
  const [reasons, setReasons] = useState<PlanFeedbackReason[]>([]);
  const [memory, setMemory] = useState('');
  const [again, setAgain] = useState(false);
  const mine = plan.myFeedback;
  // A server may not send the answer: all that is known then is that a done plan was gone on.
  const answered = mine ? mine.outcome : mine === undefined && plan.status === 'done' ? 'went' : null;
  // Changing your mind is allowed: the challenge count follows your last answer.
  if (answered && !again) {
    return (
      <p className="pln-note">
        Thanks: {ANSWERED[answered]}.{' '}
        <button
          type="button"
          className="dsc-textlink"
          onClick={() => {
            // The form starts from what was said before.
            setOutcome(mine?.outcome ?? null);
            setVerdict(mine?.verdict ?? undefined);
            setReasons(mine?.reasons ?? []);
            setMemory(mine?.memory ?? '');
            setAgain(true);
          }}
        >
          Change my answer
        </button>
      </p>
    );
  }
  const save = (outcome: PlanFeedbackOutcome) => {
    const chosen = verdict && verdictFits(outcome, verdict) ? verdict : undefined;
    // Unticking a verdict that was saved takes it back; one that is not on show for this answer is left alone.
    const takenBack = !chosen && !!mine?.verdict && verdictFits(outcome, mine.verdict);
    fb.mutate(
      { outcome, verdict: takenBack ? null : chosen, reasons, memory: outcome !== 'went' ? undefined : mine ? memory : memory || undefined },
      { onSuccess: () => { toast('Thanks', 'success'); setAgain(false); } },
    );
  };
  return (
    <section className="pln-feedback" aria-labelledby="pln-fb">
      <h3 id="pln-fb" className="pln-h3">How did it go? (optional)</h3>
      <div className="pln-chips" role="group" aria-label="Did you go?">
        {(['went', 'didnt-go', 'cancelled'] as const).map((o) => (
          <button key={o} type="button" className={clsx('h-chip h-chip--clickable', outcome === o && 'is-selected')} aria-pressed={outcome === o} onClick={() => setOutcome(o)}>
            {o === 'went' ? 'We went' : o === 'didnt-go' ? "Didn't go" : 'It was cancelled'}
          </button>
        ))}
      </div>
      {outcome && (
        <>
          <div className="pln-chips" role="group" aria-label="What did you think?">
            {VERDICTS.filter((v) => verdictFits(outcome, v.value)).map((v) => (
              <button key={v.value} type="button" className={clsx('h-chip h-chip--clickable', verdict === v.value && 'is-selected')} aria-pressed={verdict === v.value} onClick={() => setVerdict(verdict === v.value ? undefined : v.value)}>
                {v.label}
              </button>
            ))}
          </div>
          {verdict === 'not-for-us' && (
            <div className="pln-chips" role="group" aria-label="Why not?">
              {REASONS.map((r) => (
                <button key={r.value} type="button" className={clsx('h-chip h-chip--clickable', reasons.includes(r.value) && 'is-selected')} aria-pressed={reasons.includes(r.value)} onClick={() => setReasons(reasons.includes(r.value) ? reasons.filter((x) => x !== r.value) : [...reasons, r.value])}>
                  {r.label}
                </button>
              ))}
            </div>
          )}
          {outcome === 'went' && (
            <Field label="A memory to keep (only you see it)">
              <TextArea rows={2} maxLength={1000} value={memory} onChange={(e) => setMemory(e.target.value)} />
            </Field>
          )}
          <Button variant="primary" loading={fb.isPending} onClick={() => save(outcome)}>
            Save
          </Button>
          <p className="pln-small">A cancelled or missed outing never counts against anything.</p>
        </>
      )}
    </section>
  );
}

export function ShareSheet({ plan, onClose }: { plan: Plan; onClose: () => void }) {
  const share = useSharePlan(plan.id);
  // Only the ticks made here are kept, and laid over the list as the plan has it now.
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const ids = [...new Set([...plan.sharedWith, ...Object.keys(ticked)])].filter((id) => ticked[id] ?? true);
  const shown = ids.filter((x) => x !== plan.ownerId);
  const pick = (next: string[]) =>
    setTicked((t) => ({ ...t, ...Object.fromEntries([...shown.filter((x) => !next.includes(x)).map((x) => [x, false]), ...next.filter((x) => !shown.includes(x)).map((x) => [x, true])]) }));
  const adultsOnly = plan.request.modes.some((m) => m === 'date-night' || m === 'special-occasion');
  return (
    <Modal open onClose={onClose} title="Share with" footer={<Button variant="primary" loading={share.isPending} onClick={() => share.mutate({ version: plan.version, memberIds: ids }, { onSuccess: onClose })}>Save</Button>}>
      <MemberPicker multiple grownUpsOnly={adultsOnly} value={shown} onChange={pick} />
      <p className="pln-small">People you share with can see it, vote and suggest changes. Taking someone off hides it from them again.</p>
    </Modal>
  );
}

const EDITS: { kind: PlanEditInput['kind']; label: string; icon: JSX.Element }[] = [
  { kind: 'swap-lunch', label: 'Swap lunch', icon: <Utensils size={16} aria-hidden="true" /> },
  { kind: 'less-walking', label: 'Less walking', icon: <Footprints size={16} aria-hidden="true" /> },
  { kind: 'cheaper', label: 'Make it cheaper', icon: <PiggyBank size={16} aria-hidden="true" /> },
  { kind: 'bring-the-dog', label: 'Bring the dog', icon: <Dog size={16} aria-hidden="true" /> },
  { kind: 'rain', label: 'What if it rains?', icon: <CloudRain size={16} aria-hidden="true" /> },
];

export function PlanView() {
  const { id = '' } = useParams();
  const nav = useNavigate();
  const { me, role } = useAuth();
  const tripsOn = useModuleEnabled()('trips');
  const members = useMembers();
  const plan = usePlan(id);
  const edit = useEditPlan(id);
  const undo = useUndoPlan(id);
  const vote = useVote(id);
  const cancel = useCancelPlan(id);
  const preview = useConfirmPreview(id);
  const [message, setMessage] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [confirming, setConfirming] = useState<PlanConfirmPreview | null>(null);
  const [changing, setChanging] = useState<PlanRequestPatch | null>(null);

  if (plan.isPending) return <LoadingBlock label="Opening the plan…" />;
  if (!plan.data || isRefusal(plan.error)) return <EmptyState title="That plan is not available" body="It may have been deleted, or not shared with you." action={<Link to="/discover/plan">Start a new plan</Link>} />;
  const p = plan.data;
  const option = p.options.find((o) => o.id === p.chosenOptionId) ?? p.options[0] ?? null;
  const adult = role === 'admin' || role === 'adult';
  const owner = p.ownerId === me?.id;
  const open = p.status !== 'cancelled' && p.status !== 'done';
  // A surprise can be shown whatever has happened to the plan since.
  const surprise = adult && !!option?.stops.some((s) => s.hidden);
  // The day here, not the UTC one.
  const today = toIso(new Date());
  const run = (e: Omit<PlanEditInput, 'version'>) => edit.mutate({ ...e, version: p.version }, { onSuccess: (r) => setMessage(r.message) });
  const changed = { ...p.request, ...changing };
  const nobody = !changed.memberIds?.length && !changed.guests?.adults && !changed.guests?.children;

  return (
    <article className="pln-view" aria-labelledby="pln-title">
      <header className="pln-head">
        <div>
          <h2 id="pln-title" className="pln-h">{p.title}</h2>
          <p className="pln-status-line">
            <span className={`pln-badge pln-badge--${p.status}`}>{STATUS[p.status]}</span>
            {p.sharedWith.length > 0 && ` with ${p.sharedWith.map((m) => members.find((x) => x.id === m)?.name).filter(Boolean).join(', ')}`}
            {p.calendar.outOfDate && ' · changed since it went on the calendar'}
          </p>
        </div>
        <div className="pln-head__tools">
          {p.canUndo && open && (
            <Button size="sm" variant="ghost" icon={<Undo2 size={16} />} loading={undo.isPending} onClick={() => undo.mutate(p.version, { onSuccess: () => setMessage('Undone.') })}>
              Undo
            </Button>
          )}
          {owner && open && (
            <Button size="sm" variant="ghost" icon={<Share2 size={16} />} onClick={() => setSharing(true)}>
              Share
            </Button>
          )}
          {owner && (
            <Button
              size="sm"
              variant="ghost"
              icon={<Trash2 size={16} />}
              onClick={async () => {
                if (p.status === 'confirmed') {
                  if (!(await confirmDialog({ title: 'Cancel this plan?', body: 'A cancelled plan never counts against anything.', confirmLabel: 'Cancel plan', cancelLabel: 'Keep it' }))) return;
                  const remove = await confirmDialog({ title: 'Remove its calendar entry too?', confirmLabel: 'Remove the entry', cancelLabel: 'Keep the entry' });
                  cancel.mutate(remove);
                } else if (await confirmDialog({ title: 'Delete this plan?', confirmLabel: 'Delete', danger: true })) {
                  await api.delete(`/api/discover/plans/${pathId(p.id)}`).catch(toastError);
                  nav('/discover/plan');
                }
              }}
            >
              {p.status === 'confirmed' ? 'Cancel plan' : 'Delete'}
            </Button>
          )}
        </div>
      </header>

      <section className="pln-assumptions" aria-label="What we assumed">
        <ul>
          {p.assumptions.map((a) => (
            <li key={a.key}>
              <span className="pln-assumption__label">{a.label}</span> {a.value} <small>({SOURCE_WORD[a.source]})</small>
            </li>
          ))}
        </ul>
        {open && (
          <Button size="sm" variant="ghost" onClick={() => setChanging({})}>
            Change something
          </Button>
        )}
      </section>

      {p.questions.map((q) => (
        <section key={q.question} className="pln-question" aria-label="A question">
          <p>{q.question}</p>
          <div className="pln-chips">
            {q.options.map((o) => (
              <button key={o.label} type="button" className="h-chip h-chip--clickable" onClick={() => run({ kind: 'request', request: o.patch as PlanRequestPatch })}>
                {o.label}
              </button>
            ))}
          </div>
        </section>
      ))}

      {message && (
        <p className="pln-message" role="status">
          {message}
        </p>
      )}

      {p.noFit && (
        <section className="pln-nofit" aria-labelledby="pln-nofit">
          <h3 id="pln-nofit" className="pln-h3">{p.noFit.reason}</h3>
          {p.noFit.suggestions.length > 0 && <p>The smallest change that would help:</p>}
          <div className="pln-chips">
            {p.noFit.suggestions.map((s) => (
              <button key={s.label} type="button" className="h-chip h-chip--clickable" onClick={() => run({ kind: 'request', request: s.patch as PlanRequestPatch })}>
                {s.label}
              </button>
            ))}
          </div>
          {p.noFit.fallbacks.length > 0 && (
            <ul className="pln-fallbacks">
              {p.noFit.fallbacks.map((f) => (
                <li key={f.title}>
                  <strong>{f.title}</strong> <small>{f.kind === 'at-home' ? 'At home' : f.kind === 'saved' ? 'Saved idea' : 'A lead: check it yourself'}</small>
                  <br />
                  {f.note}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {p.options.length > 0 && (
        <ul className="pln-options" aria-label="Plans to choose from">
          {p.options.map((o) => (
            <OptionCard key={o.id} plan={p} option={o} me={me?.id ?? null} chosen={o.id === option?.id} onChoose={() => o.id !== option?.id && run({ kind: 'choose', optionId: o.id })} onVote={(v) => vote.mutate({ optionId: o.id, vote: v })} />
          ))}
        </ul>
      )}

      {option && (
        <section className="pln-detail" aria-label="The plan">
          {(open || surprise) && (
            <div className="pln-chips" role="group" aria-label={open ? 'Change one thing' : 'Mystery day out'}>
              {open && EDITS.map((e) => (
                <button key={e.kind} type="button" className="h-chip h-chip--clickable" disabled={edit.isPending} onClick={() => run({ kind: e.kind, optionId: option.id })}>
                  {e.icon} {e.label}
                </button>
              ))}
              {surprise && (
                <button type="button" className="h-chip h-chip--clickable" onClick={() => run({ kind: 'reveal', optionId: option.id })}>
                  <Eye size={16} aria-hidden="true" /> Reveal everything
                </button>
              )}
            </div>
          )}
          {option.weather && (
            <p className="pln-weather">
              {option.weather.summary}
              {option.weather.rainChance !== null && ` · ${option.weather.rainChance >= 60 ? 'rain likely' : option.weather.rainChance >= 30 ? 'some chance of rain' : 'rain unlikely'}`}
              {option.weather.stale && ' · forecast may change'}
            </p>
          )}
          <Timeline plan={p} option={option} editable={open} onLock={(s) => run({ kind: s.locked ? 'unlock' : 'lock', optionId: option.id, stopId: s.id })} onSwapTo={(s, placeId) => run({ kind: 'swap-stop', optionId: option.id, stopId: s.id, placeId })} />
          {p.request.modes.includes('weekend-away') && tripsOn && (
            <p className="pln-note">
              Staying over? <Link to="/trips">Turn this into a trip</Link> to add bookings, packing and the second day. Nothing is created until you save it there.
            </p>
          )}
          {option.rainyAlternative && <p className="pln-note">If it rains: {option.rainyAlternative.title} is indoors and fits the same day.</p>}
          <MoneyBreakdown option={option} budgetMinor={p.request.budgetMinor} people={headCount(p.request)} />
          {(option.checks.length > 0 || option.uncertainty.length > 0) && (
            <section className="pln-checks" aria-labelledby="pln-checks">
              <h3 id="pln-checks" className="pln-h3">Still to check</h3>
              <ul>
                {option.checks.map((c) => <li key={c}>{c}</li>)}
                {option.uncertainty.map((c) => <li key={c} className="pln-uncertain">{c}</li>)}
              </ul>
            </section>
          )}
          {p.sources.length > 0 && (
            <p className="pln-source">
              Sources: {p.sources.map((s) => s.attribution ?? s.label).join(' · ')}. Checked {new Date(p.checkedAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}.
              {p.sources.filter((s) => PROVIDER_CREDITS[s.id]).map((s) => { const Credit = PROVIDER_CREDITS[s.id]; return <span key={s.id}> <Credit /></span>; })}
            </p>
          )}
          {open && adult && p.request.date >= today && (
            <div className="pln-actions">
              <Button variant="primary" icon={<CalendarPlus size={18} />} loading={preview.isPending} onClick={() => preview.mutate({ version: p.version, optionId: option.id }, { onSuccess: setConfirming })}>
                {p.status === 'confirmed' ? (p.calendar.outOfDate ? 'Update the calendar' : 'Check the calendar entry') : 'Preview calendar entry'}
              </Button>
            </div>
          )}
          {!adult && open && <p className="pln-small">{role === 'child' ? 'This plan is not on the calendar yet. A grown-up has to add it.' : 'A grown-up adds plans to the calendar.'}</p>}
        </section>
      )}

      {(p.feedbackOpen ?? (p.status === 'confirmed' || p.status === 'done')) && p.request.date <= today && <FeedbackPanel key={p.id} plan={p} />}

      {confirming && option && <ConfirmSheet plan={p} option={option} preview={confirming} onClose={() => setConfirming(null)} />}
      {sharing && <ShareSheet plan={p} onClose={() => setSharing(false)} />}
      {changing && (
        <Modal open onClose={() => setChanging(null)} title="Change the plan" footer={<Button variant="primary" disabled={nobody} onClick={() => { run({ kind: 'request', request: changing }); setChanging(null); }}>Replan</Button>}>
          <ShortForm value={changed} onChange={setChanging} />
          {nobody && <p className="pln-small" role="status">Pick who is going.</p>}
          <p className="pln-small">Locked stops are kept if they still fit.</p>
        </Modal>
      )}
    </article>
  );
}
