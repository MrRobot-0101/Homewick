/**
 * The setup guide's own content for the area steps, so nothing in the guide takes you away from it:
 * add a vehicle, a pet, the house's appliances, bills and jobs, food preferences, and connect services,
 * all in place. Each reuses the area's own forms.
 */
import { useState, type ReactNode } from 'react';
import { CalendarDays, Plus, PlugZap, Trash2, Wrench } from 'lucide-react';
import type { FeatureId, HouseholdConnection, ModuleKey } from '@homewick/shared';
import { PlusBadge, useFeature } from '../../lib/licence';
import clsx from 'clsx';
import { Button, Card, LoadingBlock } from '../../ui';
import { useModuleEnabled } from '../../shell/areas';
import { useVehicles } from '../vehicles/api';
import { VehicleEditor } from '../vehicles/VehicleEditor';
import { usePets } from '../pets/api';
import { PetEditor } from '../pets/PetEditor';
import { useContacts, useHouseSettings, useInventory, useJobs, useUtilities } from '../house/api';
import { ItemSheet } from '../house/InventoryPage';
import { UtilitySheet } from '../house/UtilitiesPage';
import { JobSheet } from '../house/MaintenancePage';
import { FoodPeople } from '../meals/PeoplePage';
import { useSmartSetup } from '../smarthome/api';
import { ConnectStep } from '../smarthome/Setup';
import { GoogleCalendar } from '../settings/home/GoogleCalendar';
import { BinsSection } from '../settings/home/BinsSection';
import { useIntegrations } from '../settings/integrations';
import { ErrorNote } from '../settings/components';
import { useEmberAdmin } from '../ember-admin/data';
import { EmberSwitch } from '../ember-admin/EmberConsent';
import { isRefusal } from '../../lib/api';
import '../ember-admin/ember-admin.css';
import '../vehicles/vehicles.css';
import '../pets/pets.css';
import '../house/house.css';
import '../meals/meals.css';
import '../smarthome/smarthome.css';

/** An area the household has switched off gets a note instead of its form. */
function AreaOff({ module, name, children }: { module: ModuleKey; name: string; children: ReactNode }) {
  const enabled = useModuleEnabled();
  if (!enabled(module)) {
    return (
      <Card className="onb-area">
        <p className="muted">{name} is switched off in step 2.</p>
      </Card>
    );
  }
  return <>{children}</>;
}

/** What has been added so far, as short chips, or a line saying nothing has. */
function Added({ items, none }: { items: string[]; none: string }) {
  if (items.length === 0) return <p className="muted onb-area__none">{none}</p>;
  return (
    <ul className="onb-added" aria-label="Added so far">
      {items.map((name, i) => (
        <li key={`${name}-${i}`}>{name}</li>
      ))}
    </ul>
  );
}

/** On Free, an Add button for something Plus: marked, and not opening a form that can't be saved. */
function AddButton({ feature, icon, onClick, children }: { feature: FeatureId; icon: ReactNode; onClick: () => void; children: ReactNode }) {
  const { access } = useFeature(feature);
  const locked = access !== 'full';
  return (
    <Button icon={icon} onClick={onClick} disabled={locked}>
      {children}
      {locked && <PlusBadge />}
    </Button>
  );
}

export function VehiclesStep() {
  const q = useVehicles();
  const [adding, setAdding] = useState(false);
  const list = (q.data ?? []).filter((v) => !v.archived);
  return (
    <AreaOff module="vehicles" name="Vehicles">
      <Card className="onb-area">
        {q.isLoading ? <LoadingBlock /> : <Added items={list.map((v) => (v.registration ? `${v.nickname} · ${v.registration}` : v.nickname))} none="No vehicles yet." />}
        <AddButton feature="vehicles.manage" icon={<Plus size={18} />} onClick={() => setAdding(true)}>
          {list.length ? 'Add another vehicle' : 'Add a vehicle'}
        </AddButton>
      </Card>
      <VehicleEditor open={adding} onClose={() => setAdding(false)} stay />
    </AreaOff>
  );
}

export function PetsStep() {
  const q = usePets();
  const [adding, setAdding] = useState(false);
  const list = q.data ?? [];
  return (
    <AreaOff module="pets" name="Pets">
      <Card className="onb-area">
        {q.isLoading ? <LoadingBlock /> : <Added items={list.map((p) => `${p.emoji} ${p.name}`)} none="No pets yet." />}
        <Button icon={<Plus size={18} />} onClick={() => setAdding(true)}>
          {list.length ? 'Add another pet' : 'Add a pet'}
        </Button>
      </Card>
      {adding && <PetEditor onClose={() => setAdding(false)} stay />}
    </AreaOff>
  );
}

export function PropertyStep() {
  return (
    <AreaOff module="house" name="Our home">
      <PropertyParts />
    </AreaOff>
  );
}

