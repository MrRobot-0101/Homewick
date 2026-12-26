import { QueryClient } from '@tanstack/react-query';
import { ApiRequestError } from './api';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: true,
      // Reads are asked for with or without a connection: the service worker may hold a copy, and where it does not the
      // read fails like any other.
      networkMode: 'always',
      // Off by default with the line above: pages still catch up when the connection returns.
      refetchOnReconnect: true,
      retry: (count, err) => !(err instanceof ApiRequestError && err.status >= 400 && err.status < 500) && count < 2,
    },
    // Changes are never parked silently in memory while offline: the everyday ones go to the outbox
    // (lib/outbox), which keeps them safely; everything else fails at once with "This needs a connection".
    mutations: { networkMode: 'always' },
  },
});
