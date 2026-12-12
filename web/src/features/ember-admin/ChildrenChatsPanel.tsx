/** Settings → Ember AI → Children's chats: admins read a child's conversations word for word (safeguarding). */
import { useSearchParams } from 'react-router-dom';
import { format } from 'date-fns';
import { useTimeFormatter } from '../../lib/hooks';
import { MessagesSquare, ShieldAlert } from 'lucide-react';
import type { EmberMessageFlag, ID, SafeguardingConversation } from '@hearth/shared';
import { Button, EmptyState, LoadingBlock, Modal } from '../../ui';
import { SettingsSection } from '../settings/SettingsSection';
import { Notice, Panel, Pill } from '../settings/components';
import { MarkdownLite } from '../assistant/MarkdownLite';
import { useChildrenChats, useTranscript } from './data';

const FLAG_LABEL: Record<EmberMessageFlag, string> = {
  blocked: 'Stopped by safeguarding',
  support: 'Answered with support information',
  moderation: 'Stopped by moderation',
  care: 'Answered with care',
  output: 'Ember’s reply was stopped',
};

/** "12 Dec at 16:06", in the household's 12- or 24-hour style, like the rest of the app. */
function useWhen(): (iso: string) => string {
  const time = useTimeFormatter();
  return (iso: string) => `${format(new Date(iso), 'd MMM')} at ${time(iso).trim()}`;
}

function ConversationRow({ c, onOpen }: { c: SafeguardingConversation; onOpen: () => void }) {
  const when = useWhen();
  return (
    <li className="emb-row">
      <button type="button" className="emb-chatrow" onClick={onOpen}>
        <span className="emb-chatrow__top">
          <strong>{c.title || 'Untitled chat'}</strong>
          <time className="set-hint" dateTime={c.updatedAt}>
            {when(c.updatedAt)}
          </time>
        </span>
        {c.preview && <span className="emb-chatrow__preview">{c.preview}</span>}
        {(c.flagged > 0 || c.hiddenByChild) && (
          <span className="emb-tool__tags">
            {c.flagged > 0 && (
              <Pill tone="warning" icon={<ShieldAlert size={14} />}>
                {c.flagged === 1 ? '1 flagged message' : `${c.flagged} flagged messages`}
              </Pill>
            )}
            {c.hiddenByChild && <Pill>Deleted from their history</Pill>}
          </span>
        )}
      </button>
    </li>
  );
}

function Transcript({ id, onClose }: { id: ID | null; onClose: () => void }) {
  const q = useTranscript(id);
  const when = useWhen();
  const t = q.data;
  return (
    <Modal open={Boolean(id)} onClose={onClose} size="lg" title={t ? `${t.name}: ${t.title || 'Untitled chat'}` : 'Conversation'}>
      {q.isLoading ? (
        <LoadingBlock />
      ) : q.isError || !t ? (
        <EmptyState title="This conversation isn’t here any more" body="It may have been removed by the household’s retention period." />
      ) : (
        <>
          {t.hiddenByChild && (
            <Notice tone="info">
              {t.name} deleted this from their history. It stays here until the retention period ends.
            </Notice>
          )}
          <ol className="emb-transcript">
            {t.messages.map((m) => (
              <li key={m.id} className={`emb-transcript__msg emb-transcript__msg--${m.role}${m.flag ? ' is-flagged' : ''}`}>
                <span className="emb-transcript__who">
                  <strong>{m.role === 'user' ? t.name : 'Ember'}</strong>
                  <time className="set-hint" dateTime={m.createdAt}>
                    {when(m.createdAt)}
                  </time>
                  {m.flag && (
                    <Pill tone={m.flag === 'care' ? 'info' : 'warning'} icon={<ShieldAlert size={14} />}>
                      {FLAG_LABEL[m.flag]}
                    </Pill>
                  )}
                </span>
                <MarkdownLite text={m.text} />
              </li>
            ))}
          </ol>
        </>
      )}
    </Modal>
  );
}

export function ChildrenChatsPanel() {
  const q = useChildrenChats();
  const [params, setParams] = useSearchParams();
  const open = params.get('chat');
  const show = (id: ID | null) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (id) next.set('chat', id);
        else next.delete('chat');
        return next;
      },
      { replace: !id },
    );
  const kids = q.data ?? [];
  return (
    <SettingsSection
      title="Children’s chats"
      description="Word for word, including refused messages. Children are told their grown-ups can read their chats."
    >
      <Panel flush>
        {q.isLoading ? (
          <LoadingBlock />
        ) : q.isError ? (
          <EmptyState title="Couldn’t load children’s chats" action={<Button onClick={() => q.refetch()}>Try again</Button>} />
        ) : !kids.length ? (
          <EmptyState icon={<MessagesSquare />} title="No children in the household" />
        ) : (
          kids.map((k) => (
            <section key={k.memberId} className="emb-childchats" aria-label={`${k.name}’s chats`}>
              <h3 className="emb-childchats__name">{k.name}</h3>
              {k.conversations.length ? (
                <ul className="emb-rows">
                  {k.conversations.map((c) => (
                    <ConversationRow key={c.id} c={c} onOpen={() => show(c.id)} />
                  ))}
                </ul>
              ) : (
                <p className="set-hint emb-childchats__none">No chats with Ember yet.</p>
              )}
            </section>
          ))
        )}
      </Panel>
      <Transcript id={open} onClose={() => show(null)} />
    </SettingsSection>
  );
}
