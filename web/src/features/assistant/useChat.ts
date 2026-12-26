import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { AssistantAction, ChatMessage, ConversationWithMessages, EmberPendingAction, ID } from '@homewick/shared';
import { api, ApiRequestError } from '../../lib/api';
import { noteChange } from '../../lib/freshness';
import { onSessionOwner, sessionOwner } from '../../lib/sessionOwner';
import { assistantKeys } from './data';
import { ChatStreamError, isAbortError, streamChat } from './stream';
import { pathId } from '../../lib/apiPath';

/** idle → waiting (sent, nothing back yet) → tool ("Checking the calendar…") ⇄ streaming (text arriving) → idle */
export type ChatPhase = 'idle' | 'waiting' | 'tool' | 'streaming';

/** The reply being assembled from the stream. */
export interface ChatDraft {
  text: string;
  tool: string | null;
  actions: AssistantAction[];
}

/** A turn that went wrong, shown as a gentle message from Ember with a retry. */
export interface ChatFailure {
  message: string;
  /** The user's text to send again. */
  retryText: string;
}

/** Something Ember proposed that only happens if the person taps Confirm. */
export interface ConfirmCard {
  pending: EmberPendingAction;
  /** 'unknown': no answer came back, so it may or may not have been done. */
  state: 'waiting' | 'working' | 'done' | 'cancelled' | 'failed' | 'unknown';
  message?: string;
  /** With 'unknown': Homewick could not be reached to find out, so it can be asked again. */
  canCheck?: boolean;
}

interface ChatState {
  messages: ChatMessage[];
  phase: ChatPhase;
  draft: ChatDraft | null;
  failure: ChatFailure | null;
  /** Loading an existing conversation from the server. */
  loading: boolean;
  loadError: string | null;
  cards: ConfirmCard[];
}

const EMPTY: ChatState = { messages: [], phase: 'idle', draft: null, failure: null, loading: false, loadError: null, cards: [] };
const isLocal = (m: ChatMessage) => m.id.startsWith('local-');

/**
 * Conversation state + streaming for the chat page.
 *
 * `routeId` is the conversation in the URL (null on /assistant). When a brand-new
 * chat gets its id from the stream's `start` event we call `onAdopt(id)` so the page
 * can update the URL; because we remember having adopted it, the URL change does not
 * reload (or remount) anything.
 */
