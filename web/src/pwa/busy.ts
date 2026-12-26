/**
 * Work that exists only in this page's memory, such as photos and files still on their way up. It lasts as long as
 * the page, so a new version waits while there is any. Each queue says for itself; nothing here imports the rest of
 * the app.
 */
const checks: (() => boolean)[] = [];

export function holdUpdatesWhile(busy: () => boolean): void {
  checks.push(busy);
}

export const workInHand = (): boolean => checks.some((busy) => busy());
