import type { FastifyInstance } from 'fastify';
import type { DiscoverSourceKind, DiscoverSourceStatus, IsoDate } from '@homewick/shared';
import { SECRET_MASK } from '../../../core/settings.js';
import { addDays, localDate, nowIso, zonedToUtc } from '../../../core/util.js';
import { HttpStatusError, safeRequest, UnsafeUrlError } from '../safeFetch.js';
import { providerForSource } from '../../../core/providers/registry.js';

/** A provider was switched off or lost its licence while a run was under way: stop before the next request. */
export class ProviderNotPermittedError extends Error {
  constructor(label: string) {
    super(`${label} is not licensed to run on this server.`);
  }
}
import { SourceStateStore, type SourceStateRow } from './state.js';
import {
  SourceError,
  SYNC_INTERVAL_MINUTES,
  WINDOW_MONTHS,
  type Ingest,
  type IngestResult,
  type SourceAdapter,
  type SourceContext,
  type SourceFetch,
  type SourceResponse,
} from './types.js';

/**
 * Runs Discover sources (see `types.ts` for the adapter contract): decides who is due, builds the context,
 * counts calls, hands results to the kind's ingest, records state and health, and backs off on failure.
 */

const MINUTE = 60_000;
/** The job wakes this often and runs whichever sources are due. */
export const TICK_MINUTES = 15;
const BACKOFF_BASE_MINUTES = 15;
const RATE_LIMIT_BACKOFF_MINUTES = 6 * 60;
/** The longest a source is left alone after a failure, whatever its answer asks. */
const MAX_BACKOFF_MINUTES = 24 * 60;
const DEFAULT_MAX_BYTES = 3 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_GAP_MS = 1_000;
/** An admin's "Sync now" may not run a source more often than this, whatever its own minimum. */
const MANUAL_MIN_MINUTES = 5;

export interface HomeContext {
  home: SourceContext['home'];
  radiusKm: number;
  areas: string[];
}

export interface RunnerOptions {
  adapters: () => SourceAdapter[];
  /** Household Discover home, radius and areas (from the Discover prefs). */
  homeContext: () => HomeContext;
  /** Injectable for tests; production uses `safeRequest`. */
  request?: typeof safeRequest;
  /** Injectable for tests (no real waiting between requests). */
  sleep?: (ms: number) => Promise<void>;
}

export type RunTrigger = 'schedule' | 'manual' | 'start';

export interface RunOutcome {
  sourceId: string;
  ok: boolean;
  skipped?: 'disabled' | 'no-key' | 'not-due' | 'running' | 'quota' | 'too-soon' | 'not-licensed';
  error?: string;
  result?: IngestResult;
}

const errorText = (err: unknown): string => {
  if (err instanceof HttpStatusError) {
    if (err.status === 401 || err.status === 403) return `The source refused the request (HTTP ${err.status}). Check the API key or whether access is still allowed.`;
    if (err.status === 429) return 'The source asked us to slow down (HTTP 429). Homewick will wait before trying again.';
    if (err.status === 404) return 'The page or API address was not found (HTTP 404). The source may have moved.';
    return `The source answered with HTTP ${err.status}.`;
  }
  if (err instanceof UnsafeUrlError) return `Refused an unsafe address: ${err.message}`;
  const msg = err instanceof Error ? err.message : String(err);
  // Never echo anything that looks like a URL with a query string (it might hold a key).
  return msg.replace(/https?:\/\/\S+/g, (u) => u.split('?')[0]).slice(0, 300);
};

export function maskSecret(value: string): string {
  return value ? `${SECRET_MASK}${value.length >= 12 ? value.slice(-4) : ''}` : '';
}

