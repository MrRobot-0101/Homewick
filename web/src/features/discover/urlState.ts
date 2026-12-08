import { useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';

/**
 * Discover keeps its tab and filters in the query string so a view can be
 * shared, bookmarked and survives a refresh. `null` removes a parameter.
 */
export function useUrlState() {
  const [params, setParams] = useSearchParams();
  const update = useCallback(
    (patch: Record<string, string | null>, options: { push?: boolean } = {}) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [key, value] of Object.entries(patch)) {
            if (value === null || value === '') next.delete(key);
            else next.set(key, value);
          }
          return next;
        },
        { replace: !options.push },
      );
    },
    [setParams],
  );
  return [params, update] as const;
}

/** Narrow a raw query-string value to one of the allowed options. */
export function oneOf<T extends string>(value: string | null, allowed: readonly T[], fallback: T): T {
  return value !== null && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}
