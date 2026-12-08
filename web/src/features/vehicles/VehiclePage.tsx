import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Pencil } from 'lucide-react';
import { ApiRequestError } from '../../lib/api';
import { AvatarStack, Button, EmptyState, LoadingBlock, Page, SegmentedControl } from '../../ui';
import { useVehicle } from './api';
import { ChargingTab } from './ChargingTab';
import { describe, fuelLabel, plugsIn } from './format';
import { FinanceTab } from './FinanceTab';
import { MileageTab } from './MileageTab';
import { OverviewTab } from './OverviewTab';
import { BackLink, LoadError, Pill, Plate } from './parts';
import { ReplaceTab } from './ReplaceTab';
import { VehicleEditor } from './VehicleEditor';

type Tab = 'overview' | 'charging' | 'mileage' | 'finance' | 'next';
const TABS: { value: Tab; label: string }[] = [
  { value: 'overview', label: 'Overview' },
  { value: 'charging', label: 'Charging' },
  { value: 'mileage', label: 'Miles & costs' },
  { value: 'finance', label: 'Finance' },
  { value: 'next', label: 'Next car' },
];

/** /vehicles/:id — one vehicle, in tabs. The tab is in the address (?tab=finance) so reminders can link straight to it. */
export function VehiclePage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const query = useVehicle(id);
  const [editing, setEditing] = useState(false);
  const tabsRef = useRef<HTMLDivElement>(null);
  const wantedTab = search.get('tab');
  // On a narrow phone the tabs scroll sideways: keep the chosen one in view.
  useEffect(() => {
    tabsRef.current?.querySelector('.is-active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [wantedTab, query.data?.id]);

  const v = query.data;
  if (!v) {
    const missing = query.error instanceof ApiRequestError && query.error.status === 404;
    return (
      <Page className="veh">
        <BackLink />
        {query.isPending ? (
          <LoadingBlock />
        ) : missing ? (
          <EmptyState icon="🚗" title="That vehicle isn't here any more" body="It may have been deleted." action={<Button onClick={() => navigate('/vehicles')}>Back to vehicles</Button>} />
        ) : (
          <LoadError what="this vehicle" error={query.error} onRetry={() => void query.refetch()} />
        )}
      </Page>
    );
  }

  const tabs = TABS.filter((t) => t.value !== 'charging' || plugsIn(v.fuel));
  const wanted = wantedTab as Tab | null;
  const tab: Tab = wanted && tabs.some((t) => t.value === wanted) ? wanted : 'overview';
  const setTab = (next: Tab) => setSearch(next === 'overview' ? {} : { tab: next }, { replace: true });
  const about = describe(v);

  return (
    <Page className="veh veh-detail">
      <BackLink />

      <header className="veh-hero">
        <span className="veh-hero__icon" aria-hidden>
          {plugsIn(v.fuel) ? '⚡' : '🚗'}
        </span>
        <div className="veh-hero__titles">
          <h1>{v.nickname}</h1>
          <p className="muted">{[about, fuelLabel(v.fuel)].filter(Boolean).join(' · ')}</p>
          <div className="veh-hero__meta">
            <Plate registration={v.registration} />
            {v.archived && <Pill tone="quiet">No longer ours</Pill>}
            <AvatarStack memberIds={v.driverIds} size={24} />
          </div>
        </div>
        <Button icon={<Pencil size={18} />} onClick={() => setEditing(true)}>
          Edit
        </Button>
      </header>

      <div className="veh-tabs" ref={tabsRef}>
        <SegmentedControl options={tabs} value={tab} onChange={setTab} />
      </div>

      {tab === 'overview' && <OverviewTab v={v} goTo={setTab} />}
      {tab === 'charging' && <ChargingTab v={v} />}
      {tab === 'mileage' && <MileageTab v={v} />}
      {tab === 'finance' && <FinanceTab v={v} />}
      {tab === 'next' && <ReplaceTab v={v} goTo={setTab} />}

      <VehicleEditor open={editing} onClose={() => setEditing(false)} vehicle={v} />
    </Page>
  );
}
