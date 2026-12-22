import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AvailableUpdate, UpdateCheckStatus } from '@homewick/shared';
import { OfferView, UpdateView } from './AvailableUpdateCard';
import { checkedWords } from './UpdateCheckSettings';

const update: AvailableUpdate = {
  version: '0.9.12',
  security: 'unknown',
  summary: null,
  notesUrl: 'https://github.com/MrRobot-0101/Homewick/blob/v0.9.12/CHANGELOG.md#0912',
  guideUrl: 'https://github.com/MrRobot-0101/Homewick/blob/v0.9.12/docs/INSTALL.md#updating',
  command: 'docker compose pull && docker compose up -d',
};
const card = (over: Partial<AvailableUpdate> = {}) => renderToStaticMarkup(<UpdateView update={{ ...update, ...over }} running="0.9.11" busy={false} onClose={() => undefined} />);

describe('the update card', () => {
  it('says what is out, what runs now and the command to run', () => {
    const html = card();
    expect(html).toContain('Homewick 0.9.12 is available');
    expect(html).toContain('This server runs 0.9.11.');
    expect(html).toContain('docker compose pull &amp;&amp; docker compose up -d');
    expect(html).toContain('If HOMEWICK_TAG in your .env file names a version');
    expect(html).toContain('find out whether it fixes a security problem');
    expect(html).not.toContain('security fix<');
  });
  it('says so when it is a security fix', () => {
    expect(card({ security: 'yes' })).toContain('is available: security fix');
    expect(card({ security: 'yes' })).toContain('Updating fixes a security problem');
    expect(card({ security: 'no' })).toContain('no security fixes');
  });
  it('shows the website’s words as text, never as markup', () => {
    const html = card({ summary: '<img src=x onerror=alert(1)> <a href="https://evil.example">here</a>' });
    expect(html).not.toContain('<img');
    expect(html).not.toContain('href="https://evil.example"');
    expect(html).toContain('&lt;img');
  });
  it('leaves the Docker command out when the server does not run in Docker', () => {
    const html = card({ command: null });
    expect(html).not.toContain('docker compose');
    expect(html).toContain('How to update');
  });
});

describe('the question', () => {
  it('says what is sent, and has a yes and a no', () => {
    const html = renderToStaticMarkup(<OfferView busy={false} onAnswer={() => undefined} />);
    for (const words of ['homewick.app', 'at most once a day', 'Nothing about your household is sent', 'internet address', 'Yes, tell me', 'No thanks']) expect(html).toContain(words);
  });
});

describe('the words in Settings', () => {
  const s: UpdateCheckStatus = { available: true, enabled: true, offer: false, running: '0.9.11', checkedAt: null, failed: false, update: null, closed: false };
  it('never claims to be up to date', () => {
    expect(checkedWords(s)).toBe('The next check is within about a day.');
    expect(checkedWords({ ...s, checkedAt: '2026-12-22T09:00:00.000Z' })).toMatch(/^Nothing newer than 0\.9\.11 was found\. Last checked Tue 22 Dec/);
    expect(checkedWords({ ...s, checkedAt: '2026-12-22T09:00:00.000Z', update })).toMatch(/^Last checked/);
    expect(checkedWords({ ...s, failed: true })).toContain('no usable answer');
  });
});
