import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Link } from 'react-router-dom';
import { SlidersHorizontal } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { useSettings } from '../../lib/hooks';
import { useMemberPrefs } from '../../shell/areas';
import { Page } from '../../ui';
import { BriefingCard } from '../assistant/BriefingCard';
import { FamilyLocations } from '../location/FamilyLocations';
import { RenewalsCard } from '../renewals/RenewalsCard';
import { SmartHomeCard } from '../smarthome/SmartHomeCard';
import { Agenda } from './Agenda';
import { BinsCard } from './BinsCard';
import { CarCard } from './CarCard';
import { arrangeCards, availableCards, cardSize, placeOf, type TodayCardDef, type TodayPlace } from './cards';
import { ComingUp } from './ComingUp';
import { DinnerCard } from './DinnerCard';
import { Greeting } from './Greeting';
import { HouseCard } from './HouseCard';
import { IdeaTeaser } from './IdeaTeaser';
import { MoneyCard } from './MoneyCard';
import { MyChores } from './MyChores';
import { Safe } from './parts';
import { PetsCard } from './PetsCard';
import { MedicinesCard } from './MedicinesCard';
import { PhotoMemory } from './PhotoMemory';
import { QuickActions } from './QuickActions';
import { ShoppingQuickAdd } from './ShoppingQuickAdd';
import { isoDate, useNow } from './time';
import { PHONE_QUERY, slotId, TodayGlance, useMediaQuery } from './TodayGlance';
import { TripCard } from './TripCard';
import { WeatherStrip } from './WeatherStrip';
import { FinishSettingUpCard } from '../onboarding/FinishSettingUpCard';
import { AvailableUpdateCard } from '../admin/AvailableUpdateCard';
import { UpdateNoticeCard } from '../admin/UpdateNoticeCard';
import { AppNudge } from '../notifications/AppNudge';
import './home.css';

/**
 * Which of the two columns hold nothing visible (every card in them stepped aside), so the grid can
 * drop to one column. Watched in script rather than with :has(), which older Android WebViews lack.
 */
function useEmptyColumns(grid: RefObject<HTMLDivElement>): { main: boolean; side: boolean; full: boolean } {
  const [empty, setEmpty] = useState({ main: false, side: false, full: true });
  useLayoutEffect(() => {
    const el = grid.current;
    if (!el) return;
    const blank = (col: Element | null) => !col || [...col.children].every((slot) => slot.childElementCount === 0);
    const check = () => {
      const next = { main: blank(el.querySelector('.home__col--main')), side: blank(el.querySelector('.home__col--side')), full: blank(el.querySelector('.home__wide')) };
      setEmpty((was) => (was.main === next.main && was.side === next.side && was.full === next.full ? was : next));
    };
    check();
    const watch = new MutationObserver(check);
    watch.observe(el, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [grid]);
  return empty;
}

/**
 * Today — the home screen. A calm, glanceable summary of the day for whoever
 * is signed in. Every section fetches for itself and steps aside quietly if
 * its part of Homewick is unavailable, so one missing module never spoils the page.
 * Which cards appear, in what order and at what size, is each person's own choice
 * (Settings → Shortcuts and Today); cards for switched-off areas, and adults-only cards for
 * children, are left out (the widget rules in `@homewick/shared` widgets.ts).
 * Sizes: small cards sit in the narrow column, medium in the wide one, large across both.
 */
export default function HomePage() {
  const now = useNow();
  const today = isoDate(now);
  const { role, me } = useAuth();
  const disabledModules = useSettings()?.disabledModules;
  const prefs = useMemberPrefs();

  const available = availableCards({ role: role ?? 'child', disabledModules: disabledModules ?? [] });
  const arranged = arrangeCards(available, prefs);
  // A child's Today starts with their chores, unless they have put the cards in their own order.
  const childFirst = role === 'child' && prefs.todayOrder.length === 0;
  const cards = childFirst ? [...arranged.filter((c) => c.id === 'chores'), ...arranged.filter((c) => c.id !== 'chores')] : arranged;
  const dinnerOn = cards.some((c) => c.id === 'dinner');
  const agendaOn = cards.some((c) => c.id === 'agenda');
  const phone = useMediaQuery(PHONE_QUERY);
  const grid = useRef<HTMLDivElement>(null);
  const empty = useEmptyColumns(grid);

  const render: Record<string, () => ReactNode> = {
    briefing: () => <BriefingCard variant="card" />,
    agenda: () => <Agenda now={now} />,
    dinner: () => <DinnerCard now={now} />,
    chores: () => <MyChores today={today} />,
    pets: () => <PetsCard now={now} />,
    'coming-up': () => <ComingUp now={now} dinnerCardOn={dinnerOn} agendaCardOn={agendaOn} />,
    bins: () => <BinsCard now={now} />,
    trip: () => <TripCard />,
    smarthome: () => <SmartHomeCard />,
    renewals: () => <RenewalsCard />,
    money: () => <MoneyCard now={now} />,
    car: () => <CarCard />,
    house: () => <HouseCard />,
    shopping: () => <ShoppingQuickAdd />,
    locations: () => <FamilyLocations variant="card" />,
    photo: () => <PhotoMemory now={now} />,
    ideas: () => <IdeaTeaser />,
    medicines: () => <MedicinesCard />,
  };

  const place = (c: TodayCardDef): TodayPlace => placeOf(cardSize(c, prefs));
  const column = (which: TodayPlace) =>
    cards
      .filter((c) => place(c) === which && render[c.id])
      .map((c) => (
        <div key={c.id} id={slotId(c.id)} className="home__slot">
          <Safe>{render[c.id]!()}</Safe>
        </div>
      ));

  return (
    <Page className="home">
      <div className="home__top">
        <Greeting now={now} showNext={agendaOn} />
        <QuickActions />
      </div>
      <Safe>
        <UpdateNoticeCard />
      </Safe>
      <Safe>
        <AvailableUpdateCard />
      </Safe>
      <Safe>
        <FinishSettingUpCard>
          <Safe>
            <AppNudge />
          </Safe>
        </FinishSettingUpCard>
      </Safe>
      <Safe>
        <WeatherStrip now={now} />
      </Safe>
      {phone && (
        <Safe>
          <TodayGlance now={now} cardIds={cards.map((c) => c.id)} />
        </Safe>
      )}

      <div ref={grid} className="home__cards">
        {cards.some((c) => place(c) === 'full') && <div className={empty.full ? 'home__wide is-empty' : 'home__wide'}>{column('full')}</div>}
        <div className={empty.main || empty.side ? 'home__grid is-single' : 'home__grid'}>
          <div className={empty.main ? 'home__col home__col--main is-empty' : 'home__col home__col--main'}>{column('main')}</div>
          <div className={empty.side ? 'home__col home__col--side is-empty' : 'home__col home__col--side'}>{column('side')}</div>
        </div>
      </div>

      {me && (
        <Link to="/settings/layout" className="home__customise">
          <SlidersHorizontal size={16} aria-hidden />
          Change what is on this page
        </Link>
      )}
    </Page>
  );
}
