/**
 * The product's visible name and brand wording, in one place for the server and the web app.
 *
 * Display text only. Some technical identifiers keep the old "hearth" spelling for good, so installs,
 * sessions, calendar subscriptions and paired devices carry on unchanged: the `hearth_session` and
 * `hearth_device` cookies, ICS UIDs (`…@hearth`), PRODID and `hearth.ics`, the health check's name,
 * `@hearth/*` packages, request headers and the web app's storage keys. Settings, files and Docker
 * defaults use Homewick names, and still accept the older ones: `HEARTH_*` variables (core/env.ts),
 * `hearth.db` (copied to homewick.db, core/datafile.ts) and `hearth-backup-*` backups. The Android app
 * (0.6 on) uses Homewick names throughout, with the app id `app.homewick`.
 */
export const PRODUCT = {
  name: 'Homewick',
  vendor: 'RalphTech',
  byline: 'by RalphTech',
  fullName: 'Homewick by RalphTech',
  tagline: 'Your home. Your life. Your way.',
  domain: 'homewick.app',
  url: 'https://homewick.app',
} as const;

/**
 * Example text for address, town and postcode fields, the same on every install. Deliberately
 * neutral: no real town, street or postcode is ever shown as an example. "AB1" has not been a
 * postcode district since Aberdeen's codes were reorganised (they run AB10 to AB16 and up).
 */
export const PLACEHOLDERS = {
  town: 'e.g. your town',
  postcode: 'e.g. AB1 2CD',
  townOrPostcode: 'e.g. your town, or AB1 2CD',
  address: 'e.g. 12 Acorn Road\nYour town\nAB1 2CD',
  council: 'e.g. your local council',
} as const;
