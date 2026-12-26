import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import { moduleOfPath, useModuleEnabled } from '../../shell/areas';
import { format, isSameDay, isToday, isYesterday } from 'date-fns';
import { BellRing, CalendarDays, Check, ChevronRight, CircleAlert, ExternalLink, ListChecks, RotateCcw, ShieldCheck, Sparkles, SprayCan, X, type LucideIcon } from 'lucide-react';
import type { AssistantAction, ChatMessage } from '@homewick/shared';
import { Button } from '../../ui';
import { safeHref } from '../../lib/safeLink';
import { Ember } from './Ember';
import { MarkdownLite } from './MarkdownLite';
import { PickCard } from './PickCard';
import type { ChatDraft, ChatFailure, ChatPhase, ConfirmCard } from './useChat';

const ACTION_ICONS: Record<AssistantAction['kind'], LucideIcon> = {
  event: CalendarDays,
  list: ListChecks,
  chore: SprayCan,
  reminder: BellRing,
  link: ExternalLink,
  pick: Sparkles,
};

/** Something Ember did, as a tappable chip: in-app paths go through the router, web links open in a new tab. */
function ActionChip({ action }: { action: AssistantAction }) {
  const enabled = useModuleEnabled();
  const Icon = ACTION_ICONS[action.kind] ?? Sparkles;
  const url = action.url?.trim() ?? '';
  const external = /^https?:\/\//i.test(url);
  // A link into an area that has since been switched off would only lead to "not available": show it as plain text.
  const target = url.startsWith('/') ? moduleOfPath(url) : null;
  const internal = !external && url.startsWith('/') && safeHref(url, '') === url && !(target && !enabled(target));
  const body = (
    <>
      <span className="ember-action__icon">
        <Icon size={16} />
      </span>
      <span className="ember-action__label">{action.label}</span>
      {internal && <ChevronRight size={16} className="ember-action__go" />}
    </>
  );
  if (external)
    return (
      <a className="ember-action" href={url} target="_blank" rel="noopener noreferrer">
        {body}
      </a>
    );
  if (internal)
    return (
      <Link className="ember-action" to={url}>
        {body}
      </Link>
    );
  return <span className="ember-action ember-action--static">{body}</span>;
}

function Actions({ actions }: { actions: AssistantAction[] }) {
  if (!actions.length) return null;
  // Ember's picks are cards the app draws from its own data; everything else is a chip.
  const picks = actions.filter((a) => a.kind === 'pick' && a.pick);
  const chips = actions.filter((a) => !(a.kind === 'pick' && a.pick));
  return (
    <>
      {picks.length > 0 && (
        <ul className="ember-picks" aria-label="Ember's suggestions">
          {picks.map((a, i) => (
            <PickCard key={`${a.url}-${i}`} action={a} />
          ))}
        </ul>
      )}
      {chips.length > 0 && (
        <div className="ember-actions">
          {chips.map((a, i) => (
            <ActionChip key={`${a.url}-${i}`} action={a} />
          ))}
        </div>
      )}
    </>
  );
}

function dayLabel(d: Date): string {
  if (isToday(d)) return 'Today';
  if (isYesterday(d)) return 'Yesterday';
  return format(d, 'EEEE d MMMM');
}

