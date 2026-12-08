import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Footprints, Plus } from 'lucide-react';
import type { AgendaItem, Pet } from '@hearth/shared';
import { api, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useSettings } from '../../lib/hooks';
import { Button, Card, EmptyState, LoadingBlock, Page, SectionTitle } from '../../ui';
import { usePets, usePetsToday } from './api';
import { dayLabel, daysFromToday, kilos, plusDays, relativeDays, speciesLabel, timeLabel, todayIso } from './format';
import { LoadError, PetAvatar, Pill } from './parts';
import { PetEditor } from './PetEditor';
import { TodayBoard } from './TodayBoard';

/** What is coming up for the pets, from the household agenda (vet visits, boosters, flea days, birthdays). */
function useComingUp() {
  const from = todayIso();
  const to = plusDays(from, 60);
  return useQuery({
    queryKey: ['agenda', 'pets', from, to],
    queryFn: async () => (await api.get<AgendaItem[]>(`/api/agenda${qs({ from, to })}`)).filter((i) => i.module === 'pets'),
  });
}

/** /pets — today's feeds, medicine and walks for everyone, then the pets themselves. */
export function HomePage() {
  const { isAdult } = useAuth();
  const tf = useSettings()?.timeFormat;
  const pets = usePets();
  const today = usePetsToday();
  const comingUp = useComingUp();
  const [adding, setAdding] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const archived = usePets(true);

  if (!pets.data) {
    return <Page title="Pets">{pets.isPending ? <LoadingBlock /> : <LoadError what="your pets" error={pets.error} onRetry={() => void pets.refetch()} />}</Page>;
  }

  const list = pets.data;
  const gone = (archived.data ?? []).filter((p) => p.archived);
  // With no pets left at home, the ones we remember are shown straight away.
  const showGone = showArchived || list.length === 0;
  const t = today.data;
  const hasToday = t && t.feeds.length + t.doses.length + t.walks.length > 0;
  const anyWalks = list.some((p) => p.walks);
  const soon = (comingUp.data ?? []).slice(0, 6);

  return (
    <Page
      title="Pets"
      subtitle={list.length && t ? t.summary : undefined}
      className="pets"
      actions={
        <>
          {anyWalks && (
            <Link to="/pets/walks" className="h-btn h-btn--secondary h-btn--md">
              <Footprints size={18} aria-hidden />
              <span>Walking rota</span>
            </Link>
          )}
          {isAdult && (
            <Button variant="primary" icon={<Plus size={18} />} onClick={() => setAdding(true)}>
              Add a pet
            </Button>
          )}
        </>
      }
    >
      {list.length === 0 && gone.length === 0 ? (
        <EmptyState
          icon="🐾"
          title="No pets here yet"
          body={
            isAdult
              ? 'Add your dog, cat, rabbit or goldfish. Then set up their meals, so everyone can see who has been fed — and nobody gets two breakfasts.'
              : 'Ask a grown-up to add your pet. Then you can tick off feeding and walks here.'
          }
          action={
            isAdult ? (
              <Button variant="primary" icon={<Plus size={18} />} onClick={() => setAdding(true)}>
                Add your first pet
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="pets-home">
          <div className="pets-home__main">
            {list.length > 0 && (
              <>
            <SectionTitle>Today</SectionTitle>
            <Card>
              {!t ? (
                today.isPending ? (
                  <LoadingBlock />
                ) : (
                  <LoadError what="today" error={today.error} onRetry={() => void today.refetch()} />
                )
              ) : hasToday ? (
                <TodayBoard feeds={t.feeds} doses={t.doses} walks={t.walks} showPet={list.length > 1} />
              ) : (
                <p className="pets-quiet">
                  Nothing to tick off today. {isAdult ? 'Open a pet to set up their meals, medicine or walks, and they will show up here every day.' : 'A grown-up can set up meals and walks for each pet.'}
                </p>
              )}
            </Card>
              </>
            )}

            {soon.length > 0 && (
              <>
                <SectionTitle>Coming up</SectionTitle>
                <Card padded={false}>
                  <ul className="pets-rows pets-rows--inset">
                    {soon.map((item) => {
                      const days = daysFromToday(item.date);
                      return (
                        <li key={`${item.id}:${item.date}`} className="pets-row">
                          <Link to={item.url} className="pets-row__main pets-row__main--button">
                            <span className="pets-row__icon">{item.icon}</span>
                            <span className="pets-row__text">
                              <span className="pets-row__title">{item.title}</span>
                              <span className="pets-row__sub">
                                {dayLabel(item.date)}
                                {item.time ? ` at ${timeLabel(item.time, tf)}` : ''}
                                {item.detail ? ` · ${item.detail}` : ''}
                              </span>
                            </span>
                          </Link>
                          <span className="pets-row__right">
                            <Pill tone={days <= 1 ? 'accent' : days <= 7 ? 'warning' : 'quiet'}>{relativeDays(days)}</Pill>
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </Card>
              </>
            )}
          </div>

          <div className="pets-home__side">
            {list.length > 0 && (
              <>
                <SectionTitle>{list.length === 1 ? 'Your pet' : 'Your pets'}</SectionTitle>
                <div className="pets-cards">
                  {list.map((p) => (
                    <PetCard key={p.id} pet={p} />
                  ))}
                </div>
              </>
            )}
            {gone.length > 0 && (
              <button type="button" className="pets-toggle" aria-expanded={showGone} onClick={() => setShowArchived((v) => !v)}>
                <ChevronRight size={16} className={showGone ? 'is-open' : undefined} aria-hidden /> No longer with us
              </button>
            )}
            {showGone && gone.length > 0 && (
              <div className="pets-cards">
                {gone.map((p) => (
                  <PetCard key={p.id} pet={p} />
                ))}
              </div>
            )}
          </div>
        </div>
      )}
      {adding && <PetEditor onClose={() => setAdding(false)} />}
    </Page>
  );
}

function PetCard({ pet }: { pet: Pet }) {
  const line = [pet.breed || speciesLabel(pet.species), pet.ageText].filter(Boolean).join(' · ');
  return (
    <Link to={`/pets/${pet.id}`} className="pets-card">
      <PetAvatar pet={pet} size="lg" />
      <span className="pets-card__text">
        <strong>{pet.name}</strong>
        <span>{line}</span>
        {pet.latestWeightKg !== null && <span className="pets-card__meta">{kilos(pet.latestWeightKg)}</span>}
      </span>
      <ChevronRight size={18} className="pets-card__go" aria-hidden />
    </Link>
  );
}
