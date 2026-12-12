import { CloudOff, RotateCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { isPlusRequired, PlusNotice } from '../../lib/licence';
import { Button, EmptyState } from '../../ui';

/** On Free: local listings, offers and deals are Plus. Says so plainly (never "couldn't load"), and where the free ideas are. */
export function DiscoverPlusLock() {
  return (
    <div className="dsc-pluslock">
      <PlusNotice feature="discover.localIntegrations" />
      <p className="muted">
        Ideas for days out, from the weather and the family calendar, are free: <Link to="/discover/days-out?view=ideas">see Days Out → Ideas</Link>.
      </p>
    </div>
  );
}

/** Shared error state for a failed Discover query. */
export function QueryError({ title, error, onRetry, retrying }: { title: string; error: unknown; onRetry: () => void; retrying?: boolean }) {
  // Refused because it needs Plus: a lock, not an outage with a "Try again" that can never work.
  if (isPlusRequired(error)) return <DiscoverPlusLock />;
  return (
    <EmptyState
      icon={<CloudOff size={40} strokeWidth={1.5} />}
      title={title}
      body={error instanceof Error ? error.message : 'Something went wrong.'}
      action={
        <Button onClick={onRetry} loading={retrying} icon={<RotateCw size={18} />}>
          Try again
        </Button>
      }
    />
  );
}
