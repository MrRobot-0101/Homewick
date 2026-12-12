import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import type { ID, MedicineLog } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap } from '../../lib/hooks';
import { Avatar, Card, EmptyState, LoadingBlock, Page, SectionTitle } from '../../ui';
import { LoadError } from '../pets/parts';
import { useMedicinesOverview, useMedicinesToday } from './api';
import { useLogDose } from './doses';
import { MedicineNote, usePeopleWords } from './parts';
import { PersonToday } from './TodayList';

/** Medicines: today's doses for you and the people you look after, then everyone's full lists. */
export function TodayPage() {
  const { me } = useAuth();
  const members = useMemberMap();
  const { whose } = usePeopleWords();
  const today = useMedicinesToday();
  const overview = useMedicinesOverview();
  const logger = useLogDose();

  // The latest log of each medicine, so an as-needed dose just logged can be undone from here.
  const latestLogs = useMemo(() => {
    const map = new Map<ID, MedicineLog>();
    for (const p of overview.data?.people ?? []) for (const m of p.medicines) if (m.recentLogs[0]) map.set(m.id, m.recentLogs[0]);
    return map;
  }, [overview.data]);

  if (today.isLoading || overview.isLoading) return <Page title="Medicines"><LoadingBlock /></Page>;
  if (today.error || overview.error) {
    return (
      <Page title="Medicines">
        <LoadError what="medicines" error={today.error ?? overview.error} onRetry={() => void Promise.all([today.refetch(), overview.refetch()])} />
      </Page>
    );
  }
  const people = today.data?.people ?? [];
  const everyone = overview.data?.people ?? [];
  const outstanding = today.data?.outstanding ?? 0;

  return (
    <Page title="Medicines" subtitle={people.length ? (outstanding ? `${outstanding} ${outstanding === 1 ? 'dose' : 'doses'} still to log today` : 'Nothing left to log today') : undefined} className="meds">
      <MedicineNote />

      {people.length === 0 ? (
        <Card>
          <EmptyState
            icon="💊"
            title="Nothing to take today"
            body="Add the medicines someone takes, with the times from the label. Homewick reminds them (and the grown-ups they choose) when a dose is due, and keeps a log of what was taken."
          />
        </Card>
      ) : (
        people.map((p) => {
          const member = members.get(p.memberId);
          return (
            <section key={p.memberId} className="meds-person" aria-labelledby={`meds-today-${p.memberId}`}>
              <SectionTitle
                action={
                  <Link to={`person/${encodeURIComponent(p.memberId)}`} className="meds-more">
                    All {whose(p.memberId)} medicines <ChevronRight size={16} aria-hidden />
                  </Link>
                }
              >
                <span id={`meds-today-${p.memberId}`} className="meds-person__name">
                  <Avatar member={member} size={28} />
                  {p.memberId === me?.id ? 'You' : (member?.name ?? 'Someone')}
                </span>
              </SectionTitle>
              <Card>
                <PersonToday person={p} logger={logger} latestLogs={latestLogs} />
              </Card>
            </section>
          );
        })
      )}

      <section aria-labelledby="meds-people">
        <SectionTitle>
          <span id="meds-people">Everyone you look after</span>
        </SectionTitle>
        <Card padded={false}>
          <ul className="meds-people">
            {everyone.map((p) => {
              const member = members.get(p.memberId);
              const n = p.medicines.filter((m) => m.status === 'active' || m.status === 'upcoming').length;
              return (
                <li key={p.memberId}>
                  <Link to={`person/${encodeURIComponent(p.memberId)}`}>
                    <Avatar member={member} size={36} />
                    <span className="meds-people__text">
                      <strong>{p.memberId === me?.id ? `You (${member?.name ?? ''})` : (member?.name ?? 'Someone')}</strong>
                      <span>{n === 0 ? 'No current medicines' : `${n} current ${n === 1 ? 'medicine' : 'medicines'}`}</span>
                    </span>
                    <ChevronRight size={18} aria-hidden />
                  </Link>
                </li>
              );
            })}
          </ul>
        </Card>
        <p className="pets-hint">
          A grown-up&rsquo;s medicines are seen only by them and the grown-ups they choose. A child&rsquo;s are seen by the child and the grown-ups in the household. Never on a wall display, and never by Ember.
        </p>
      </section>
      {logger.ui}
    </Page>
  );
}
