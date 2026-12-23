import { Component, lazy, useEffect, useState, useTransition, type ComponentProps, type ComponentType, type LazyExoticComponent, type ReactNode } from 'react';
import { CloudOff } from 'lucide-react';
import { Button, EmptyState } from '../ui';
import { displayServerHealthy } from '../features/display/recovery';
import { moveToNewVersion, userIsBusy } from '../pwa';
import { useAuth } from './auth';
import { loadPart, nextReload, PartNotLoaded, type PartReloads, type ServerSays } from './loadPart';
import { mendStyles } from './styles';

/** The page's own script has a hash in its name and lists every part, so once the server has another version it is gone. */
async function askServer(): Promise<ServerSays> {
  if (!(await displayServerHealthy())) return 'nothing';
  const own = document.querySelector<HTMLScriptElement>('script[type="module"][src]');
  if (!own) return 'same version';
  // HEAD, because the service worker answers GET from its own copy.
  const res = await fetch(own.src, { method: 'HEAD', cache: 'no-store' }).catch(() => null);
  return !res ? 'nothing' : res.status === 404 ? 'new version' : 'same version';
}

const RELOADS_KEY = 'homewick-part-reloads';

/** Note down a reload of this page for a part that did not load. False if the last one was too recent, or there is no storage to count them in. */
function mayReload(display: boolean): boolean {
  try {
    const next = nextReload(JSON.parse(sessionStorage.getItem(RELOADS_KEY) ?? 'null') as PartReloads | null, window.location.pathname, Date.now(), display);
    if (next) sessionStorage.setItem(RELOADS_KEY, JSON.stringify(next));
    return next !== null;
  } catch {
    return false;
  }
}

export interface LazyPartOptions {
  /** Inside a page rather than a page of its own: somebody may be half-way through a form around it, so it never reloads the page. */
  inside?: { title: string; className?: string };
}

/**
 * `React.lazy` for a part of the app that survives a failed download (see ./loadPart). When it gives up, it says so where
 * the part would be, with a "Try again" button; a wall display goes on trying instead, and leaves the screen as it is.
 */
export function lazyPart<T extends ComponentType<any>>(load: () => Promise<{ default: T }>, { inside }: LazyPartOptions = {}) {
  /** The current try. React keeps a failed one for good, so the next try needs a new one. */
  let current: { View: LazyExoticComponent<T>; failed: boolean } | undefined;

  const start = (display: boolean, asked: boolean) => {
    const page = window.location.pathname;
    const here = () => window.location.pathname === page;
    const attempt = {
      failed: false,
      View: lazy(() =>
        loadPart(load, { display, asked }, {
          pause: (ms) => new Promise((done) => setTimeout(done, ms)),
          mendStyles,
          askServer,
          reload: async (server, person) => {
            if (inside || !here()) return false;
            if (!person && (userIsBusy() || !mayReload(display))) return false;
            if (server === 'new version') moveToNewVersion();
            else window.location.reload();
            return true;
          },
        }).catch((err: unknown) => {
          attempt.failed = true;
          // They have gone elsewhere and will not see the message: start afresh if they come back.
          if (!here() && current === attempt) current = undefined;
          throw err;
        }),
      ),
    };
    current = attempt;
    return attempt;
  };

  return function LazyPart(props: ComponentProps<T>) {
    const { isDisplay } = useAuth();
    const [, redraw] = useState(0);
    const { View } = current ?? start(isDisplay, false);
    return (
      <PartBoundary
        inside={inside}
        again={() => {
          start(isDisplay, true);
          redraw((n) => n + 1);
        }}
        left={() => {
          if (current?.failed) current = undefined;
        }}
      >
        <View {...props} />
      </PartBoundary>
    );
  };
}

interface BoundaryProps extends LazyPartOptions {
  again: () => void;
  left: () => void;
  children: ReactNode;
}

/** Only for parts that did not download: any other error goes on up, as before. */
class PartBoundary extends Component<BoundaryProps, { error: unknown }> {
  state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (!(error instanceof PartNotLoaded)) throw error;
    const again = () => {
      this.props.again();
      this.setState({ error: null });
    };
    // The key keeps React from comparing the next try with this message: it opens a lazy part to do that, here rather than
    // below, and a second failure would then escape to the page around this one.
    return <PartFailed key="failed" server={error.server} inside={this.props.inside} again={again} left={this.props.left} />;
  }
}

function PartFailed({ server, inside, again, left }: Pick<BoundaryProps, 'inside' | 'again' | 'left'> & { server: ServerSays }) {
  // The message stays until there is something to show instead of it.
  const [trying, startTrying] = useTransition();
  useEffect(() => left, []); // once, on the way out
  const button = <Button loading={trying} onClick={() => startTrying(again)}>Try again</Button>;
  const updated = server === 'new version';
  if (inside) {
    // Most browsers never ask for this file again until the page is loaded afresh (see ./loadPart).
    const body = updated ? 'Homewick has been updated. Reload the page when you have finished here.' : server === 'same version' ? 'If trying again does not help, reload the page, or close Homewick and open it again, when you have finished here.' : undefined;
    return (
      <div role="alert" className={inside.className}>
        <EmptyState title={inside.title} body={body} action={button} />
      </div>
    );
  }
  return (
    <div role="alert">
      <EmptyState
        icon={<CloudOff size={40} aria-hidden="true" />}
        title={updated ? 'Homewick has been updated' : 'This page did not load'}
        body={updated ? 'Try again to open the new version.' : 'Check this device is online, or that the Homewick server is running, then try again.'}
        action={button}
      />
    </div>
  );
}
