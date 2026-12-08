import { Copy, Link2, RefreshCw, Trash2 } from 'lucide-react';
import type { DiscoverFeedLink } from '@hearth/shared';
import { useAuth } from '../../../lib/auth';
import { Button, Card, LoadingBlock, SectionTitle, confirmDialog, toast } from '../../../ui';
import { QueryError } from '../states';
import { useFeedActions, useFeeds } from './data';

const absolute = (url: string) => (/^https?:\/\//.test(url) ? url : `${window.location.origin}${url}`);

async function copy(url: string) {
  try {
    await navigator.clipboard.writeText(absolute(url));
    toast('Link copied. Paste it into your calendar app as a subscription.', 'success');
  } catch {
    window.prompt('Copy this link', absolute(url));
  }
}

function FeedRow({ feed }: { feed: DiscoverFeedLink }) {
  return (
    <li className="lev-feed">
      <span className="lev-feed__label">{feed.label}</span>
      <code className="lev-feed__url" title={absolute(feed.url)}>
        {absolute(feed.url)}
      </code>
      <Button size="sm" icon={<Copy size={16} />} onClick={() => copy(feed.url)} aria-label={`Copy the ${feed.label} link`}>
        Copy
      </Button>
    </li>
  );
}

/** Calendar subscriptions: the household feed, one per category, and each person's own (revocable) feed. */
export function FeedsPanel() {
  const { isAdult, isAdmin, role } = useAuth();
  const member = role !== null && role !== 'display';
  const feeds = useFeeds(member);
  const actions = useFeedActions();

  if (!member) return null;
  return (
    <section className="lev-section">
      <SectionTitle>Calendar subscriptions</SectionTitle>
      <p className="muted lev-lead">
        Subscribe in Google Calendar, Apple Calendar or Outlook ("Add calendar → From URL") and new, changed and cancelled events follow on their own. These calendars sit apart from the family
        calendar. Keep the links private: anyone with one can read it.
      </p>
      {feeds.isPending ? (
        <LoadingBlock />
      ) : feeds.isError ? (
        <QueryError title="Couldn't load the calendar links" error={feeds.error} onRetry={() => feeds.refetch()} />
      ) : (
        <>
          <Card className="lev-feeds">
            <h3 className="lev-feeds__title">Just for you</h3>
            <p className="muted">Built from your own choices below: your categories, distance and price, plus anything you save. You can switch it off at any time and the old link stops working.</p>
            {feeds.data.personal ? (
              <>
                <ul className="lev-feedlist">
                  <FeedRow feed={feeds.data.personal} />
                </ul>
                <div className="lev-row">
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<RefreshCw size={16} />}
                    loading={actions.createPersonal.isPending}
                    onClick={async () => {
                      if (await confirmDialog({ title: 'Make a new link?', body: 'The old link stops working straight away. Calendars using it will need the new one.', confirmLabel: 'New link' }))
                        actions.createPersonal.mutate();
                    }}
                  >
                    New link
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Trash2 size={16} />}
                    loading={actions.revokePersonal.isPending}
                    onClick={async () => {
                      if (await confirmDialog({ title: 'Switch off your calendar?', body: 'The link stops working straight away.', confirmLabel: 'Switch off', danger: true })) actions.revokePersonal.mutate();
                    }}
                  >
                    Switch off
                  </Button>
                </div>
              </>
            ) : (
              <Button icon={<Link2 size={18} />} loading={actions.createPersonal.isPending} onClick={() => actions.createPersonal.mutate()}>
                Make my calendar link
              </Button>
            )}
          </Card>

          {isAdult && feeds.data.household.length > 0 && (
            <Card className="lev-feeds">
              <h3 className="lev-feeds__title">{feeds.data.household[0].label} (household)</h3>
              <p className="muted">Everything Discover shows for the household's area and categories.</p>
              <ul className="lev-feedlist">
                {feeds.data.household.map((f) => (
                  <FeedRow key={f.key} feed={f} />
                ))}
              </ul>
              {feeds.data.categories.length > 0 && (
                <details className="lev-details">
                  <summary>One calendar per category ({feeds.data.categories.length})</summary>
                  <ul className="lev-feedlist">
                    {feeds.data.categories.map((f) => (
                      <FeedRow key={f.key} feed={f} />
                    ))}
                  </ul>
                </details>
              )}
              {feeds.data.extra.length > 0 && (
                <details className="lev-details">
                  <summary>Offers and tickets ({feeds.data.extra.length})</summary>
                  <ul className="lev-feedlist">
                    {feeds.data.extra.map((f) => (
                      <FeedRow key={f.key} feed={f} />
                    ))}
                  </ul>
                </details>
              )}
              {isAdmin && (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<RefreshCw size={16} />}
                  loading={actions.rotateHousehold.isPending}
                  onClick={async () => {
                    if (
                      await confirmDialog({
                        title: 'Replace the household links?',
                        body: 'Every household and category link above stops working straight away. Anyone subscribed will need a new link. Personal links are not affected.',
                        confirmLabel: 'Replace links',
                        danger: true,
                      })
                    )
                      actions.rotateHousehold.mutate();
                  }}
                >
                  Replace household links
                </Button>
              )}
            </Card>
          )}
        </>
      )}
    </section>
  );
}
