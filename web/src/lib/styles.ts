/**
 * Stylesheets that failed to download. The browser never asks for one again, and Vite only adds each part's styles to
 * the page once, so a second try at a part would show it without them. A fresh <link> in the same place does ask again.
 */
const failed = new Set<HTMLLinkElement>();

const isStylesheet = (el: EventTarget | null): el is HTMLLinkElement => el instanceof HTMLLinkElement && el.rel === 'stylesheet';

/** No rules at all: browsers differ in whether a stylesheet that never arrived is missing or empty. */
function isEmpty(link: HTMLLinkElement): boolean {
  try {
    return !link.sheet?.cssRules.length;
  } catch {
    return true;
  }
}

/** Ask again for every stylesheet that failed. True when none is missing any more. */
export async function mendStyles(): Promise<boolean> {
  await Promise.all(
    [...failed].map((old) => {
      failed.delete(old);
      if (!old.isConnected) return;
      const link = old.cloneNode() as HTMLLinkElement;
      return new Promise<void>((done) => {
        link.addEventListener('load', () => done(), { once: true });
        link.addEventListener('error', () => done(), { once: true }); // noted by the listener below, for the next time
        old.replaceWith(link);
      });
    }),
  );
  return failed.size === 0;
}

/** Called once as the app starts: watch for stylesheets that fail, and mend the app's own if that is one of them. */
export function watchStyles(): void {
  window.addEventListener('error', (event) => void (isStylesheet(event.target) && failed.add(event.target)), true);
  if (!import.meta.env.PROD) return;
  // The app's own came before its script ran.
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')) if (isEmpty(link)) failed.add(link);
  const mend = async (pause: number) => {
    if (await mendStyles()) return;
    window.setTimeout(() => void mend(Math.min(pause * 2, 60_000)), pause);
  };
  if (failed.size) void mend(1000);
}
