import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { format, isValid, parseISO } from 'date-fns';
import { ChevronRight } from 'lucide-react';
import type { Suggestion } from '@homewick/shared';
import { api } from '../../lib/api';
import { HomeCard, SkeletonCard } from './parts';

const IDEAS_SHOWN = 2;

function dayLabel(date: string | null): string | null {
  if (!date) return null;
  const d = parseISO(date);
  return isValid(d) ? format(d, 'EEE d MMM') : null;
}

/** The two best suggestions right now, as a nudge towards Discover. */
export function IdeaTeaser() {
  const q = useQuery({
    queryKey: ['discover', 'home', 'suggestions'],
    queryFn: () => api.get<Suggestion[]>('/api/discover/suggestions'),
    staleTime: 10 * 60_000,
  });

  if (q.isPending) return <SkeletonCard rows={2} titleWidth={130} />;
  const ideas = Array.isArray(q.data) ? q.data.slice(0, IDEAS_SHOWN) : [];
  if (ideas.length === 0) return null;

  return (
    <HomeCard title="Something to do" link={{ to: '/discover', label: 'More ideas' }} className="home-ideas">
      <ul className="home-ideas__list">
        {ideas.map((idea) => {
          const when = dayLabel(idea.date);
          return (
            <li key={idea.id}>
              <Link to="/discover" className="home-idea">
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
              </Link>
            </li>
          );
        })}
      </ul>
    </HomeCard>
  );
}