function TypingDots() {
  return (
    <span className="ember-typing" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

/** A proposed action. Nothing happens until the person taps Confirm; Ember can never confirm for them. */
function ConfirmCardView({ card, onConfirm, onCancel, onCheck }: { card: ConfirmCard; onConfirm: () => void; onCancel: () => void; onCheck: () => void }) {
  const open = card.state === 'waiting' || card.state === 'working';
  return (
    <li className="ember-msg ember-msg--ember">
      <span className="ember-msg__avatar" aria-hidden />
      <div className={`ember-confirm ember-confirm--${card.state}`} role="group" aria-label="Confirm this action">
        <p className="ember-confirm__head">
          {card.state === 'done' ? <Check size={16} /> : card.state === 'failed' || card.state === 'unknown' ? <CircleAlert size={16} /> : <ShieldCheck size={16} />}
          <span>{open ? 'Needs your OK' : card.state === 'done' ? 'Done' : card.state === 'cancelled' ? 'Cancelled' : card.state === 'unknown' ? 'Please check' : "Didn't work"}</span>
        </p>
        {open && <p className="ember-confirm__summary">{card.pending.summary}</p>}
        {card.message && (
          <p className="ember-confirm__result" role="status">
            {card.message}
          </p>
        )}
        {card.state === 'unknown' && card.canCheck && (
          <div className="ember-confirm__buttons">
            <Button size="sm" onClick={onCheck}>
              Check again
            </Button>
          </div>
        )}
        {open && (
          <div className="ember-confirm__buttons">
            <Button size="sm" variant="primary" icon={<Check size={15} />} loading={card.state === 'working'} onClick={onConfirm}>
              Confirm
            </Button>
            <Button size="sm" variant="ghost" icon={<X size={15} />} disabled={card.state === 'working'} onClick={onCancel}>
              Cancel
            </Button>
          </div>
        )}
      </div>
    </li>
  );
}

interface ThreadProps {
  cards?: ConfirmCard[];
  onConfirm?: (id: string) => void;
  onCancel?: (id: string) => void;
  onCheck?: (id: string) => void;
  messages: ChatMessage[];
  draft: ChatDraft | null;
  phase: ChatPhase;
  failure: ChatFailure | null;
  onRetry: () => void;
}

/** The conversation: your bubbles on the right, Ember's on the left, the live reply at the bottom. */
export function Thread({ messages, draft, phase, failure, onRetry, cards = [], onConfirm, onCancel, onCheck }: ThreadProps) {
  return (
    <div role="log" aria-label="Conversation with Ember" aria-busy={phase !== 'idle'}>
      <ol className="ember-thread">
        {messages.map((m, i) => {
          const at = new Date(m.createdAt);
          const prev = messages[i - 1];
          const newDay = !Number.isNaN(at.getTime()) && (!prev || !isSameDay(at, new Date(prev.createdAt)));
          return (
            <Fragment key={m.id}>
              {newDay && (
                <li className="ember-thread__day">
                  <span>{dayLabel(at)}</span>
                </li>
              )}
              {m.role === 'user' ? (
                <li className="ember-msg ember-msg--user">
                  <span className="sr-only">You said:</span>
                  <div className="ember-bubble ember-bubble--user">{m.text}</div>
                </li>
              ) : (
                <li className="ember-msg ember-msg--ember">
                  <Ember size={30} mood="idle" className="ember-msg__avatar ember--still" />
                  <div className="ember-msg__body">
                    <span className="sr-only">Ember said:</span>
                    {m.text.trim() && (
                      <div className="ember-bubble ember-bubble--ember">
                        <MarkdownLite text={m.text} />
                      </div>
                    )}
                    <Actions actions={m.actions ?? []} />
                  </div>
                </li>
              )}
            </Fragment>
          );
        })}

        {draft && (
          <li className="ember-msg ember-msg--ember ember-msg--live">
            <Ember size={30} mood={phase === 'streaming' ? 'talking' : 'thinking'} className="ember-msg__avatar" />
            <div className="ember-msg__body">
              {draft.text ? (
                <div className="ember-bubble ember-bubble--ember">
                  <MarkdownLite text={draft.text} caret={phase === 'streaming'} />
                </div>
              ) : (
                <div className="ember-bubble ember-bubble--ember ember-bubble--typing">
                  <TypingDots />
                  <span className="sr-only">Ember is thinking</span>
                </div>
              )}
              {draft.tool && (
                <p className="ember-tool" role="status">
                  <Sparkles size={14} />
                  <span>{draft.tool}</span>
                </p>
              )}
              <Actions actions={draft.actions} />
            </div>
          </li>
        )}

        {cards.map((c) => (
          <ConfirmCardView key={c.pending.id} card={c} onConfirm={() => onConfirm?.(c.pending.id)} onCancel={() => onCancel?.(c.pending.id)} onCheck={() => onCheck?.(c.pending.id)} />
        ))}

        {failure && (
          <li className="ember-msg ember-msg--ember ember-msg--failed" role="alert">
            <Ember size={30} mood="sleepy" className="ember-msg__avatar ember--still" />
            <div className="ember-msg__body">
              <div className="ember-bubble ember-bubble--ember ember-bubble--failed">
                <p>Sorry, I lost my spark for a moment.</p>
                <p className="ember-bubble__detail">{failure.message}</p>
              </div>
              <div className="ember-actions">
                <Button size="sm" icon={<RotateCcw size={15} />} onClick={onRetry}>
                  Try again
                </Button>
              </div>
            </div>
          </li>
        )}
      </ol>
    </div>
  );
}
