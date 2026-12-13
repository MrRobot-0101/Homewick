import { useDemo } from '../../demo';
import { CalendarExport } from './CalendarExport';
import { CalendarFeeds } from './CalendarFeeds';
import { CalendarImport } from './CalendarImport';
import { GoogleCalendar } from './GoogleCalendar';
import { SectionStack } from './parts';

/** Settings → Calendars: connect Hearth with the calendars already on everyone's phones. */
export function CalendarsSection() {
  const demo = useDemo();
  return (
    <SectionStack>
      <GoogleCalendar />
      {!demo && <CalendarExport />}
      <CalendarFeeds />
      <CalendarImport />
    </SectionStack>
  );
}
