/**
 * Settings → Wall display → School days, weekends and holidays: a saved layout in place of the household default on
 * some kinds of day. What kind of day a date is comes from the bank holidays and the school holidays the household
 * entered (`dayKind`); where that is not known the display keeps the household default, and this page says so.
 */
import { useRef } from 'react';
import { Link } from 'react-router-dom';
import { CalendarDays } from 'lucide-react';
import { DAY_KINDS, dayKind, schoolDatesReach, type DayKind, type DayLayouts, type DisplaySettings, type HouseholdSettings } from '@homewick/shared';
import { PlusNotice, useFeature } from '../../lib/licence';
import { EmptyState, Field, LoadingBlock, Select } from '../../ui';
import { addDaysIso, dayAt, useClock } from '../display/time';
import { AutosaveStatus, ErrorNote, Notice, Panel } from './components';
import { useHolidays } from './home/data';
import { SettingsSection } from './SettingsSection';
import { useDisplayLayouts } from './WallLayouts';
import { readFailed } from '../../lib/api';

export const DAY_KIND_LABELS: Record<DayKind, string> = { school: 'School days', weekend: 'Weekends', holiday: 'Holidays' };
const HINTS: Record<DayKind, string> = {
  school: 'Weekdays that are not a holiday.',
  weekend: 'Every Saturday and Sunday.',
  holiday: 'Weekdays that are a bank holiday or a school holiday.',
};
const TODAY: Record<DayKind, string> = { school: 'Today is a school day.', weekend: 'Today is a weekend.', holiday: 'Today is a holiday.' };

export function DayLayoutsPanel({ settings, save, state }: { settings: HouseholdSettings; save: (display: Partial<DisplaySettings>) => void; state: 'idle' | 'saving' | 'saved' }) {
  const layouts = useDisplayLayouts();
  const { access } = useFeature('displays.scheduledLayouts');
  const allowed = access === 'full';
  const today = useClock((m) => dayAt(m, settings.timezone));
  const holidays = useHolidays(today, addDaysIso(today, 365));
  const saved = layouts.data ?? [];
  // Two days picked quickly are two saves. Until the last is back, the answer to the first is out of date.
  const latest = useRef<DayLayouts | null>(null);
  const stored = (state === 'saving' && latest.current) || settings.display.dayLayouts;
  const chosen: DayLayouts = {};
  for (const kind of DAY_KINDS) {
    const id = stored?.[kind];
    if (saved.some((l) => l.id === id)) chosen[kind] = id;
  }

  const set = (kind: DayKind, id: string) => {
    const next = { ...chosen };
    if (id) next[kind] = id;
    else delete next[kind];
    latest.current = next;
    save({ dayLayouts: next });
  };

  // Bank holidays only exist for the UK here: elsewhere there are none to wait for.
  const uk = ['', 'GB', 'UK'].includes((settings.country ?? '').trim().toUpperCase());
  const bank = (holidays.data ?? []).filter((h) => h.type === 'bank');
  const noBank = uk && bank.length === 0;
  const kind = dayKind(today, settings.schoolHolidays, bank.some((h) => h.date === today) || (noBank ? null : false));
  const noSchoolDates = !schoolDatesReach(today, settings.schoolHolidays);
  const unsure = allowed && holidays.data !== undefined && Boolean(chosen.school || chosen.holiday);

  return (
    <SettingsSection title="School days, weekends and holidays" actions={<AutosaveStatus state={state} />}>
      {!allowed && (
        <PlusNotice feature="displays.scheduledLayouts" compact>
          {access === 'readOnly' ? undefined : 'Change what the wall display shows on school days, weekends and holidays.'}
        </PlusNotice>
      )}
      <Panel>
        {layouts.isLoading ? (
          <LoadingBlock />
        ) : readFailed(layouts) ? (
          <ErrorNote message={layouts.error?.message} onRetry={() => layouts.refetch()} />
        ) : saved.length === 0 ? (
          <EmptyState icon={<CalendarDays size={40} />} title="No saved layouts yet" body="Save a layout above first." />
        ) : (
          <div className="set-form">
            {DAY_KINDS.map((k) => (
              <Field key={k} label={DAY_KIND_LABELS[k]} hint={HINTS[k]}>
                <Select value={chosen[k] ?? ''} disabled={!allowed} onChange={(e) => set(k, e.target.value)}>
                  <option value="">Household default</option>
                  {saved.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </Select>
              </Field>
            ))}
            {unsure && noSchoolDates && (
              <Notice tone="info" title="School days are not known yet">
                No coming school holidays are on the list. Until some are, weekdays that are not a bank holiday show the household default. <Link to="/settings/school-holidays">Add school holidays</Link>
              </Notice>
            )}
            {unsure && noBank && (
              <Notice tone="info" title="Bank holidays are not known yet">
                Homewick has not been able to fetch their dates. Until it does, weekdays outside the school holidays show the household default.
              </Notice>
            )}
            {holidays.data && kind && <p className="dash-row__note">{TODAY[kind]}</p>}
          </div>
        )}
      </Panel>
    </SettingsSection>
  );
}
