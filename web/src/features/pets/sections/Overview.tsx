import { Link } from 'react-router-dom';
import { Phone } from 'lucide-react';
import type { PetProfile } from '@hearth/shared';
import { useAuth } from '../../../lib/auth';
import { Card, SectionTitle } from '../../../ui';
import { Attachments } from '../../attachments/Attachments';
import { dayLabel, longDate, relativeDays } from '../format';
import { Fact, Pill } from '../parts';
import { TodayBoard } from '../TodayBoard';

/** Today's ticks for this pet, then who they are. */
export function OverviewSection({ profile }: { profile: PetProfile }) {
  const { isAdult, isDisplay } = useAuth();
  const { pet } = profile;
  const hasToday = profile.feedsToday.length + profile.dosesToday.length + profile.walksToday.length > 0;
  const hasVet = Boolean(pet.vet.name || pet.vet.phone || pet.vet.address);
  const hasAbout = Boolean(pet.dateOfBirth || pet.markings || pet.microchip || pet.notes || pet.sex !== 'unknown' || pet.neutered !== null);
  // Needs attention: vaccinations and treatments whose next one is overdue (the newest of each only).
  const overdue = pet.archived ? [] : profile.records.filter((r) => r.dueInDays !== null && r.dueInDays < 0);

  return (
    <div className="pets-cols">
      <div className="pets-col">
        {overdue.length > 0 && (
          <>
            <SectionTitle>Needs attention</SectionTitle>
            <Card padded={false}>
              <ul className="pets-entries">
                {overdue.map((r) => (
                  <li key={r.id} className="pets-entry">
                    <div className="pets-entry__head">
                      <span className="pets-entry__icon">{r.kind === 'vaccination' ? '💉' : r.kind === 'treatment' ? '🧴' : '📋'}</span>
                      <div className="pets-entry__text">
                        <strong>{r.name}</strong>
                        <span className="muted">Was due {dayLabel(r.nextDue!)}</span>
                      </div>
                      <Pill tone="danger">Overdue {relativeDays(r.dueInDays!).replace(' ago', '')}</Pill>
                    </div>
                    <p className="pets-entry__line">
                      <Link to={`/pets/${pet.id}/vet`}>{isAdult ? 'Book it, then add the new record' : 'Tell a grown-up'}</Link>
                    </p>
                  </li>
                ))}
              </ul>
            </Card>
          </>
        )}
        <SectionTitle>Today</SectionTitle>
        <Card>
          {pet.archived ? (
            <p className="pets-quiet">{pet.name} is no longer with the family, so there is nothing to tick off. Their history is all still here.</p>
          ) : hasToday ? (
            <TodayBoard feeds={profile.feedsToday} doses={profile.dosesToday} walks={profile.walksToday} />
          ) : (
            <p className="pets-quiet">
              Nothing to tick off for {pet.name} today.{' '}
              {isAdult ? (
                <>
                  Start with <Link to={`/pets/${pet.id}/feeding`}>their meals</Link> — then everyone can see who has fed them.
                </>
              ) : (
                'A grown-up can set up their meals and walks.'
              )}
            </p>
          )}
        </Card>
      </div>

      <div className="pets-col">
        <SectionTitle>About {pet.name}</SectionTitle>
        <Card>
          {hasAbout ? (
            <dl className="pets-facts">
              <Fact label="Born">{pet.dateOfBirth ? `${longDate(pet.dateOfBirth)}${pet.ageText ? ` (${pet.ageText})` : ''}` : null}</Fact>
              <Fact label="Sex">{pet.sex === 'unknown' ? null : pet.sex === 'female' ? 'Female' : 'Male'}</Fact>
              <Fact label={pet.sex === 'female' ? 'Spayed' : 'Neutered'}>{pet.neutered === null ? null : pet.neutered ? 'Yes' : 'No'}</Fact>
              <Fact label="Colour and markings">{pet.markings}</Fact>
              <Fact label="Microchip">{pet.microchip && <span className="tabular">{pet.microchip}</span>}</Fact>
              <Fact label="Notes">{pet.notes && <span className="pets-prose">{pet.notes}</span>}</Fact>
            </dl>
          ) : (
            <p className="pets-quiet">{isAdult ? 'Add a birthday, microchip number and notes with Edit, above.' : 'No details yet.'}</p>
          )}
        </Card>

        {hasVet && (
          <>
            <SectionTitle>Vet</SectionTitle>
            <Card>
              <dl className="pets-facts">
                <Fact label="Practice">{pet.vet.name}</Fact>
                <Fact label="Phone">
                  {pet.vet.phone && (
                    <a href={`tel:${pet.vet.phone.replace(/[^\d+]/g, '')}`} className="pets-tel">
                      <Phone size={15} aria-hidden /> {pet.vet.phone}
                    </a>
                  )}
                </Fact>
                <Fact label="Address">{pet.vet.address}</Fact>
              </dl>
            </Card>
          </>
        )}

        {!isDisplay && (
          <Card>
            <Attachments
              ownerType="pets.pet"
              ownerId={pet.id}
              title="Photos and documents"
              readOnly={!isAdult}
              labels={['Photo', 'Microchip certificate', 'Adoption papers', 'Pedigree']}
              emptyHint={`Keep ${pet.name}'s microchip certificate, adoption papers and favourite photos here.`}
            />
          </Card>
        )}
      </div>
    </div>
  );
}
