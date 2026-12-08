import { CloudOff } from 'lucide-react';
import { Button, EmptyState } from '../../ui';

/** Shared error state for the chores views. */
export function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <EmptyState
      icon={<CloudOff size={40} aria-hidden="true" />}
      title="Couldn't load the chores"
      body={error instanceof Error ? error.message : 'Something went wrong.'}
      action={<Button onClick={onRetry}>Try again</Button>}
    />
  );
}
