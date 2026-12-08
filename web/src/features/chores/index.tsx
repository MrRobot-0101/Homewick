import { Navigate, Route, Routes, useNavigate, useSearchParams } from 'react-router-dom';
import { format, parseISO } from 'date-fns';
import { Settings2 } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { Button, Page, SegmentedControl } from '../../ui';
import { ManagePage } from './ManagePage';
import { ScoresView } from './ScoresView';
import { TodayView } from './TodayView';
import { WeekView } from './WeekView';
import { useToday } from './util';
import './chores.css';

type View = 'today' | 'week' | 'scores';

const VIEWS: { value: View; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'Week' },
  { value: 'scores', label: 'Scores' },
];

function ChoresHome() {
  const { isAdult } = useAuth();
  const navigate = useNavigate();
  const today = useToday();
  const [params, setParams] = useSearchParams();
  const requested = params.get('view');
  const view: View = requested === 'week' || requested === 'scores' ? requested : 'today';

  return (
    <Page
      title="Chores"
      subtitle={format(parseISO(today), 'EEEE d MMMM')}
      actions={
        isAdult ? (
          <Button icon={<Settings2 size={18} />} onClick={() => navigate('/chores/manage')}>
            Manage
          </Button>
        ) : undefined
      }
    >
      <div className="chores-tabs">
        <SegmentedControl options={VIEWS} value={view} onChange={(v) => setParams(v === 'today' ? {} : { view: v }, { replace: true })} />
      </div>
      {view === 'today' && <TodayView today={today} />}
      {view === 'week' && <WeekView today={today} />}
      {view === 'scores' && <ScoresView today={today} />}
    </Page>
  );
}

/** Chores: the housework rota with points. Mounted at /chores/*. */
export default function ChoresFeature() {
  return (
    <Routes>
      <Route index element={<ChoresHome />} />
      <Route path="manage" element={<ManagePage />} />
      <Route path="*" element={<Navigate to="/chores" replace />} />
    </Routes>
  );
}