export function useChat(routeId: ID | null, onAdopt: (id: ID) => void) {
  const qc = useQueryClient();
  const [state, setState] = useState<ChatState>(EMPTY);
  /** Bumps whenever an action (or several) lands, so the page can let Ember celebrate. */
  const [celebrations, setCelebrations] = useState(0);

  const conversationId = useRef<ID | null>(null);
  const adopted = useRef<ID | null>(null);
  /** A conversation belongs to one person: somebody else signing in starts again. */
  const who = useSyncExternalStore(onSessionOwner, sessionOwner, sessionOwner);
  const openedFor = useRef(who);
  const controller = useRef<AbortController | null>(null);
  /** Identifies the live turn; callbacks from an abandoned turn are ignored. */
  const turn = useRef(0);
  const localSeq = useRef(0);
  const onAdoptRef = useRef(onAdopt);
  onAdoptRef.current = onAdopt;

  const abandon = useCallback(() => {
    turn.current += 1;
    controller.current?.abort();
    controller.current = null;
  }, []);

  /* Follow the URL: open the conversation it names, or start afresh. */
  useEffect(() => {
    const samePerson = openedFor.current === who;
    openedFor.current = who;
    if (routeId && routeId === adopted.current && samePerson) return; // we created it in this session; state is already right
    abandon();
    adopted.current = null;
    conversationId.current = routeId;
    let cancelled = false;
    // Anything Ember proposed that is still waiting for a tap (after a reload, or on another device) comes back as a card.
    const restoreCards = () =>
      api
        .get<EmberPendingAction[]>('/api/assistant/pending')
        .then((pending) => !cancelled && setState((s) => ({ ...s, cards: [...s.cards, ...pending.filter((p) => !s.cards.some((c) => c.pending.id === p.id)).map((p) => ({ pending: p, state: 'waiting' as const }))] })))
        .catch(() => undefined);
    if (!routeId) {
      setState(EMPTY);
      void restoreCards();
      return () => {
        cancelled = true;
      };
    }
    setState({ ...EMPTY, loading: true });
    qc.fetchQuery({ queryKey: assistantKeys.conversation(routeId), queryFn: () => api.get<ConversationWithMessages>(`/api/assistant/conversations/${pathId(routeId)}`), staleTime: 0 })
      .then((c) => {
        if (cancelled) return;
        setState({ ...EMPTY, messages: c.messages });
        void restoreCards();
      })
      .catch((err: unknown) => !cancelled && setState({ ...EMPTY, loadError: err instanceof Error ? err.message : "That conversation couldn't be opened" }));
    return () => {
      cancelled = true;
    };
  }, [routeId, who, qc, abandon]);

  useEffect(() => abandon, [abandon]);

  const run = useCallback(
    async (text: string, isRetry: boolean) => {
      const message = text.trim();
      if (!message || controller.current) return;
      const id = ++turn.current;
      const live = () => turn.current === id;
      const ac = new AbortController();
      controller.current = ac;

      const draft: ChatDraft = { text: '', tool: null, actions: [] };
      let finished = false;

      setState((s) => {
        // A retry reuses the bubble that is already on screen instead of repeating the question.
        // (Indexing rather than Array.at: older Android WebViews, before Chrome 92, have no .at.)
        const last = s.messages[s.messages.length - 1];
        const keepBubble = isRetry && last?.role === 'user' && last.text === message;
        const mine: ChatMessage = { id: `local-${++localSeq.current}`, conversationId: conversationId.current ?? '', role: 'user', text: message, actions: [], createdAt: new Date().toISOString() };
        return { ...s, messages: keepBubble ? s.messages : [...s.messages, mine], phase: 'waiting', draft: { ...draft }, failure: null };
      });

      /** Keep whatever Ember managed to say before a stop or a dropped connection. */
      const keepPartial = (messages: ChatMessage[]): ChatMessage[] =>
        draft.text.trim() || draft.actions.length
          ? [...messages, { id: `local-${++localSeq.current}`, conversationId: conversationId.current ?? '', role: 'assistant', text: draft.text.trim(), actions: draft.actions, createdAt: new Date().toISOString() }]
          : messages;

      const fail = (reason: string, discard = false) => {
        finished = true;
        setState((s) => ({ ...s, messages: discard ? s.messages : keepPartial(s.messages), phase: 'idle', draft: null, failure: { message: reason, retryText: message } }));
      };

      try {
        await streamChat({ conversationId: conversationId.current ?? undefined, message }, ac.signal, (ev) => {
          if (!live() || finished) return;
          switch (ev.type) {
            case 'start': {
              conversationId.current = ev.conversationId;
              adopted.current = ev.conversationId;
              setState((s) => {
                // Swap our optimistic bubble for the server's copy of the message.
                let at = s.messages.length - 1;
                while (at >= 0 && !(s.messages[at]!.role === 'user' && (isLocal(s.messages[at]!) || s.messages[at]!.text === message))) at -= 1;
                const messages = at === -1 ? [...s.messages, ev.userMessage] : s.messages.map((m, i) => (i === at ? ev.userMessage : m));
                return { ...s, messages };
              });
              onAdoptRef.current(ev.conversationId);
              void qc.invalidateQueries({ queryKey: assistantKeys.conversations });
              break;
            }
            case 'delta':
              draft.text += ev.text;
              draft.tool = null;
              setState((s) => ({ ...s, phase: 'streaming', draft: { ...draft } }));
              break;
            case 'tool':
              draft.tool = ev.label;
              setState((s) => ({ ...s, phase: 'tool', draft: { ...draft } }));
              break;
            case 'confirm':
              setState((s) => ({ ...s, cards: [...s.cards.filter((c) => c.pending.id !== ev.pending.id), { pending: ev.pending, state: 'waiting' }] }));
              break;
            case 'action':
              // Ember changed something: a copy saved before now is out of date (see lib/freshness).
              noteChange();
              draft.actions = [...draft.actions, ev.action];
              setState((s) => ({ ...s, draft: { ...draft } }));
              break;
            case 'done': {
              finished = true;
              const actions = ev.message.actions?.length ? ev.message.actions : draft.actions;
              const final: ChatMessage = { ...ev.message, actions };
              setState((s) => ({ ...s, messages: [...s.messages, final], phase: 'idle', draft: null }));
              if (actions.length) setCelebrations((n) => n + 1);
              void qc.invalidateQueries({ queryKey: assistantKeys.conversations });
              break;
            }
            case 'error':
              fail(ev.message || 'Something went wrong on my side.', ev.discard);
              break;
          }
        });
        if (live() && !finished) fail('I lost my thread part-way through.');
      } catch (err) {
        if (!live()) return;
        if (isAbortError(err)) {
          // Stopped by the person: keep what was said, no fuss.
          setState((s) => ({ ...s, messages: keepPartial(s.messages), phase: 'idle', draft: null }));
        } else if (!finished) {
          fail(err instanceof ChatStreamError ? err.message : 'Something went wrong on my side.');
        }
      } finally {
        if (controller.current === ac) controller.current = null;
      }
    },
    [qc],
  );

  const send = useCallback((text: string) => void run(text, false), [run]);

  const setCard = (id: ID, patch: Partial<ConfirmCard>) => setState((s) => ({ ...s, cards: s.cards.map((c) => (c.pending.id === id ? { ...c, ...patch } : c)) }));
  /** A Confirm that got no answer: still waiting, or gone and possibly done. */
  const check = useCallback(
    async (id: ID) => {
      // It may have been done.
      noteChange();
      try {
        const open = await api.get<EmberPendingAction[]>('/api/assistant/pending');
        setCard(
          id,
          open.some((p) => p.id === id)
            ? { state: 'waiting', message: 'That didn’t get through. Tap Confirm to try again.', canCheck: false }
            : { state: 'unknown', message: 'The answer got lost, so this may already have been done. Have a look before asking again.', canCheck: false },
        );
      } catch {
        setCard(id, { state: 'unknown', message: 'No connection, so this may or may not have been done. Check again before asking Ember again.', canCheck: true });
      }
      void qc.invalidateQueries();
    },
    [qc],
  );
  /** The person's own tap: the only way a proposed action runs. */
  const confirm = useCallback(
    async (id: ID) => {
      setCard(id, { state: 'working', message: undefined });
      try {
        const r = await api.post<{ ok: boolean; message: string; actions: AssistantAction[] }>(`/api/assistant/pending/${pathId(id)}/confirm`);
        setCard(id, { state: r.ok ? 'done' : 'failed', message: r.message });
        if (r.ok) setCelebrations((n) => n + 1);
        // Whatever changed (an event, a list, a memory) should show everywhere.
        void qc.invalidateQueries();
      } catch (err) {
        // A refusal says why. No answer, or a fault on the way, says nothing about whether it ran.
        if (!(err instanceof ApiRequestError) || err.status === 0 || err.status >= 500) return check(id);
        setCard(id, { state: 'failed', message: err.message });
      }
    },
    [qc, check],
  );
  const cancel = useCallback(async (id: ID) => {
    setCard(id, { state: 'cancelled', message: 'Cancelled. Nothing was changed.' });
    await api.post(`/api/assistant/pending/${pathId(id)}/cancel`).catch(() => undefined);
  }, []);
  const retry = useCallback(() => {
    if (state.failure) void run(state.failure.retryText, true);
  }, [run, state.failure]);
  const stop = useCallback(() => controller.current?.abort(), []);
  /** Drop everything and start a fresh, unsaved chat (the URL is the caller's business). */
  const reset = useCallback(() => {
    abandon();
    adopted.current = null;
    conversationId.current = null;
    setState(EMPTY);
  }, [abandon]);

  return { ...state, busy: state.phase !== 'idle', celebrations, send, retry, stop, reset, confirm, cancel, check };
}
