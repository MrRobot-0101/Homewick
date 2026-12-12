import { useMemo, useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { BellRing, CalendarCog, ChevronRight, Plus, Trash2 } from 'lucide-react';
import type { Bin, BinCollection, ID } from '@hearth/shared';
import { api } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { useEntitled } from '../../../lib/licence';
import { Button, EmptyState, LoadingBlock, confirmDialog, toast, toastError } from '../../../ui';
import { SettingsSection } from '../SettingsSection';
import { BinModal } from './BinModal';
import { BankHolidayNotice, OverrideList, OverrideModal } from './BinOverrides';
import { CouncilBinsCard } from './CouncilBins';
import { describeSchedule } from './binSchedule';
import { BINS_KEY, UPCOMING_DAYS, useBinOverrides, useBins, useCouncilStatus, useHolidays, useUpcomingCollections } from './data';
import { BinSwatch, DateBadge, Meta, Panel, QueryError, ReadOnlyNote, SectionStack } from './parts';
import { addDaysIso, capitalise, fmtDay, relativeDay, todayIso } from './util';

const PREVIEW_COUNT = 6;
const lowerFirst = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);

/** Settings → Bins: which bins there are, when they go out, and one-off changes. */
export function BinsSection() {
  const { isAdult } = useAuth();
  const qc = useQueryClient();
  const today = useMemo(todayIso, []);
  const [editing, setEditing] = useState<Bin | 'new' | null>(null);
  const [changing, setChanging] = useState(false);

  const binsQ = useBins();
  const upcomingQ = useUpcomingCollections();
  const overridesQ = useBinOverrides();
  const councilName = useCouncilStatus().data?.connection?.councilName ?? null;
  const councilAvailable = useEntitled('bins.councilIntegration');
  const holidaysQ = useHolidays(today, addDaysIso(today, UPCOMING_DAYS));

  const bins = binsQ.data ?? [];
  const upcoming = useMemo(() => (upcomingQ.data ?? []).filter((c) => c.bins.length > 0), [upcomingQ.data]);
  const bankHolidays = useMemo(() => (holidaysQ.data ?? []).filter((h) => h.type === 'bank'), [holidaysQ.data]);

  /** Bin id → its next collection, straight from the server's view of the schedule (overrides included). */
  const nextByBin = useMemo(() => {
    const map = new Map<ID, BinCollection>();
    for (const c of upcoming) for (const b of c.bins) if (!map.has(b.id)) map.set(b.id, c);
    return map;
  }, [upcoming]);

  /** Changes that still matter: for a bin that exists, and not wholly in the past. */
  const overrides = useMemo(() => {
    const ids = new Set(bins.map((b) => b.id));
    return (overridesQ.data ?? [])
      .filter((o) => ids.has(o.binId) && (o.originalDate >= today || (o.newDate ?? '') >= today))
      .sort((a, b) => a.originalDate.localeCompare(b.originalDate));
  }, [overridesQ.data, bins, today]);

  const remove = useMutation({
    mutationFn: (bin: Bin) => api.delete(`/api/bins/${bin.id}`),
    onMutate: async (bin) => {
      await qc.cancelQueries({ queryKey: BINS_KEY });
      const previous = qc.getQueryData<Bin[]>(BINS_KEY);
      qc.setQueryData<Bin[]>(BINS_KEY, (old) => old?.filter((b) => b.id !== bin.id));
      return { previous };
    },
    onError: (err, _bin, ctx) => {
      if (ctx?.previous) qc.setQueryData(BINS_KEY, ctx.previous);
      toastError(err);
    },
    onSuccess: (_d, bin) => toast(`${bin.name} removed`, 'success'),
    onSettled: () => qc.invalidateQueries({ queryKey: ['bins'] }),
  });

  const askDelete = async (bin: Bin) => {
    const ok = await confirmDialog({
      title: `Delete ${bin.name}?`,
      body: bin.fromCouncil
        ? 'Its collection days and reminders will stop, and Homewick will no longer show this bin from the council. You can bring it back with Change, under “Bin days from your council”.'
        : 'Its collection days and reminders will stop. You can add it again at any time.',
      confirmLabel: 'Delete bin',
      danger: true,
    });
    if (!ok) return;
    setEditing(null);
    remove.mutate(bin);
  };

  const hasActiveBins = bins.some((b) => b.active);

  return (
    <SectionStack>
      <CouncilBinsCard bins={bins} />

      <SettingsSection
        title="Your bins"
        description={councilName ? `Bins marked “From the council” get their dates from ${councilName}. Any others can be added by hand.` : 'Tell Homewick when each bin is collected and it will remind everyone to put it out.'}
        actions={
          isAdult &&
          bins.length > 0 && (
            <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditing('new')}>
              Add bin
            </Button>
          )
        }
      >
        {!isAdult && <ReadOnlyNote>Only adults can change bin days.</ReadOnlyNote>}

        {binsQ.isPending ? (
          <Panel>
            <LoadingBlock label="Loading bins…" />
          </Panel>
        ) : binsQ.isError ? (
          <QueryError error={binsQ.error} onRetry={() => binsQ.refetch()} what="your bins" />
        ) : bins.length === 0 ? (
          <Panel>
            <EmptyState
              icon={<Trash2 size={40} strokeWidth={1.5} />}
              title="No bins set up yet"
              body={
                !isAdult
                  ? 'Once an adult adds your bins, collection days will show here.'
                  : councilAvailable
                    ? 'Set up your council above and your bins appear here by themselves. Or add each bin by hand with the day it goes out — it only takes a minute.'
                    : 'Add each bin by hand with the day it goes out — it only takes a minute.'
              }
              action={
                isAdult && (
                  <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditing('new')}>
                    Add a bin by hand
                  </Button>
                )
              }
            />
          </Panel>
        ) : (
          <Panel flush>
            <ul className="hs-rows">
              {bins.map((bin) => (
                <BinRow key={bin.id} bin={bin} councilName={councilName} next={nextByBin.get(bin.id)} nextLoading={upcomingQ.isPending} today={today} onEdit={isAdult ? () => setEditing(bin) : undefined} />
              ))}
            </ul>
          </Panel>
        )}

        <p className="hs-footnote">
          <BellRing size={16} aria-hidden="true" />
          <span>
            Reminders go out the evening before each collection. Everyone can choose the time, or switch them off, in <Link to="/settings/notifications">Notifications</Link>.
          </span>
        </p>
      </SettingsSection>

      {bins.length > 0 && (
        <SettingsSection title="Next collections" description="What goes out when, with any one-off changes already applied.">
          {upcomingQ.isPending ? (
            <Panel>
              <LoadingBlock label="Working out the next collections…" />
            </Panel>
          ) : upcomingQ.isError ? (
            <QueryError error={upcomingQ.error} onRetry={() => upcomingQ.refetch()} what="upcoming collections" />
          ) : upcoming.length === 0 ? (
            <Panel>
              <p className="muted hs-quiet">{hasActiveBins ? `Nothing is due in the next ${UPCOMING_DAYS} days.` : 'Every bin is paused, so nothing is due.'}</p>
            </Panel>
          ) : (
            <Panel flush>
              <ol className="hs-rows">
                {upcoming.slice(0, PREVIEW_COUNT).map((c) => (
                  <CollectionRow key={c.date} collection={c} today={today} />
                ))}
              </ol>
            </Panel>
          )}
        </SettingsSection>
      )}

      {bins.length > 0 && (
        <SettingsSection
          title="Changes this time"
          description="When a bank holiday pushes a collection to another day — or it's skipped altogether — record it here and the reminder follows."
          actions={
            isAdult && (
              <Button icon={<CalendarCog size={18} />} onClick={() => setChanging(true)} disabled={!hasActiveBins}>
                Change a collection
              </Button>
            )
          }
        >
          <BankHolidayNotice holidays={bankHolidays} upcoming={upcoming} canEdit={isAdult} />
          {overridesQ.isPending ? (
            <Panel>
              <LoadingBlock label="Loading changes…" />
            </Panel>
          ) : overridesQ.isError ? (
            <QueryError error={overridesQ.error} onRetry={() => overridesQ.refetch()} what="one-off changes" />
          ) : overrides.length === 0 ? (
            <Panel>
              <p className="muted hs-quiet">No changes recorded — every bin is on its usual day.</p>
            </Panel>
          ) : (
            <OverrideList overrides={overrides} bins={bins} holidays={bankHolidays} canEdit={isAdult} />
          )}
        </SettingsSection>
      )}

      {editing && <BinModal key={editing === 'new' ? 'new' : editing.id} bin={editing === 'new' ? null : editing} councilName={councilName} onClose={() => setEditing(null)} onDelete={askDelete} />}
      {changing && <OverrideModal bins={bins} overrides={overridesQ.data ?? []} holidays={bankHolidays} onClose={() => setChanging(false)} />}
    </SectionStack>
  );
}

