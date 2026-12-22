import type { Page } from '@playwright/test';
import type { AssistantStreamEvent } from '@homewick/shared';
import { test, expect } from '../support/fixtures.ts';
import { madeUpPerson, setUpHousehold } from '../support/steps.ts';

/**
 * How the page shows a reply as it arrives. There is no AI model here: the test plays the server's part of the one
 * chat request, event by event. What the server sends, and to whom, is tested in
 * server/src/modules/assistant/ember-streaming.test.ts.
 */
interface Line {
  send(event: AssistantStreamEvent): void;
  stopped: boolean;
}
const messageOf = (role: 'user' | 'assistant', text: string) => ({ id: `${role}-1`, conversationId: 'c1', role, text, actions: [], createdAt: new Date().toISOString() });
const send = (page: Page, event: AssistantStreamEvent) => page.evaluate((e) => (window as unknown as { line: Line }).line.send(e), event);
const bubbles = (page: Page) => page.getByRole('log').locator('.ember-bubble--ember');

async function askEmber(page: Page) {
  await page.route('**/api/assistant/status', (route) => route.fulfill({ json: { available: true, chat: true, enabled: true, name: 'Ember', child: false, cloudProvider: null } }));
  await page.addInitScript(() => {
    const real = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      if (input !== '/api/assistant/chat') return real(input, init);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const line: Line = { stopped: false, send: (e) => controller.enqueue(new TextEncoder().encode(`: ping\n\ndata: ${JSON.stringify(e)}\n\n`)) };
          (window as unknown as { line: Line }).line = line;
          init?.signal?.addEventListener('abort', () => {
            line.stopped = true;
            controller.error(new DOMException('Aborted', 'AbortError'));
          });
        },
      });
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    };
  });
  await page.goto('/assistant');
  await page.getByLabel('Message Ember').fill('Tell me about hedgehogs');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await send(page, { type: 'start', conversationId: 'c1', userMessage: messageOf('user', 'Tell me about hedgehogs') });
  await send(page, { type: 'delta', text: 'Hedgehogs are nocturnal.' });
  await expect(bubbles(page)).toHaveText('Hedgehogs are nocturnal.');
}

test('a reply appears as it is written, and Stop keeps what is there', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  await setUpHousehold(page, server, madeUpPerson());
  await askEmber(page);
  await send(page, { type: 'delta', text: ' They eat beetles.' });
  await expect(bubbles(page)).toHaveText('Hedgehogs are nocturnal. They eat beetles.');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { line: Line }).line.stopped)).toBe(true);
  await expect(bubbles(page)).toHaveText('Hedgehogs are nocturnal. They eat beetles.');
});

test('a reply the server takes back leaves the screen', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  await setUpHousehold(page, server, madeUpPerson());
  await askEmber(page);
  await send(page, { type: 'error', message: 'I stopped there.', discard: true });
  await expect(page.getByRole('alert')).toContainText('I stopped there.');
  await expect(page.getByText('Hedgehogs are nocturnal.')).toHaveCount(0);
  await expect(page.getByText('Tell me about hedgehogs')).toBeVisible();
});
