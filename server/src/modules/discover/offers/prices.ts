/**
 * Standard prices for the genuine-saving check. A saving is checked against a price the family entered or imported.
 * Homewick no longer reads any attraction's own page; a price an earlier version read ("live:…") counts for a
 * confirmed saving for two weeks, as it always did, and is then only a guide.
 */

/** How long a live price counts as current for a confirmed saving. */
export const LIVE_PRICE_MAX_AGE_DAYS = 14;

export const isLiveOrigin = (origin: string) => origin.startsWith('live:');
