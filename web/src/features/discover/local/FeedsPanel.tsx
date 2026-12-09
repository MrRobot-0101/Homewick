import { Copy, Link2, RefreshCw, Trash2 } from 'lucide-react';
import type { DiscoverFeedLink } from '@hearth/shared';
import { useAuth } from '../../../lib/auth';
import { Button, Card, LoadingBlock, SectionTitle, toast } from '../../../ui';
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
  const { isAdmin, role } = useAuth();
  const member = role !== null && role !== 'display';
  // Feed addresses are credentials: only admins see or manage them (the server refuses everyone else).
  const feeds = useFeeds(isAdmin);
  const actions = useFeedActions();

  if (!member) return null;
  if (!isAdmin) {
    return (
      <section className="lev-section">
        <SectionTitle>Calendar subscriptions</SectionTitle>
        <p className="muted lev-lead">Discover's calendar links are private, so a family admin looks after them. Ask an admin if you'd like Discover's events in your calendar app.</p>
      </section>
    );
  }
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
                    onClick={() => actions.createPersonal.mutate()}
                  >
                    New link
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Trash2 size={16} />}
                    loading={actions.revokePersonal.isPending}
                    onClick={() => actions.revokePersonal.mutate()}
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

          {feeds.data.householdOff && (
            <Card className="lev-feeds">
              <h3 className="lev-feeds__title">Household links</h3>
              <p className="muted">Switched off: the old links no longer work. Make new ones to share them again.</p>
              <Button size="sm" icon={<Link2 size={16} />} loading={actions.rotateHousehold.isPending} onClick={() => actions.rotateHousehold.mutate()}>
                Make new household links
              </Button>
            </Card>
          )}

          {feeds.data.household.length > 0 && (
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
              <div className="lev-row">
                <Button size="sm" variant="ghost" icon={<RefreshCw size={16} />} loading={actions.rotateHousehold.isPending} onClick={() => actions.rotateHousehold.mutate()}>
                  Replace household links
                </Button>
                <Button size="sm" variant="ghost" icon={<Trash2 size={16} />} loading={actions.revokeHousehold.isPending} onClick={() => actions.revokeHousehold.mutate()}>
                  Switch off
                </Button>
              </div>
            </Card>
          )}
        </>
      )}
    </section>
  );
}
