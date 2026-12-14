import { useIdeaTap } from '../discover/personalisation';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { format, isValid, parseISO } from 'date-fns';
import { CalendarPlus, ChevronRight } from 'lucide-react';
import type { Suggestion } from '@homewick/shared';
import { Button, Modal } from '../../ui';
import { ActionToastHost } from '../discover/actionToast';
import { AddToCalendarSheet } from '../discover/AddToCalendarSheet';
import { useSuggestions } from '../discover/data';
import { suggestionDraft, type CalendarDraft } from '../discover/drafts';
import { SuggestionLinks } from '../discover/SuggestionLinks';
import '../discover/discover.css';
import { PlanToday } from '../discover/plan/PlanToday';
import { useAuth } from '../../lib/auth';
import { HomeCard, SkeletonCard } from './parts';

const IDEAS_SHOWN = 2;

function dayLabel(date: string | null): string | null {
  if (!date) return null;
  const d = parseISO(date);
  return isValid(d) ? format(d, 'EEE d MMM') : null;
}

/** The two best suggestions right now, as a nudge towards Discover. */
export function IdeaTeaser() {
  const tap = useIdeaTap();
  const { me, isDisplay } = useAuth();
  const planner = !!me && !isDisplay;
  const qc = useQueryClient();
  const q = useSuggestions(null);
  // Keep the exact suggestion the visitor tapped, even if the feed changes while it is open.
  const [selected, setSelected] = useState<Suggestion | null>(null);
  const [draft, setDraft] = useState<CalendarDraft | null>(null);

  const selectedDay = dayLabel(selected?.date ?? null);
  if (q.isPending && !selected && !draft) return <SkeletonCard rows={2} titleWidth={130} />;
  const ideas = Array.isArray(q.data) ? q.data.slice(0, IDEAS_SHOWN) : [];

  return (
    <>
      {(ideas.length > 0 || planner) && (
        <HomeCard title="Something to do" link={{ to: '/discover/days-out?view=ideas', label: 'More ideas' }} className="home-ideas">
          <PlanToday />
          <ul className="home-ideas__list">
            {ideas.map((idea) => {
              const when = dayLabel(idea.date);
              return (
                <li key={idea.id}>
                  <button type="button" className="home-idea" aria-haspopup="dialog" onClick={() => { tap(idea.id); setSelected(idea); }}>
                    <span className="home-idea__icon" aria-hidden>
                      {idea.icon || '✨'}
                    </span>
                    <span className="home-idea__body">
                      <span className="home-idea__title">
                        {idea.title}
                        {when && <span className="home-idea__when">{when}</span>}
                      </span>
                      {idea.reason && <span className="home-idea__reason">{idea.reason}</span>}
                    </span>
                    <ChevronRight size={18} className="home-idea__go" aria-hidden />
                  </button>
                </li>
              );
            })}
          </ul>
        </HomeCard>
      )}
      {selected && (
        <Modal
          open
          title={selected.title}
          onClose={() => setSelected(null)}
          footer={
            <Button
              variant="primary"
              icon={<CalendarPlus size={18} />}
              onClick={() => {
                setDraft(suggestionDraft(qc, selected));
                setSelected(null);
              }}
            >
              Add to calendar
            </Button>
          }
        >
          <div className="dsc-sheet">
            {selectedDay && <strong>{selectedDay}</strong>}
            {selected.reason && <p className="dsc-reason">{selected.reason}</p>}
            {selected.description && <p>{selected.description}</p>}
            <SuggestionLinks suggestion={selected} />
            {selected.generatedBy === 'ai' && <p className="dsc-ai">Written by Ember</p>}
          </div>
        </Modal>
      )}
      <AddToCalendarSheet draft={draft} onClose={() => setDraft(null)} />
      <ActionToastHost />
    </>
  );
}
