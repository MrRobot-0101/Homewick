import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import type { SmartHomeSummary } from '@hearth/shared';
import { api } from '../../lib/api';
import { useEntitled } from '../../lib/licence';
import { Card } from '../../ui';
import { Pill, listOf, powerText } from './parts';
import './smarthome.css';
import { SimulatedTag } from '../demo';

/**
 * A small "how is the house" card for the Today page or the wall display.
 * Shows only what the viewer is allowed to see (the server decides), and nothing at all
 * until Home Assistant is connected and an admin has finished the set-up.
 * Pass `link={false}` where there is nowhere to go (the wall display).
 */
export function SmartHomeCard({ link = true }: { link?: boolean }) {
  // On Free there is nothing to ask for (Home Assistant is part of Plus): no refused request on every visit.
  const entitled = useEntitled('integrations.homeAssistant');
  const q = useQuery({
    queryKey: ['smarthome', 'summary'],
    queryFn: () => api.get<SmartHomeSummary>('/api/smarthome/summary'),
    enabled: entitled,
    refetchInterval: 60_000,
    staleTime: 1_000,
    retry: false,
  });
  const s = q.data;
  if (!s || !s.headline) return null;
  const finished = s.appliances.filter((a) => a.state === 'finished');
  const running = s.appliances.filter((a) => a.state === 'running');
  return (
    <Card className="sh-card sh-today">
      <header className="sh-section__head">
        <h2>
          At home
          <SimulatedTag />
        </h2>
        {link && (
          <Link to="/smarthome" className="sh-today__all">
            Smart home
            <ChevronRight size={16} aria-hidden />
          </Link>
        )}
      </header>
      <p className="sh-lead">{s.headline}</p>
      {(finished.length > 0 || running.length > 0) && (
        <p className="sh-today__pills">
          {finished.map((a) => (
            <Pill key={a.id} tone="good">
              {a.icon} {a.name} finished
            </Pill>
          ))}
          {running.map((a) => (
            <Pill key={a.id} tone="info">
              {a.icon} {a.name} running
            </Pill>
          ))}
        </p>
      )}
      <ul className="sh-today__facts muted">
        {s.heating && <li>{s.heating}</li>}
        {s.solar && <li>{s.solar}</li>}
        {s.open.length > 1 && <li>Open: {listOf(s.open)}.</li>}
        {!s.connected && <li>Home Assistant is not answering at the moment — this is the last Homewick heard.</li>}
        {s.connected && s.powerNow !== null && !s.headline.includes(' W') && !s.headline.includes('kW') && <li>Using {powerText(s.powerNow)} right now.</li>}
      </ul>
    </Card>
  );
}
