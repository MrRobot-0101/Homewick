import { ApiRequestError } from './api';

/** The answer when one network has asked for too many new devices to be approved in the hour (429 too_many_devices). */
export const DEVICE_LIMIT_CODE = 'too_many_devices';

const START = 'Too many new devices have asked for approval from this network in the last hour.';

/** A wait in seconds as people say it: "about a minute", "about 20 minutes", "about an hour". */
export function roundedWait(seconds: number): string {
  if (seconds <= 90) return 'about a minute';
  const minutes = Math.round(seconds / 60);
  if (minutes >= 55) return 'about an hour';
  return `about ${minutes > 10 ? Math.round(minutes / 5) * 5 : minutes} minutes`;
}

/** The calm message for that answer, or null for any other error. */
export function deviceLimitMessage(err: unknown): string | null {
  if (!(err instanceof ApiRequestError) || err.code !== DEVICE_LIMIT_CODE) return null;
  const wait = (err.data as { retryAfterSeconds?: unknown } | undefined)?.retryAfterSeconds;
  return typeof wait === 'number' && wait > 0 ? `${START} Wait ${roundedWait(wait)}, then try again.` : `${START} Wait a little, then try again.`;
}
