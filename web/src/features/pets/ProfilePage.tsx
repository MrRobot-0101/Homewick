import { useState } from 'react';
import { NavLink, Navigate, useNavigate, useParams } from 'react-router-dom';
import clsx from 'clsx';
import { Pencil } from 'lucide-react';
import { ApiRequestError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Button, Card, EmptyState, LoadingBlock, Page } from '../../ui';
import { usePetProfile } from './api';
import { kilos, speciesLabel } from './format';
import { BackLink, LoadError, PetAvatar, Pill } from './parts';
import { PetEditor } from './PetEditor';
import { FeedingSection } from './sections/Feeding';
import { HealthSection } from './sections/Health';
import { MedicationSection } from './sections/Medication';
import { MoneySection } from './sections/Money';
import { OverviewSection } from './sections/Overview';
import { VetSection } from './sections/Vet';
import { WalksSection } from './sections/Walks';

const TABS = ['overview', 'feeding', 'medication', 'vet', 'health', 'walks', 'money'] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = { overview: 'Today', feeding: 'Feeding', medication: 'Medicine', vet: 'Vet', health: 'Health', walks: 'Walks', money: 'Insurance and costs' };

/** /pets/:id[/:tab] — one pet: today, feeding, medicine, the vet, health, walks, insurance and costs. */
export function ProfilePage() {
  const { id = '', tab: tabParam } = useParams();
  const navigate = useNavigate();
  const { isAdult, isDisplay } = useAuth();
  const query = usePetProfile(id);
  const [editing, setEditing] = useState(false);

  const profile = query.data;
  if (!profile) {
    const missing = query.error instanceof ApiRequestError && query.error.status === 404;
    return (
      <Page className="pets">
        <BackLink to="/pets">Pets</BackLink>
        {query.isPending ? (
          <LoadingBlock />
        ) : missing ? (
          <EmptyState icon="🐾" title="That pet isn't here any more" body="They may have been removed." action={<Button onClick={() => navigate('/pets')}>Back to pets</Button>} />
        ) : (
          <LoadError what="this pet" error={query.error} onRetry={() => void query.refetch()} />
        )}
      </Page>
    );
  }

  const { pet } = profile;
  const tabs = TABS.filter((t) => (t === 'walks' ? pet.walks : t === 'money' ? !isDisplay : true));
  const tab: Tab = (tabs as readonly string[]).includes(tabParam ?? '') ? (tabParam as Tab) : 'overview';
  if (tabParam && tab !== tabParam) return <Navigate to={`/pets/${pet.id}`} replace />;

  const facts = [speciesLabel(pet.species), pet.breed, pet.ageText].filter(Boolean).join(' · ');
  const due = {
    feeding: profile.feedsToday.filter((f) => f.state === 'due' || f.state === 'late').length,
    medication: profile.dosesToday.filter((d) => d.state !== 'given' && d.state !== 'upcoming').length,
    walks: profile.walksToday.filter((w) => w.state === 'due' || w.state === 'late').length,
    // Vaccinations and treatments that are overdue.
    vet: profile.records.filter((r) => r.dueInDays !== null && r.dueInDays < 0).length,
  };

  return (
    <Page className="pets pets-profile">
      <BackLink to="/pets">Pets</BackLink>

      <Card className="pets-hero">
        <PetAvatar pet={pet} size="xl" />
        <div className="pets-hero__text">
          <h1>{pet.name}</h1>
          <p className="muted">{facts}</p>
          <div className="pets-hero__chips">
            {pet.archived && <Pill>No longer with us</Pill>}
            {pet.sex !== 'unknown' && <Pill>{pet.sex === 'female' ? 'Female' : 'Male'}</Pill>}
            {pet.neutered && <Pill>{pet.sex === 'female' ? 'Spayed' : 'Neutered'}</Pill>}
            {pet.latestWeightKg !== null && <Pill>{kilos(pet.latestWeightKg)}</Pill>}
          </div>
        </div>
        {isAdult && (
          <Button icon={<Pencil size={16} />} onClick={() => setEditing(true)} className="pets-hero__edit">
            Edit
          </Button>
        )}
      </Card>

      <nav className="pets-tabs" aria-label={`${pet.name}'s pages`}>
        {tabs.map((t) => {
          const n = t === 'feeding' || t === 'medication' || t === 'walks' || t === 'vet' ? due[t] : 0;
          return (
            <NavLink key={t} to={t === 'overview' ? `/pets/${pet.id}` : `/pets/${pet.id}/${t}`} end replace className={({ isActive }) => clsx('pets-tab', isActive && 'is-active')}>
              {TAB_LABEL[t]}
              {n > 0 && <span className="pets-tab__count" aria-label={`${n} to do`}>{n}</span>}
            </NavLink>
          );
        })}
      </nav>

      {tab === 'overview' && <OverviewSection profile={profile} />}
      {tab === 'feeding' && <FeedingSection profile={profile} />}
      {tab === 'medication' && <MedicationSection profile={profile} />}
      {tab === 'vet' && <VetSection profile={profile} />}
      {tab === 'health' && <HealthSection profile={profile} />}
      {tab === 'walks' && <WalksSection profile={profile} />}
      {tab === 'money' && <MoneySection profile={profile} />}

      {editing && <PetEditor pet={pet} onClose={() => setEditing(false)} />}
    </Page>
  );
}
