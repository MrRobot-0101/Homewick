import { expect, type Locator } from '@playwright/test';

/** Where something is on the page. Fails if it is not shown. */
export const box = async (what: Locator) => {
  const b = await what.boundingBox();
  expect(b, `${what} is on the page`).not.toBeNull();
  return b!;
};
type Box = Awaited<ReturnType<typeof box>>;

/** Whether two boxes cover any of the same ground. */
export const overlap = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
