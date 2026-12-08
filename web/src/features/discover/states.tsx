import { CloudOff, RotateCw } from 'lucide-react';
import { Button, EmptyState } from '../../ui';

/** Shared error state for a failed Discover query. */
export function QueryError({ title, error, onRetry, retrying }: { title: string; error: unknown; onRetry: () => void; retrying?: boolean }) {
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
