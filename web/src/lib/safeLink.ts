/**
 * Links that come from stored or remote data (a cost's cancel page, a trip booking, a feed) are checked before they
 * are put in an `href`: only web, mail and phone addresses, or paths inside this app, are followed. Anything else
 * (a `javascript:` or `data:` address, say) becomes the fallback instead.
 */
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:']);

export function safeHref(value: string | null | undefined, fallback = '#'): string {
  const raw = (value ?? '').trim();
  if (!raw) return fallback;
  // A path inside this app starts with one slash and has no backslash, tab or line break; anything else uses the
  // fallback.
  if (raw.startsWith('/')) return raw.startsWith('//') || /[\\\u0000-\u001f]/.test(raw) ? fallback : raw;
  try {
    const url = new URL(raw);
    return ALLOWED_PROTOCOLS.has(url.protocol) ? raw : fallback;
  } catch {
    return fallback;
  }
}
