import type { Config } from './config.js';

/**
 * Which outside connections this Homewick can offer: all of them on a server of your own; on Homewick Cloud, only those
 * it supports. This is about offering something new: what a household has already connected is always shown.
 */
export type OutsideConnection = 'google-calendar' | 'home-assistant' | 'calendar-links' | 'feeds' | 'recipe-sites' | 'energy-prices';

export const hostReaches = (config: Pick<Config, 'cloud' | 'cloudConnections'>, what: OutsideConnection): boolean =>
  !config.cloud || (config.cloudConnections ?? []).includes(what);
