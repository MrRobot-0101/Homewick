/** Keep automatic kiosk recovery bounded and reject proxy/login HTML masquerading as health. */
export async function displayServerHealthy(request: typeof fetch = fetch): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await request('/api/health', {
      cache: 'no-store', redirect: 'error', credentials: 'same-origin', signal: controller.signal,
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return false;
    const body = await response.json();
    // "hearth" until the server switches its API name to "homewick"; either is a Homewick server.
    return body?.ok === true && (body?.name === 'homewick' || body?.name === 'hearth');
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Six hours maximum between housekeeping refreshes; keep the early morning refresh too. */
export function displayRefreshDelay(now: Date, jitter: number): number {
  const next = new Date(now);
  next.setHours(4, 0, 0, 0);
  if (next.getTime() <= now.getTime() + 60_000) next.setDate(next.getDate() + 1);
  return Math.min(6 * 60 * 60_000, next.getTime() - now.getTime()) + Math.max(0, Math.min(10 * 60_000, jitter));
}

export function recoveryAllowed(last: number, now: number): boolean {
  return !Number.isFinite(last) || last <= 0 || last > now || now - last >= 5 * 60_000;
}