function PropertyParts() {
  const items = useInventory({ room: '', category: '', q: '' });
  const settings = useHouseSettings();
  const utilities = useUtilities();
  const jobs = useJobs();
  const contacts = useContacts().data ?? [];
  const [open, setOpen] = useState<'item' | 'bill' | 'job' | null>(null);
  const rooms = items.data?.rooms ?? settings.data?.rooms ?? [];
  const close = () => setOpen(null);

  return (
    <>
      <Card className="onb-area">
        <h3 className="onb-area__title">The boiler and appliances</h3>
        <Added items={(items.data?.items ?? []).map((i) => i.name)} none="Nothing added yet." />
        <AddButton feature="house.projects" icon={<Plus size={18} />} onClick={() => setOpen('item')}>
          Add an appliance
        </AddButton>
      </Card>
      <Card className="onb-area">
        <h3 className="onb-area__title">Bills and suppliers</h3>
        <Added items={(utilities.data ?? []).map((u) => u.supplier || u.kind)} none="Nothing added yet." />
        <AddButton feature="house.property" icon={<Plus size={18} />} onClick={() => setOpen('bill')}>
          Add a bill
        </AddButton>
      </Card>
      <Card className="onb-area">
        <h3 className="onb-area__title">Regular jobs</h3>
        <Added items={(jobs.data ?? []).map((j) => `${j.icon} ${j.title}`)} none="Nothing added yet." />
        <AddButton feature="house.property" icon={<Wrench size={18} />} onClick={() => setOpen('job')}>
          Add a job
        </AddButton>
      </Card>
      <ItemSheet open={open === 'item'} rooms={rooms} onClose={close} />
      <UtilitySheet target={open === 'bill' ? {} : null} onClose={close} />
      <JobSheet target={open === 'job' ? {} : null} contacts={contacts} onClose={close} />
    </>
  );
}

export function DietaryStep() {
  return (
    <AreaOff module="meals" name="Meals">
      <div className="meals onb-embed">
        <FoodPeople />
      </div>
    </AreaOff>
  );
}

type Service = 'google' | 'bins' | 'homeassistant';
/** `offer`: shown only while the server says this household can connect it. */
const SERVICES: { id: Service; label: string; icon: ReactNode; offer?: HouseholdConnection['id'] }[] = [
  { id: 'google', label: 'Google Calendar', icon: <CalendarDays size={18} />, offer: 'google-calendar' },
  { id: 'bins', label: 'Bin days', icon: <Trash2 size={18} /> },
  { id: 'homeassistant', label: 'Home Assistant', icon: <PlugZap size={18} />, offer: 'home-assistant' },
];

export function IntegrationsStep() {
  const offers = useIntegrations();
  const [chosen, setService] = useState<Service | null>(null);
  if (offers.isLoading) return <LoadingBlock />;
  const shown = SERVICES.filter((s) => !s.offer || offers.data?.connections.some((c) => c.id === s.offer));
  const service = shown.some((s) => s.id === chosen) ? chosen : shown[0]?.id;
  return (
    <div className="onb-embed">
      <div className="onb-tabs" role="tablist" aria-label="Services">
        {shown.map((s) => (
          <button key={s.id} type="button" role="tab" aria-selected={service === s.id} className={clsx('onb-tab', service === s.id && 'is-current')} onClick={() => setService(s.id)}>
            {s.icon}
            {s.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" className="onb-tabpanel">
        {service === 'google' && <GoogleCalendar inGuide />}
        {service === 'bins' && <BinsSection />}
        {service === 'homeassistant' && <HomeAssistantConnect />}
      </div>
    </div>
  );
}

function HomeAssistantConnect() {
  const q = useSmartSetup(true);
  if (!q.data) return <LoadingBlock />;
  return (
    <div className="sh sh-setup">
      <ConnectStep status={q.data.status} onConnected={() => void q.refetch()} />
      {q.data.status.configured && <p className="muted onb-small">Connected. Finish in Smart home → Set-up.</p>}
    </div>
  );
}

/**
 * Ember is optional and starts off. Switching it on here shows the same privacy note, and asks for the same
 * yes, as Settings → Ember AI. Skipping the step leaves it off.
 */
export function EmberStep() {
  const q = useEmberAdmin();
  if (q.isLoading) return <LoadingBlock />;
  if (!q.data || isRefusal(q.error)) return <ErrorNote message={q.error?.message} onRetry={() => q.refetch()} />;
  return (
    <Card className="onb-area">
      <p>
        Ember is Homewick’s helper. It can write a short briefing and answer questions about your calendar, lists and meals. With AI switched on it can also chat, and then some of your
        household’s information is sent to an AI service. The note below says which, and what.
      </p>
      <p className="muted">Everything else in Homewick works without it. You can switch it on or off later in Settings → Ember AI.</p>
      <EmberSwitch state={q.data} />
    </Card>
  );
}