function BinRow({ bin, councilName, next, nextLoading, today, onEdit }: { bin: Bin; councilName: string | null; next: BinCollection | undefined; nextLoading: boolean; today: string; onEdit?: () => void }) {
  // Past the last date the council has published, a council bin's next date is worked out from its own repeat.
  const estimated = Boolean(next && bin.fromCouncil && !next.moved && (!bin.datesUntil || next.date > bin.datesUntil));
  const body = (
    <>
      <BinSwatch color={bin.color} icon={bin.icon} dimmed={!bin.active} />
      <div className="hs-row__main">
        <div className="hs-row__title">
          <span className="hs-row__name">{bin.name}</span>
          {bin.fromCouncil && <span className="hs-badge hs-badge--council">From the council</span>}
          {!bin.active && <span className="hs-badge">Paused</span>}
        </div>
        <Meta>
          {bin.fromCouncil ? (
            <>
              <span>Dates from {councilName ?? 'your council'}</span>
              {bin.rrule && <span>Back-up: {lowerFirst(describeSchedule(bin))}</span>}
            </>
          ) : bin.rrule && bin.datesUntil ? (
            <span>
              Council dates up to {fmtDay(bin.datesUntil)}, then {lowerFirst(describeSchedule(bin))}
            </span>
          ) : bin.rrule ? (
            <span>{describeSchedule(bin)}</span>
          ) : bin.datesUntil ? (
            <span>Dates known up to {fmtDay(bin.datesUntil)}, then nothing — add a repeat to carry on</span>
          ) : (
            <span>No dates — add a repeat</span>
          )}
        </Meta>
        {bin.active && (
          <div className="hs-row__next">
            {next ? (
              <>
                Next: <strong>{fmtDay(next.date)}</strong> <span className="muted">· {relativeDay(next.date, today)}</span>
                {next.moved && <span className="hs-badge hs-badge--accent">Moved</span>}
                {estimated && <span className="hs-badge">Estimated</span>}
              </>
            ) : nextLoading ? (
              <span className="muted">Working out the next collection…</span>
            ) : (
              <span className="muted">Nothing due in the next {UPCOMING_DAYS} days</span>
            )}
          </div>
        )}
        {bin.notes && <p className="hs-row__notes">{bin.notes}</p>}
      </div>
      {onEdit && <ChevronRight className="hs-row__chevron" size={20} aria-hidden="true" />}
    </>
  );
  return (
    <li className={clsx(!bin.active && 'is-paused')}>
      {onEdit ? (
        <button type="button" className="hs-row hs-row--button" onClick={onEdit} aria-label={`Edit ${bin.name}`}>
          {body}
        </button>
      ) : (
        <div className="hs-row">{body}</div>
      )}
    </li>
  );
}

function CollectionRow({ collection, today }: { collection: BinCollection; today: string }) {
  const when = relativeDay(collection.date, today);
  return (
    <li className="hs-row hs-collection">
      <DateBadge date={collection.date} today={today} />
      <div className="hs-row__main">
        <ul className="hs-binlist">
          {collection.bins.map((b) => (
            <li key={b.id}>
              <span className="hs-binlist__lid" style={{ '--bin-color': b.color } as CSSProperties} aria-hidden="true" />
              {b.name}
            </li>
          ))}
        </ul>
        <Meta>
          <span>{capitalise(when)}</span>
          {collection.moved && <span className="hs-meta-accent">Moved from the usual day</span>}
          {collection.estimated && <span>Estimated — the council hasn’t published this date yet</span>}
        </Meta>
      </div>
    </li>
  );
}
