import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { useMatch, useNavigate } from 'react-router-dom';
import { ArrowDown, CalendarCheck, CalendarDays, CloudRain, History, KeyRound, MapPin, ShoppingBasket, SquarePen, Trash2, type LucideIcon } from 'lucide-react';
import type { ID } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { Button, EmptyState, IconButton, LoadingBlock } from '../../ui';
import { Ember, type EmberMood } from './Ember';
import { Composer, type ComposerHandle } from './Composer';
import { HistorySheet } from './HistorySheet';
import { Thread } from './Thread';
import { firstName, greeting, useAssistantStatus } from './data';
import { useChat } from './useChat';
import './assistant.css';
import { SimulatedTag } from '../demo';

const STARTERS: { icon: LucideIcon; text: string }[] = [
  { icon: CalendarDays, text: "What's on this week?" },
  { icon: ShoppingBasket, text: 'Add milk and eggs to the shopping list' },
  { icon: CalendarCheck, text: 'Are we free on Saturday?' },
  { icon: CloudRain, text: 'Any ideas for a rainy Sunday?' },
  { icon: Trash2, text: 'When do the bins go out?' },
  { icon: MapPin, text: 'Remind me about PE kit when I get to school' },
];

/**
 * Sizes the chat to the space the shell leaves it. `--ember-top` is whatever sits
 * above us (the phone top bar); `--ember-kb` is the on-screen keyboard where the
 * browser overlays it instead of resizing the page, so the composer stays in view.
 */
function useChatViewport(ref: React.RefObject<HTMLElement>) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const vv = window.visualViewport;
    const update = () => {
      el.style.setProperty('--ember-top', `${Math.max(0, Math.round(el.getBoundingClientRect().top + window.scrollY))}px`);
      const covered = vv && vv.scale <= 1.01 ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
      el.style.setProperty('--ember-kb', `${Math.round(covered)}px`);
    };
    update();
    window.addEventListener('resize', update);
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    return () => {
      window.removeEventListener('resize', update);
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
    };
  }, [ref]);
}

