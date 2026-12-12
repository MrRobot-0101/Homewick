import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, Plus } from 'lucide-react';
import type { OccasionGiftProgress, OccasionView } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { Button, EmptyState, LoadingBlock, Page, SectionTitle, toast, toastError } from '../../ui';
import { PlusBadge, PlusLock } from '../../lib/licence';
import { useOccasions, useSaveOccasion } from './api';
import { countdown, countdownParts, longDate, mediumDate, useOccasionTitle, onlyAboutMe, pounds } from './format';
import { OccasionEditor, type OccasionEditorTarget } from './OccasionEditor';
import { IconTile, LoadError, Pill, Tabs } from './parts';

/** One line about the presents, in words the viewer is allowed to hear. */
export function giftLine(gifts: OccasionGiftProgress | null, ownBirthday: boolean): string | null {
  if (ownBirthday) return 'No peeking 🤫';
  if (!gifts) return null;
  if (gifts.total === 0) return 'No gift ideas yet';
  if (gifts.toBuy === 0) return gifts.total === 1 ? 'Present sorted' : `All ${gifts.total} presents sorted`;
  if (gifts.bought === 0) return gifts.total === 1 ? '1 gift idea, nothing bought yet' : `${gifts.total} gift ideas, nothing bought yet`;
  return `${gifts.bought} of ${gifts.total} presents bought`;
}

function GiftMeter({ gifts }: { gifts: OccasionGiftProgress }) {
  if (gifts.total === 0) return null;
  return (
    <span className="occ-meter" role="img" aria-label={`${gifts.bought} of ${gifts.total} bought`}>
      <span style={{ width: `${(gifts.bought / gifts.total) * 100}%` }} />
    </span>
  );
}

function Hero({ occasion, meId }: { occasion: OccasionView; meId: string | null }) {
  const titleOf = useOccasionTitle(meId);
  const days = occasion.daysUntil ?? 0;
  const parts = countdownParts(days);
  const own = onlyAboutMe(occasion, meId);
  const line = giftLine(occasion.gifts, own);
  return (
    <Link to={`/occasions/o/${occasion.id}`} className="occ-hero">
      <span className="occ-hero__count" aria-hidden>
        <strong>{parts.value}</strong>
        <span>{parts.unit}</span>
      </span>
      <span className="occ-hero__text">
        <span className="occ-hero__kicker">Next up · {countdown(days)}</span>
        <span className="occ-hero__title">
          <span aria-hidden>{occasion.icon}</span> {titleOf(occasion)}
        </span>
        <span className="occ-hero__meta">
          {occasion.nextDate && longDate(occasion.nextDate)}
          {occasion.yearsLabel && ` · ${occasion.yearsLabel}`}
        </span>
        {line && (
          <span className="occ-hero__gifts">
            {line}
            {occasion.gifts && occasion.gifts.budget !== null && occasion.gifts.spent !== null && ` · ${pounds(occasion.gifts.spent)} of ${pounds(occasion.gifts.budget)}`}
          </span>
        )}
      </span>
      <ChevronRight size={22} aria-hidden className="occ-hero__go" />
    </Link>
  );
}

function Row({ occasion, meId }: { occasion: OccasionView; meId: string | null }) {
  const titleOf = useOccasionTitle(meId);
  const days = occasion.daysUntil ?? 0;
  const own = onlyAboutMe(occasion, meId);
  const line = giftLine(occasion.gifts, own);
  return (
    <li>
      <Link to={`/occasions/o/${occasion.id}`} className="occ-row">
        <IconTile>{occasion.icon}</IconTile>
        <span className="occ-row__text">
          <span className="occ-row__title">{titleOf(occasion)}</span>
          <span className="occ-row__meta">
            {occasion.nextDate && mediumDate(occasion.nextDate)}
            {occasion.yearsLabel && ` · ${occasion.yearsLabel}`}
          </span>
          {line && (
            <span className="occ-row__gifts">
              {occasion.gifts && <GiftMeter gifts={occasion.gifts} />}
              {line}
            </span>
          )}
        </span>
        <Pill tone={days <= 7 ? 'accent' : days <= 21 ? 'warning' : 'neutral'}>{countdown(days)}</Pill>
      </Link>
    </li>
  );
}

