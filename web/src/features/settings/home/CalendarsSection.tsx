import { CalendarExport } from './CalendarExport';
import { CalendarFeeds } from './CalendarFeeds';
import { CalendarImport } from './CalendarImport';
import { GoogleCalendar } from './GoogleCalendar';
import { SectionStack } from './parts';

/** Settings → Calendars: connect Homewick with the calendars already on everyone's phones. */
export function CalendarsSection() {
  return (
    <SectionStack>
      <GoogleCalendar />
      <CalendarExport />
      <CalendarFeeds />
      <CalendarImport />
    </SectionStack>
  );
}
