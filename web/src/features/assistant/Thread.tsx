import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import { format, isSameDay, isToday, isYesterday } from 'date-fns';
import { BellRing, CalendarDays, ChevronRight, ExternalLink, ListChecks, RotateCcw, Sparkles, SprayCan, type LucideIcon } from 'lucide-react';
import type { AssistantAction, ChatMessage } from '@hearth/shared';
import { Button } from '../../ui';
import { Ember } from './Ember';
import { MarkdownLite } from './MarkdownLite';
import type { ChatDraft, ChatFailure, ChatPhase } from './useChat';

const ACTION_ICONS: Record<AssistantAction['kind'], LucideIcon> = {
  event: CalendarDays,
  list: ListChecks,
  chore: SprayCan,
  reminder: BellRing,
  link: ExternalLink,
};

/** Something Ember did, as a tappable chip: in-app paths go through the router, web links open in a new tab. */
function ActionChip({ action }: { action: AssistantAction }) {
  const Icon = ACTION_ICONS[action.kind] ?? Sparkles;
  const url = action.url?.trim() ?? '';
  const external = /^https?:\/\//i.test(url);
  const internal = !external && url.startsWith('/') && !url.startsWith('//');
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
  return (
    <div className="ember-actions">
      {actions.map((a, i) => (
        <ActionChip key={`${a.url}-${i}`} action={a} />
      ))}
    </div>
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

interface ThreadProps {
  messages: ChatMessage[];
  draft: ChatDraft | null;
  phase: ChatPhase;
  failure: ChatFailure | null;
  onRetry: () => void;
}

/** The conversation: your bubbles on the right, Ember's on the left, the live reply at the bottom. */
export function Thread({ messages, draft, phase, failure, onRetry }: ThreadProps) {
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
