/** Query keys: the first element is the `notifications` topic, so realtime updates refresh them. */
export const notificationKeys = {
  unread: ['notifications', 'unread-count'] as const,
  feed: ['notifications', 'feed'] as const,
  prefs: ['notifications', 'prefs'] as const,
  /** This device's push state (permission + subscription). */
  device: ['notifications', 'device'] as const,
};
