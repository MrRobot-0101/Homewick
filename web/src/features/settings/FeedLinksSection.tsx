/**
 * Settings → Private calendar links (admins, every plan): every secret calendar address the household has, and the
 * controls to replace or switch each one off. The addresses work without signing in, so they are credentials: only
 * admins see them, and a leaked one must be revocable whatever the subscription (the server enforces both).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { Copy, Link2, RotateCcw, Trash2 } from 'lucide-react';
import type { DiscoverFeedLinksView } from '@hearth/shared';
import { api, apiRequest } from '../../lib/api';
import { Button, LoadingBlock, toast, toastError } from '../../ui';
import { withParentPin } from '../auth/ParentPin';
import { CalendarExport } from './home/CalendarExport';
import { Callout, Panel, QueryError, SectionStack } from './home/parts';
import { copyText } from './home/util';
import { SettingsSection } from './SettingsSection';

const LINKS_KEY = ['discover', 'feed-links'] as const;
const absolute = (url: string) => (/^https?:\/\//.test(url) ? url : `${window.location.origin}${url}`);
const since = (iso: string | null) => (iso ? `since ${format(new Date(iso), 'd MMMM yyyy')}` : '');

async function copy(url: string) {
  if (await copyText(absolute(url))) toast('Link copied. Keep it private.', 'success');
  else toast("Couldn't copy — press and hold the link to copy it instead", 'error');
}

export function FeedLinksSection() {
  return (
    <SectionStack>
      <Callout tone="warning" title="These links are keys">
        Each one lets a calendar app read part of the family's calendar without signing in. Only admins can see them here. If one is shared by mistake, replace it or switch it off: the old address
        stops working at once. This works on every plan.
      </Callout>
      <CalendarExport />
      <DiscoverLinks />
    </SectionStack>
  );
}

function DiscoverLinks() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: LINKS_KEY, queryFn: () => api.get<DiscoverFeedLinksView>('/api/discover/feeds/links'), staleTime: 60_000 });
  const done = (ok: unknown, message: string) => {
    if (!ok) return;
    toast(message, 'success');
    void qc.invalidateQueries({ queryKey: ['discover'] });
  };

  const replaceHousehold = useMutation({
    mutationFn: (turnOn: boolean) =>
      withParentPin(
        turnOn
          ? { title: 'Make household links?', body: 'New links for the household’s Discover calendars. Keep them private.', confirmLabel: 'Make links' }
          : { title: 'Replace the household links?', body: 'Every household and category link stops working straight away. Anyone subscribed will need the new link.', confirmLabel: 'Replace', danger: true },
        (parentPin) => api.post('/api/discover/feeds/household/rotate', { parentPin }),
      ),
    onSuccess: (r) => done(r, 'New household links ready — the old ones no longer work'),
    onError: toastError,
  });
  const offHousehold = useMutation({
    mutationFn: () =>
      withParentPin(
        { title: 'Switch the household links off?', body: 'Every household and category link stops working straight away.', confirmLabel: 'Switch off', danger: true },
        (parentPin) => apiRequest('DELETE', '/api/discover/feeds/household', { parentPin }),
      ),
    onSuccess: (r) => done(r, 'Household links switched off'),
    onError: toastError,
  });
  const replaceMine = useMutation({
    mutationFn: () =>
      withParentPin(
        { title: 'Replace your link?', body: 'Your current link stops working straight away. Calendars using it will need the new one.', confirmLabel: 'Replace', danger: true },
        (parentPin) => api.post('/api/discover/feeds/personal', { parentPin }),
      ),
    onSuccess: (r) => done(r, 'New link ready — the old one no longer works'),
    onError: toastError,
  });
  const offPersonal = useMutation({
    mutationFn: ({ memberId, name, mine }: { memberId: string; name: string; mine: boolean }) =>
      withParentPin(
        { title: mine ? 'Switch your link off?' : `Switch off ${name}’s link?`, body: 'It stops working straight away.', confirmLabel: 'Switch off', danger: true },
        (parentPin) => (mine ? apiRequest('DELETE', '/api/discover/feeds/personal', { parentPin }) : apiRequest('DELETE', `/api/discover/feeds/personal/${encodeURIComponent(memberId)}`, { parentPin })),
      ),
    onSuccess: (r) => done(r, 'Link switched off'),
    onError: toastError,
  });

  const v = q.data;
  return (
    <SettingsSection title="Discover calendar links" description="Calendars of local events and offers from Discover, for calendar apps to subscribe to.">
      {q.isPending ? (
        <Panel>
          <LoadingBlock label="Fetching the Discover links…" />
        </Panel>
      ) : q.isError || !v ? (
        <QueryError error={q.error} onRetry={() => q.refetch()} what="the Discover links" />
      ) : (
        <Panel>
          <h3 className="set-subhead">Household links</h3>
          {v.household.on ? (
            <>
              <p className="muted">
                {v.household.links.length} links (all local events, one per category, and offers) {since(v.household.createdAt)}.
              </p>
              <div className="set-inline">
                {v.household.links[0] && (
                  <Button size="sm" icon={<Copy size={16} />} onClick={() => copy(v.household.links[0]!.url)}>
                    Copy the main link
                  </Button>
                )}
                <Button size="sm" variant="ghost" icon={<RotateCcw size={16} />} loading={replaceHousehold.isPending} onClick={() => replaceHousehold.mutate(false)}>
                  Replace household links
                </Button>
                <Button size="sm" variant="ghost" icon={<Trash2 size={16} />} loading={offHousehold.isPending} onClick={() => offHousehold.mutate()}>
                  Switch off household links
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="muted">None: no household Discover link works.</p>
              {v.canCreate ? (
                <Button size="sm" icon={<Link2 size={16} />} loading={replaceHousehold.isPending} onClick={() => replaceHousehold.mutate(true)}>
                  Make household links
                </Button>
              ) : (
                <p className="muted">Making new Discover links is part of Homewick Plus.</p>
              )}
            </>
          )}

          <h3 className="set-subhead">Personal links</h3>
          {v.personal.length === 0 ? (
            <p className="muted">Nobody has a personal Discover link.</p>
          ) : (
            <ul className="set-rows">
              {v.personal.map((p) => (
                <li key={p.memberId} className="set-row">
                  <div className="set-row__main">
                    <div className="set-row__title">
                      <span>{p.mine ? 'Yours' : p.name}</span>
                    </div>
                    <div className="set-row__meta">
                      <span className="set-meta">Personal Discover calendar {since(p.createdAt)}</span>
                    </div>
                  </div>
                  <div className="set-row__actions">
                    {p.mine && p.url && (
                      <>
                        <Button size="sm" icon={<Copy size={16} />} onClick={() => copy(p.url!)}>
                          Copy
                        </Button>
                        <Button size="sm" variant="ghost" icon={<RotateCcw size={16} />} loading={replaceMine.isPending} onClick={() => replaceMine.mutate()}>
                          Replace
                        </Button>
                      </>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<Trash2 size={16} />}
                      aria-label={p.mine ? 'Switch off your personal link' : `Switch off ${p.name}’s personal link`}
                      loading={offPersonal.isPending && offPersonal.variables?.memberId === p.memberId}
                      onClick={() => offPersonal.mutate(p)}
                    >
                      Switch off
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      )}
    </SettingsSection>
  );
}