/** Ember's chat page, mounted at /assistant and /assistant/c/:conversationId. */
export default function AssistantFeature() {
  const routeId: ID | null = useMatch('/assistant/c/:conversationId')?.params.conversationId ?? null;
  const navigate = useNavigate();
  const { me, isAdmin } = useAuth();
  const status = useAssistantStatus();
  const napping = status.data?.enabled === false;

  const adopt = useCallback((id: ID) => navigate(`/assistant/c/${encodeURIComponent(id)}`, { replace: true }), [navigate]);
  const chat = useChat(routeId, adopt);
  const { messages, draft, phase, failure, busy } = chat;

  const [historyOpen, setHistoryOpen] = useState(false);
  const [happy, setHappy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const composer = useRef<ComposerHandle>(null);
  useChatViewport(root);

  // A little celebration when Ember has actually done something for you.
  useEffect(() => {
    if (!chat.celebrations) return;
    setHappy(true);
    const t = window.setTimeout(() => setHappy(false), 2800);
    return () => window.clearTimeout(t);
  }, [chat.celebrations]);

  /* ── Auto-scroll: follow the newest text, unless the reader has scrolled away. ── */
  const following = useRef(true);
  const lastTop = useRef(0);
  const [showJump, setShowJump] = useState(false);

  /** Nothing to follow on the welcome, napping and loading screens: those read from the top. */
  const hasThread = useRef(false);

  const toBottom = useCallback((smooth = false) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTo({ top: hasThread.current ? el.scrollHeight : 0, behavior: smooth ? 'smooth' : 'auto' });
  }, []);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (el.scrollTop < lastTop.current - 2) following.current = false; // they scrolled up: leave them be
    if (gap < 28) following.current = true;
    lastTop.current = el.scrollTop;
    setShowJump(!following.current && gap > 160);
  };

  useLayoutEffect(() => {
    hasThread.current = messages.length > 0 || Boolean(draft) || Boolean(failure);
    if (following.current || !hasThread.current) toBottom();
  }, [messages, draft, failure, toBottom]);

  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => following.current && toBottom());
    ro.observe(el);
    if (content.current) ro.observe(content.current);
    return () => ro.disconnect();
  }, [toBottom]);

  const send = (text: string) => {
    following.current = true;
    setShowJump(false);
    chat.send(text);
  };

  const newChat = () => {
    setHistoryOpen(false);
    chat.reset();
    following.current = true;
    if (routeId) navigate('/assistant');
    composer.current?.focus();
  };

  /** The chat on screen was deleted from the history sheet: clear it, but leave the sheet open. */
  const leaveDeleted = () => {
    chat.reset();
    following.current = true;
    if (routeId) navigate('/assistant', { replace: true });
  };

  const openConversation = (id: ID) => {
    setHistoryOpen(false);
    following.current = true;
    if (id !== routeId) navigate(`/assistant/c/${encodeURIComponent(id)}`);
  };

  const mood: EmberMood = napping ? 'sleepy' : phase === 'waiting' || phase === 'tool' ? 'thinking' : phase === 'streaming' ? 'talking' : happy ? 'happy' : 'idle';
  const subtitle = napping ? 'Having a nap' : phase === 'waiting' ? 'Thinking…' : phase === 'tool' ? (draft?.tool ?? 'Thinking…') : phase === 'streaming' ? 'Replying…' : happy ? 'All done' : 'Your family’s helper';
  const blank = messages.length === 0 && !draft && !failure;
  const name = firstName(me?.name);

  return (
    <div className="ember-chat" ref={root} style={{ '--ember-kb': '0px' } as CSSProperties}>
      <header className="ember-chat__header">
        <div className="ember-chat__who">
          <Ember size={46} mood={mood} />
          <div className="ember-chat__titles">
            <h1>
              Ember
              <SimulatedTag label="Simulated replies" title="Simulated replies: this demo household does not use a real AI service." />
            </h1>
            <p aria-live="polite">{subtitle}</p>
          </div>
        </div>
        <div className="ember-chat__tools">
          {!blank && !napping && (
            <IconButton label="New chat" onClick={newChat}>
              <SquarePen size={20} />
            </IconButton>
          )}
          <IconButton label="Conversations" onClick={() => setHistoryOpen(true)}>
            <History size={21} />
          </IconButton>
        </div>
      </header>

      <div className="ember-chat__scroll" ref={scroller} onScroll={onScroll}>
        <div className="ember-chat__content" ref={content}>
          {chat.loading ? (
            <LoadingBlock label="Opening your chat…" />
          ) : chat.loadError ? (
            <EmptyState
              icon={<Ember size={96} mood="sleepy" />}
              title="I couldn't find that conversation"
              body={chat.loadError}
              action={
                <Button variant="primary" onClick={newChat}>
                  Start a new chat
                </Button>
              }
            />
          ) : !blank ? (
            <Thread messages={messages} draft={draft} phase={phase} failure={failure} onRetry={chat.retry} />
          ) : status.isPending ? (
            <LoadingBlock label="Waking Ember…" />
          ) : napping ? (
            <section className="ember-welcome ember-welcome--napping">
              <Ember size={112} mood="sleepy" />
              <h2>Ember’s having a nap</h2>
              <p className="muted">Chatting with Ember needs an Anthropic API key, and this Homewick doesn’t have one yet.</p>
              {isAdmin ? (
                <Button variant="primary" icon={<KeyRound size={18} />} onClick={() => navigate('/settings/integrations')}>
                  Add an API key
                </Button>
              ) : (
                <p className="ember-welcome__ask">Ask a family admin to add one in Settings, under Integrations.</p>
              )}
              <p className="ember-welcome__note">Morning and evening briefings still work in the meantime.</p>
            </section>
          ) : (
            <section className="ember-welcome">
              <Ember size={112} mood="happy" />
              <h2>{name ? `${greeting()}, ${name}` : greeting()}</h2>
              <p className="muted">I’m Ember. I can check the calendar, add to your lists and come up with ideas. What do you need?</p>
              <ul className="ember-starters" aria-label="Things to ask">
                {STARTERS.map((s) => (
                  <li key={s.text}>
                    <button type="button" className="ember-starter" onClick={() => send(s.text)}>
                      <s.icon size={18} />
                      <span>{s.text}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>

      <div className="ember-chat__dock">
        {showJump && (
          <button
            type="button"
            className="ember-chat__jump"
            onClick={() => {
              following.current = true;
              setShowJump(false);
              toBottom(true);
            }}
          >
            <ArrowDown size={16} />
            Latest
          </button>
        )}

        {napping ? (
          !blank && (
            <div className="ember-chat__napbar" role="note">
              <span>Ember’s napping, so you can read this chat but not add to it.</span>
              {isAdmin && (
                <Button size="sm" onClick={() => navigate('/settings/integrations')}>
                  Add an API key
                </Button>
              )}
            </div>
          )
        ) : (
          <Composer ref={composer} busy={busy} onSend={send} onStop={chat.stop} />
        )}
      </div>

      <HistorySheet open={historyOpen} onClose={() => setHistoryOpen(false)} activeId={routeId} onOpen={openConversation} onNew={newChat} onDeletedActive={leaveDeleted} />
    </div>
  );
}
