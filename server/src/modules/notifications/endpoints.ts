/**
 * Which addresses a web-push subscription may point at.
 *
 * The browser decides a subscription's address, and Homewick later sends a request to it, so it has to be
 * one of the browser makers' real push services: Google (Chrome, Edge, Brave and the other Chromium
 * browsers), Mozilla (Firefox), Apple (Safari) or Microsoft. Anything else (an address on the home network,
 * an IP address, another port) is refused when it is saved and again just before anything is sent.
 */
import net from 'node:net';

const EXACT_HOSTS = new Set(['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com']);
const HOST_SUFFIXES = ['.push.services.mozilla.com', '.push.apple.com', '.notify.windows.com'];

/**
 * Push addresses are accepted with the host written out plainly: letters, digits, dots and hyphens.
 */
const PLAIN_AUTHORITY = /^https:\/\/[A-Za-z0-9.-]+(?::443)?(?:[/?#]|$)/;

/** True for an https address on a known push service's own host name, standard port, no credentials. */
export function isPushEndpoint(raw: string): boolean {
  if (!PLAIN_AUTHORITY.test(raw)) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  if (url.port && url.port !== '443') return false;
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  // An address written as numbers is never a push service, whatever it points at.
  if (net.isIP(host)) return false;
  return EXACT_HOSTS.has(host) || HOST_SUFFIXES.some((s) => host.endsWith(s) && host.length > s.length);
}

/**
 * May this device be sent a push whose only job is to take down a notification?
 *
 * Never Apple's: iPhones, iPads and Safari cancel a website's subscription after a few pushes that show nothing, and may
 * stack a replacement instead of swapping it. Those devices catch up when Homewick is next opened, or with the
 * next real notification. The others allow it as long as something of ours stays in view (see web/src/pwa/notices.ts).
 */
export function mayClearRemotely(endpoint: string): boolean {
  if (!isPushEndpoint(endpoint)) return false;
  const host = new URL(endpoint).hostname.replace(/\.$/, '').toLowerCase();
  return host !== 'push.apple.com' && !host.endsWith('.push.apple.com');
}