export function createSourceRunner(app: FastifyInstance, opts: RunnerOptions) {
  const state = new SourceStateStore(app.db);
  const ingests = new Map<DiscoverSourceKind, Ingest>();
  const storedCounters = new Map<DiscoverSourceKind, (sourceId: string) => number>();
  const removers = new Map<DiscoverSourceKind, (sourceId: string, keep: (sourceEventId: string) => boolean) => void>();
  const running = new Set<string>();
  const request = opts.request ?? safeRequest;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let queue: Promise<unknown> = Promise.resolve();

  const tz = () => app.settings.get().timezone || 'Europe/London';
  const today = () => localDate(tz());

  function adapter(id: string): SourceAdapter | undefined {
    return opts.adapters().find((a) => a.id === id);
  }

  function keyFor(a: SourceAdapter, row: SourceStateRow): string | null {
    if (!a.needsKey) return null;
    const fromSettings = (app.settings.get().integrations as unknown as Record<string, unknown>)[a.needsKey.setting];
    if (typeof fromSettings === 'string' && fromSettings.trim()) return fromSettings.trim();
    return row.secret.trim() || null;
  }

  /** Keys that live in settings.integrations are edited in Settings, not here. */
  const keyInSettings = (a: SourceAdapter): boolean => Boolean(a.needsKey && a.needsKey.setting in app.settings.get().integrations);

  const isEnabled = (a: SourceAdapter, row: SourceStateRow): boolean => row.enabled ?? a.enabledByDefault;
  /** Switched on, and with the key or addresses it needs. */
  const isReady = (a: SourceAdapter, row: SourceStateRow): boolean =>
    isEnabled(a, row) && (!a.needsKey || Boolean(keyFor(a, row))) && (!a.configSpec?.required || row.config.length > 0);
  const intervalMinutes = (a: SourceAdapter): number => Math.max(SYNC_INTERVAL_MINUTES, a.minIntervalMinutes);

  function windowNow(now: Date): SourceContext['window'] {
    const from = localDate(tz(), now);
    const [y, m, d] = from.split('-').map(Number);
    const end = new Date(Date.UTC(y, m - 1 + WINDOW_MONTHS, d));
    const to: IsoDate = end.toISOString().slice(0, 10);
    return { from, to, fromUtc: zonedToUtc(tz(), from, '00:00'), toUtc: zonedToUtc(tz(), addDays(to, 1), '00:00') };
  }

  function health(a: SourceAdapter, row: SourceStateRow, s: { ok: boolean; message: string | null }) {
    app.services.health?.report(`discover-${a.id}`, {
      label: `Discover: ${a.label}`,
      status: s.ok ? 'ok' : row.consecutiveFailures >= 3 ? 'error' : 'warning',
      ok: s.ok,
      message: s.message,
      verified: a.verified,
      detail: { itemsFound: row.itemsFound, callsToday: row.callsDay === today() ? row.callsToday : 0, failures: row.consecutiveFailures },
    });
  }

  function makeFetch(a: SourceAdapter, counter: { calls: number }): SourceFetch {
    let last = 0;
    const gap = a.minRequestGapMs ?? DEFAULT_GAP_MS;
    // A licensed source reaches only its own provider's hosts (household-supplied feeds have no fixed host).
    const hosts = providerForSource(a.id)?.hosts ?? [];
    return async (url, o = {}): Promise<SourceResponse> => {
      if (!app.providers.sourcePermitted(a.id)) throw new ProviderNotPermittedError(a.label);
      if (hosts.length) {
        let host = '';
        try {
          host = new URL(url).hostname.toLowerCase();
        } catch {
          /* refused below */
        }
        if (!hosts.includes(host)) throw new UnsafeUrlError(`${a.label} may only reach ${hosts.join(', ')}`);
      }
      const wait = last + gap - Date.now();
      if (last && wait > 0) await sleep(wait);
      last = Date.now();
      counter.calls += 1;
      const headers: Record<string, string> = { ...(o.headers ?? {}) };
      if (o.etag) headers['if-none-match'] = o.etag;
      if (o.lastModified) headers['if-modified-since'] = o.lastModified;
      try {
        return await request(url, {
          accept: o.accept ?? 'application/json, text/html;q=0.9, */*;q=0.8',
          headers,
          userAgent: app.providers.userAgent(),
          maxBytes: o.maxBytes ?? DEFAULT_MAX_BYTES,
          timeoutMs: o.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        });
      } finally {
        last = Date.now();
      }
    };
  }

  /** Takes away what came from addresses that are no longer listed. */
  function removeUnlisted(a: SourceAdapter): void {
    if (a.stillListed) removers.get(a.kind)?.(a.id, a.stillListed(state.get(a.id).config));
  }

  async function runOne(a: SourceAdapter, trigger: RunTrigger): Promise<RunOutcome> {
    const row = state.get(a.id);
    // Licence first: a provider that is not active here makes no request at all, whatever its switch says.
    if (!app.providers.sourcePermitted(a.id)) {
      return { sourceId: a.id, ok: false, skipped: 'not-licensed' };
    }
    if (!isEnabled(a, row)) return { sourceId: a.id, ok: false, skipped: 'disabled' };
    const key = keyFor(a, row);
    if (a.needsKey && !key) return { sourceId: a.id, ok: false, skipped: 'no-key' };
    if (a.configSpec?.required && !row.config.length) {
      removeUnlisted(a);
      return { sourceId: a.id, ok: false, skipped: 'no-key' };
    }
    if (running.has(a.id)) return { sourceId: a.id, ok: false, skipped: 'running' };
    const now = new Date();
    // A manual sync, a retry after a failure (its back-off already decided when) or a run cut short by a
    // restart may go sooner than the source's interval; a few minutes apart at least, whatever happens.
    // Not so for a source on the server operator's own account: "Sync now" keeps its interval and back-off.
    const manual = trigger === 'manual';
    if (manual && a.operator && row.backoffUntil && new Date(row.backoffUntil).getTime() > now.getTime()) {
      return { sourceId: a.id, ok: false, skipped: 'too-soon' };
    }
    const retrying = (manual && !a.operator) || row.consecutiveFailures > 0 || wasInterrupted(row);
    const minGap = Math.max(retrying ? MANUAL_MIN_MINUTES : a.minIntervalMinutes, MANUAL_MIN_MINUTES) * MINUTE;
    if (row.lastAttemptAt && now.getTime() - new Date(row.lastAttemptAt).getTime() < minGap) {
      return { sourceId: a.id, ok: false, skipped: 'too-soon' };
    }
    if (a.dailyCallLimit && state.callsToday(a.id, today()) >= a.dailyCallLimit * 0.9) {
      return { sourceId: a.id, ok: false, skipped: 'quota' };
    }

    running.add(a.id);
    const counter = { calls: 0 };
    const startedAt = nowIso();
    state.recordAttempt(a.id, startedAt);
    const window = windowNow(now);
    let home: HomeContext;
    try {
      home = opts.homeContext();
    } catch (err) {
      running.delete(a.id);
      throw err;
    }
    const ctx: SourceContext = {
      fetch: makeFetch(a, counter),
      home: home.home,
      radiusKm: home.radiusKm,
      areas: home.areas,
      timezone: tz(),
      window,
      cursor: row.cursor,
      key: a.operator ? (a.operator(app.config.providers).key ?? null) : key,
      config: a.operator ? (a.operator(app.config.providers).lines ?? []) : row.config,
      now,
      log: (message, detail) => app.log.info({ source: a.id, ...detail }, `discover: ${message}`),
    };
    try {
      const res = await a.fetch(ctx);
      const calls = res.apiCalls ?? counter.calls;
      state.addCalls(a.id, today(), calls);
      const ingest = ingests.get(a.kind);
      // Before, so that a removed address is not counted as listings gone missing; after, in case one was removed meanwhile.
      removeUnlisted(a);
      const result: IngestResult = ingest
        ? await ingest(res.notModified ? [] : res.items, {
            sourceId: a.id,
            label: a.label,
            priority: a.priority ?? 0,
            complete: Boolean(res.complete) && !res.notModified,
            notModified: Boolean(res.notModified),
            at: now,
            window,
            area: res.area,
          })
        : { found: res.items.length, added: 0, updated: 0, unchanged: 0, cancelled: 0, duplicatesRemoved: 0 };
      removeUnlisted(a);
      const finishedAt = nowIso();
      const nextRunAt = new Date(Date.now() + intervalMinutes(a) * MINUTE).toISOString();
      state.recordSuccess(a.id, {
        at: finishedAt,
        nextRunAt,
        cursor: res.cursor,
        itemsFound: res.notModified ? null : res.items.length,
        duplicates: result.duplicatesRemoved,
        note: res.note ?? null,
      });
      state.addRun(a.id, {
        startedAt,
        finishedAt,
        ok: true,
        trigger,
        apiCalls: calls,
        items: res.items.length,
        added: result.added,
        updated: result.updated,
        cancelled: result.cancelled,
        duplicatesRemoved: result.duplicatesRemoved,
        notModified: Boolean(res.notModified),
        error: null,
      });
      const after = state.get(a.id);
      health(a, after, {
        ok: true,
        message: res.notModified ? 'Up to date (nothing changed since the last check)' : `${res.items.length} found${res.note ? `. ${res.note}` : ''}`,
      });
      return { sourceId: a.id, ok: true, result };
    } catch (err) {
      state.addCalls(a.id, today(), counter.calls);
      const message = errorText(err);
      const failures = state.get(a.id).consecutiveFailures + 1;
      let waitMinutes = Math.min(intervalMinutes(a), BACKOFF_BASE_MINUTES * 2 ** (failures - 1));
      if (err instanceof HttpStatusError && err.status === 429) {
        const ra = Number(err.retryAfter);
        waitMinutes = Number.isFinite(ra) && ra > 0 ? Math.max(ra / 60, BACKOFF_BASE_MINUTES) : RATE_LIMIT_BACKOFF_MINUTES;
      }
      if (err instanceof SourceError && err.retryAfterMinutes) waitMinutes = Math.max(waitMinutes, err.retryAfterMinutes);
      const backoffUntil = new Date(Date.now() + Math.min(waitMinutes, MAX_BACKOFF_MINUTES) * MINUTE).toISOString();
      state.recordFailure(a.id, { at: nowIso(), error: message, backoffUntil });
      state.addRun(a.id, {
        startedAt,
        finishedAt: nowIso(),
        ok: false,
        trigger,
        apiCalls: counter.calls,
        items: 0,
        added: 0,
        updated: 0,
        cancelled: 0,
        duplicatesRemoved: 0,
        notModified: false,
        error: message,
      });
      app.log.warn({ source: a.id, reason: message }, 'discover: source failed');
      health(a, state.get(a.id), { ok: false, message });
      return { sourceId: a.id, ok: false, error: message };
    } finally {
      running.delete(a.id);
    }
  }

  /** The last attempt neither succeeded nor failed: the server stopped mid-run. */
  function wasInterrupted(row: SourceStateRow): boolean {
    return Boolean(row.lastAttemptAt) && row.lastAttemptAt! > (row.lastSuccessAt ?? '') && row.lastAttemptAt! > (row.lastErrorAt ?? '');
  }

  /** One source in its turn. A fault in one does not stop the ones after it. */
  const runNext = (a: SourceAdapter, trigger: RunTrigger): Promise<RunOutcome> =>
    enqueue(() => runOne(a, trigger)).catch((err: unknown) => {
      app.log.warn({ source: a.id, reason: errorText(err) }, 'discover: source could not be run');
      return { sourceId: a.id, ok: false, error: errorText(err) };
    });

  /** Sources run one at a time (politeness, and SQLite writes stay simple). */
  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = queue.then(fn, fn);
    queue = next.catch(() => undefined);
    return next;
  }

  function isDue(a: SourceAdapter, now: number): boolean {
    if (!app.providers.sourcePermitted(a.id)) return false;
    const row = state.get(a.id);
    // Off, or never set up: nothing to ask, and nothing wrong.
    if (!isReady(a, row)) return false;
    if (row.backoffUntil && new Date(row.backoffUntil).getTime() > now) return false;
    if (row.nextRunAt) return new Date(row.nextRunAt).getTime() <= now;
    if (!row.lastAttemptAt) return true;
    const since = now - new Date(row.lastAttemptAt).getTime();
    // A run that never finished (the server stopped mid-run) is retried after one tick, not a whole interval.
    if (!running.has(a.id) && wasInterrupted(row)) return since >= TICK_MINUTES * MINUTE;
    return since >= intervalMinutes(a) * MINUTE;
  }

  const afterListeners: ((outcomes: RunOutcome[]) => void)[] = [];
  const notifyAfter = (outcomes: RunOutcome[]) => {
    for (const fn of afterListeners) {
      try {
        fn(outcomes);
      } catch (err) {
        app.log.warn({ err }, 'discover: after-run listener failed');
      }
    }
  };

  // Listed only while it runs here: a source since removed, switched off or never set up says nothing.
  for (const a of opts.adapters()) {
    app.services.health?.applies?.(`discover-${a.id}`, () => app.moduleEnabled('discover') && !!providerForSource(a.id) && app.providers.sourcePermitted(a.id) && isReady(a, state.get(a.id)));
  }

  return {
    state,
    setIngest(kind: DiscoverSourceKind, ingest: Ingest, storedCount?: (sourceId: string) => number) {
      ingests.set(kind, ingest);
      if (storedCount) storedCounters.set(kind, storedCount);
    },
    setRemover(kind: DiscoverSourceKind, remove: (sourceId: string, keep: (sourceEventId: string) => boolean) => void) {
      removers.set(kind, remove);
    },
    /** Called after each scheduled tick or manual sync (e.g. expired-event clean-up and a bus publish). Several may listen. */
    afterRuns(fn: (outcomes: RunOutcome[]) => void) {
      afterListeners.push(fn);
    },
    /** Run every due source (the scheduled job). */
    async tick(trigger: RunTrigger = 'schedule'): Promise<RunOutcome[]> {
      const now = Date.now();
      const due = opts.adapters().filter((a) => isDue(a, now));
      const out: RunOutcome[] = [];
      for (const a of due) out.push(await runNext(a, trigger));
      notifyAfter(out);
      return out;
    },
    /** "Sync now" from the admin page: one source, or every enabled one. */
    async syncNow(id?: string): Promise<RunOutcome[]> {
      const list = id ? opts.adapters().filter((a) => a.id === id) : opts.adapters();
      const out: RunOutcome[] = [];
      for (const a of list) out.push(await runNext(a, 'manual'));
      notifyAfter(out);
      return out;
    },
    isRunning: (id: string) => running.has(id),
    /** Its own switch (whether or not it is set up). */
    isOn(id: string): boolean {
      const a = adapter(id);
      return !!a && isEnabled(a, state.get(id));
    },
    /** Switched on, set up and allowed, but its last three tries or more did not work. */
    failing(id: string): boolean {
      const a = adapter(id);
      if (!a || !app.providers.sourcePermitted(id)) return false;
      const row = state.get(id);
      return isReady(a, row) && row.consecutiveFailures >= 3;
    },
    runningIds: () => [...running],
    adapter,
    keyInSettings,
    setEnabled(id: string, enabled: boolean) {
      const a = adapter(id);
      if (!a) return;
      state.setEnabled(id, enabled === a.enabledByDefault ? null : enabled);
    },
    /** An admin just added or switched something on: read it now, once, rather than at the next 6-hourly turn. */
    readNow(id: string) {
      state.readSoon(id);
      const a = adapter(id);
      if (a && !app.config.disableJobs) void runNext(a, 'manual').then((outcome) => notifyAfter([outcome]));
    },
    setKey(id: string, key: string) {
      state.setSecret(id, key.trim());
    },
    setConfig(id: string, lines: string[]) {
      state.setConfig(id, lines);
      const a = adapter(id);
      if (a) removeUnlisted(a);
    },
    status(a: SourceAdapter): DiscoverSourceStatus {
      const row = state.get(a.id);
      const licensed = app.providers.sourcePermitted(a.id);
      const provider = providerForSource(a.id);
      const enabled = licensed && isEnabled(a, row);
      const key = keyFor(a, row);
      const ready = enabled && (!a.needsKey || Boolean(key)) && (!a.configSpec?.required || row.config.length > 0);
      const day = today();
      const status: DiscoverSourceStatus['status'] = !enabled
        ? 'off'
        : !ready
          ? 'warning'
          : row.lastErrorAt && (!row.lastSuccessAt || row.lastErrorAt > row.lastSuccessAt)
            ? row.consecutiveFailures >= 3
              ? 'error'
              : 'warning'
            : row.lastSuccessAt
              ? 'ok'
              : 'unknown';
      const message = !licensed
        ? provider
          ? `${provider.label}: ${app.providers.stateMessage(provider.id)}`
          : 'Not licensed for this server.'
        : !enabled
        ? 'Switched off'
        : !ready && a.needsKey && !key
          ? `Needs ${a.needsKey.label}`
          : !ready && a.configSpec
            ? `Needs ${a.configSpec.label.toLowerCase()}`
          : status === 'error' || status === 'warning'
            ? row.lastError
            : row.note;
      const nextRunAt = !ready
        ? null
        : row.backoffUntil ?? row.nextRunAt ?? (row.lastAttemptAt ? new Date(new Date(row.lastAttemptAt).getTime() + intervalMinutes(a) * MINUTE).toISOString() : null);
      return {
        id: a.id,
        label: a.label,
        kind: a.kind,
        method: a.method,
        homepage: a.homepage,
        terms: a.terms,
        enabled,
        enabledByDefault: a.enabledByDefault,
        needsKey: Boolean(a.needsKey),
        keyLabel: a.needsKey?.label ?? null,
        keyHelp: a.needsKey ? (keyInSettings(a) ? `${a.needsKey.help} (set on the server)` : a.needsKey.help) : null,
        keyMask: key ? maskSecret(key) : '',
        configLabel: a.configSpec?.label ?? null,
        configHelp: a.configSpec?.help ?? null,
        configPlaceholder: a.configSpec?.placeholder ?? null,
        config: row.config,
        ready,
        verified: a.verified,
        status,
        message,
        minIntervalMinutes: intervalMinutes(a),
        lastAttemptAt: row.lastAttemptAt,
        lastSuccessAt: row.lastSuccessAt,
        lastErrorAt: row.lastErrorAt,
        lastError: row.lastError,
        consecutiveFailures: row.consecutiveFailures,
        backoffUntil: row.backoffUntil && new Date(row.backoffUntil).getTime() > Date.now() ? row.backoffUntil : null,
        nextRunAt,
        apiCallsToday: row.callsDay === day ? row.callsToday : 0,
        apiCallsTotal: row.callsTotal,
        dailyCallLimit: a.dailyCallLimit ?? null,
        itemsFound: row.itemsFound,
        itemsStored: storedCounters.get(a.kind)?.(a.id) ?? 0,
        duplicatesRemoved: row.duplicatesRemoved,
        runs: state.runs(a.id),
        licensed,
        providerId: provider?.id ?? null,
        unavailableHere: provider ? ['not-for-this-deployment', 'withdrawn'].includes(app.providers.state(provider.id)) : false,
      };
    },
  };
}

export type SourceRunner = ReturnType<typeof createSourceRunner>;
