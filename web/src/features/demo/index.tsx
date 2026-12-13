/**
 * Demo mode in the web app: the badge that says so on every screen, and the small "Simulated"
 * label shown next to anything that would normally come from an outside service. Both only
 * appear when the server says it is a demo (`AuthStatus.demo`, HEARTH_DEMO=1); on a real
 * install they render nothing.
 */
import { useEffect, type ReactNode } from 'react';
import { FlaskConical } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import './demo.css';

export const DEMO_LABEL = 'Demo household — integrations are simulated';

/** True on a demo server. */
export function useDemo(): boolean {
  return Boolean(useAuth().status.demo);
}

/**
 * Puts a class on <html> while the calling component is on screen, for layout rules that depend on
 * what else is on the page (the app shell, a sign-in page, the demo badge). A class rather than CSS
 * `:has()`, which older Android WebViews (before Chrome 105) do not understand.
 */
export function useRootClass(name: string, on = true): void {
  useEffect(() => {
    if (!on) return;
    const root = document.documentElement;
    root.classList.add(name);
    return () => root.classList.remove(name);
  }, [name, on]);
}

/**
 * The badge shown on every screen of a demo server, sign-in and set-up included. It is its own small
 * landmark (`aside`), so screen-reader users can find it and every other part of the page stays inside
 * the page's landmarks.
 *
 * - floating (the default, one for the whole app): over the top of the page, or in a band above a
 *   phone's bottom navigation;
 * - `inline`: the copy the desktop sidebar shows under the household name; while the sidebar is on
 *   screen the floating badge steps aside (demo.css), so it never sits on top of a page's own header;
 * - `flow`: part of a sign-in, set-up or join page, above its card, so it scrolls with the page and
 *   never covers anything. The floating badge steps aside while one is on screen.
 */
export function DemoBadge({ inline = false, flow = false }: { inline?: boolean; flow?: boolean }) {
  const demo = useDemo();
  useRootClass(flow ? 'hw-demo-flow' : 'hw-demo', demo && !inline);
  if (!demo) return null;
  if (flow) {
    return (
      <aside className="demo-badge demo-badge--flow" aria-label="Demo" title={DEMO_LABEL}>
        <FlaskConical size={14} aria-hidden="true" />
        <span>{DEMO_LABEL}</span>
      </aside>
    );
  }
  if (inline) {
    return (
      <span className="demo-badge demo-badge--inline" title={DEMO_LABEL}>
        <FlaskConical size={12} aria-hidden="true" />
        <span aria-hidden="true">Demo · simulated</span>
        <span className="sr-only">{DEMO_LABEL}</span>
      </span>
    );
  }
  return (
    <aside className="demo-badge demo-badge--float" aria-label="Demo" title={DEMO_LABEL}>
      <FlaskConical size={14} aria-hidden="true" />
      <span className="demo-badge__long">{DEMO_LABEL}</span>
      <span className="demo-badge__short" aria-hidden="true">
        Demo · simulated
      </span>
      <span className="demo-badge__short sr-only">{DEMO_LABEL}</span>
    </aside>
  );
}

/**
 * "Simulated" (or another word, e.g. "Sample (demo)") next to something a real install would
 * get from outside: the weather, the smart home, Ember's replies, Discover listings.
 */
export function SimulatedTag({ label = 'Simulated', title }: { label?: string; title?: string }) {
  if (!useDemo()) return null;
  return (
    <span className="demo-tag" title={title ?? `${label}: made-up data for the demo.`}>
      {label}
    </span>
  );
}

/** Keep the controls visible and readable. Native disabled also stops keyboard activation. */
export function DemoReadOnly({ children, message }: { children: ReactNode; message: string }) {
  if (!useDemo()) return <>{children}</>;
  return (
    <>
      <p className="demo-note">{message}</p>
      <fieldset disabled className="demo-readonly" aria-label="Read-only demo">
        {children}
      </fieldset>
    </>
  );
}