/** /occasions — what is coming up, soonest first. */
export function ComingUpPage() {
  const { me, isAdult } = useAuth();
  const query = useOccasions({ includeHidden: isAdult });
  const save = useSaveOccasion();
  const [editor, setEditor] = useState<OccasionEditorTarget>(null);

  const all = query.data ?? [];
  const upcoming = all.filter((o) => !o.hidden && o.nextDate !== null);
  const christmasHidden = all.some((o) => o.id === 'christmas' && o.hidden);
  const [next, ...rest] = upcoming;
  const soon = rest.filter((o) => (o.daysUntil ?? 0) <= 60);
  const later = rest.filter((o) => (o.daysUntil ?? 0) > 60);
  const noBirthdays = !upcoming.some((o) => o.kind === 'birthday');

  const restoreChristmas = () =>
    save.mutate({ id: 'christmas', input: { hidden: false } }, { onSuccess: () => toast('Christmas is back', 'success'), onError: toastError });

  return (
    <Page
      title="Occasions"
      subtitle="Birthdays, presents and things to look forward to"
      className="occ"
      actions={
        isAdult ? (
          <PlusLock feature="occasions.manage">
            {(locked) => (
              <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditor({})} disabled={locked}>
                Add {locked && <PlusBadge />}
              </Button>
            )}
          </PlusLock>
        ) : undefined
      }
    >
      <Tabs />
      {query.isPending ? (
        <LoadingBlock label="Looking at the calendar…" />
      ) : query.isError ? (
        <LoadError what="your occasions" onRetry={() => void query.refetch()} />
      ) : !next ? (
        <EmptyState
          icon="🎈"
          title="Nothing coming up yet"
          body={isAdult ? 'Add everyone’s date of birth in Settings to see their birthdays here.' : 'Ask a grown-up to add some birthdays and special days.'}
          action={
            isAdult ? (
              <PlusLock feature="occasions.manage">
                {(locked) => (
                  <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditor({})} disabled={locked}>
                    Add an occasion {locked && <PlusBadge />}
                  </Button>
                )}
              </PlusLock>
            ) : undefined
          }
        />
      ) : (
        <>
          <Hero occasion={next} meId={me?.id ?? null} />
          {soon.length > 0 && (
            <section aria-label="In the next two months">
              <SectionTitle>In the next two months</SectionTitle>
              <ul className="occ-list">
                {soon.map((o) => (
                  <Row key={o.id} occasion={o} meId={me?.id ?? null} />
                ))}
              </ul>
            </section>
          )}
          {later.length > 0 && (
            <section aria-label="Later on">
              <SectionTitle>Later on</SectionTitle>
              <ul className="occ-list">
                {later.map((o) => (
                  <Row key={o.id} occasion={o} meId={me?.id ?? null} />
                ))}
              </ul>
            </section>
          )}
          {noBirthdays && isAdult && (
            <p className="occ-tip">
              <span aria-hidden>🎂</span>
              <span>
                No birthdays yet. Add each person’s date of birth in <Link to="/settings">Settings</Link>, and grandparents or friends under <Link to="/occasions/gifts">Gifts</Link>.
              </span>
            </p>
          )}
        </>
      )}
      {christmasHidden && isAdult && (
        <p className="occ-footnote">
          Christmas is hidden.{' '}
          <button type="button" className="occ-linkbtn" onClick={restoreChristmas}>
            Bring it back
          </button>
        </p>
      )}
      <OccasionEditor target={editor} onClose={() => setEditor(null)} />
    </Page>
  );
}
