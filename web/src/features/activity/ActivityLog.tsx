import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, History, Monitor, Settings, UserX } from 'lucide-react';
import type { ActivityEntry, Member } from '@hearth/shared';
import { useMembers } from '../../lib/hooks';
import { useAreas } from '../../shell/areas';
import { Avatar, Button, EmptyState, LoadingBlock, Select } from '../../ui';
import { areaInfo } from '../search/areaInfo';
import { useActivity, whenAgo } from './api';
import { RetentionOptions } from './RetentionOptions';
import './activity.css';

/** Settings → Activity: "Kate marked Boiler service done · 2 hours ago", newest first, with filters. */
export function ActivityLog() {
  const members = useMembers();
  const { all: areas } = useAreas();
  const [module, setModule] = useState<string | null>(null);
  const [memberId, setMemberId] = useState<string | null>(null);
  const q = useActivity({ module, memberId });
  const entries = useMemo(() => q.data?.pages.flatMap((p) => p.entries) ?? [], [q.data]);
  const byId = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);
  const filtered = Boolean(module || memberId);

  const areaOptions = useMemo(
    () => areas.filter((a) => a.to !== '/' && a.to !== '/settings' && a.to !== '/assistant').map((a) => ({ value: a.module ?? a.to.slice(1), label: a.label })),
    [areas],
  );

  return (
    <div className="act">
      <div className="act-filters">
        <label className="act-filter">
          <span className="sr-only">Area</span>
          <Select value={module ?? ''} onChange={(e) => setModule(e.target.value || null)} aria-label="Area">
            <option value="">All areas</option>
            {areaOptions.map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </Select>
        </label>
        <label className="act-filter">
          <span className="sr-only">Person</span>
          <Select value={memberId ?? ''} onChange={(e) => setMemberId(e.target.value || null)} aria-label="Person">
            <option value="">Everyone</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </Select>
        </label>
      </div>

      {q.isLoading ? (
        <LoadingBlock label="Loading activity…" />
      ) : q.isError ? (
        <EmptyState
          icon={<History size={28} />}
          title="Couldn’t load the activity"
          body={q.error instanceof Error ? q.error.message : 'Something went wrong'}
          action={<Button onClick={() => q.refetch()}>Try again</Button>}
        />
      ) : entries.length === 0 ? (
        <EmptyState
          icon={<History size={28} />}
          title={filtered ? 'Nothing matches' : 'Nothing has happened yet'}
          body={filtered ? 'Try another area or person.' : 'When someone adds, changes or deletes something, it shows up here.'}
          action={filtered ? <Button onClick={() => (setModule(null), setMemberId(null))}>Show everything</Button> : undefined}
        />
      ) : (
        <ul className="act-list">
          {entries.map((e) => (
            <ActivityRow key={e.id} entry={e} member={e.memberId ? byId.get(e.memberId) : undefined} />
          ))}
        </ul>
      )}

      {q.hasNextPage && (
        <Button block loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
          Show older
        </Button>
      )}

      <RetentionOptions field="activityDays" />
    </div>
  );
}

function Who({ entry, member }: { entry: ActivityEntry; member: Member | undefined }) {
  if (member) return <Avatar member={member} size={36} />;
  if (entry.formerMember) {
    return (
      <span className="act-who" title="Former member">
        <UserX size={18} aria-label="Former member" />
      </span>
    );
  }
  return (
    <span className="act-who" aria-hidden>
      {entry.viaDisplay ? <Monitor size={18} /> : <Settings size={18} />}
    </span>
  );
}

function ActivityRow({ entry, member }: { entry: ActivityEntry; member: Member | undefined }) {
  const area = areaInfo(entry.module);
  const body = (
    <>
      <Who entry={entry} member={member} />
      <div className="act-row__text">
        <p className="act-row__summary">{entry.summary}</p>
        {entry.changes.length > 0 && (
          <ul className="act-changes">
            {entry.changes.slice(0, 4).map((c, i) => (
              <li key={i}>
                <span className="act-changes__field">{c.field}</span>{' '}
                {c.from !== null && <span className="act-changes__from">{c.from}</span>}
                {c.from !== null && c.to !== null && <ArrowRight size={12} className="act-changes__arrow" aria-label="to" />}
                {c.to !== null ? <span className="act-changes__to">{c.to}</span> : <span className="act-changes__gone">removed</span>}
              </li>
            ))}
          </ul>
        )}
        <p className="act-row__meta">
          <area.icon size={13} aria-hidden /> {area.label} · <time dateTime={entry.at} title={new Date(entry.at).toLocaleString('en-GB')}>{whenAgo(entry.at)}</time>
          {entry.formerMember ? ' · by a former member' : ''}
          {entry.viaDisplay && member ? ' · on the wall display' : ''}
        </p>
      </div>
    </>
  );
  return <li className="act-row">{entry.url ? <Link to={entry.url} className="act-row__inner act-row__inner--link">{body}</Link> : <div className="act-row__inner">{body}</div>}</li>;
}

export default ActivityLog;
