import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The guide tells people how to remove old versions of Homewick from Docker. The command must pick out Homewick's own
// images (by the label the Dockerfile gives them) and nothing in it may touch a volume: the household is in those.
const root = path.resolve(__dirname, '../../..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const section = read('docs/INSTALL.md').split('### Removing old versions\n')[1]?.split('\n### ')[0] ?? '';

describe('removing old versions from Docker', () => {
  it('is explained, and picks out images by the label the Dockerfile sets', () => {
    const label = /^LABEL org\.opencontainers\.image\.title="([^"]+)"/m.exec(read('Dockerfile'))?.[1];
    expect(label).toBeTruthy();
    expect(section).toContain(`docker image prune --filter label=org.opencontainers.image.title=${label}\n`);
  });

  it('never gives a clean-up command that could remove anything else', () => {
    const commands = [...section.matchAll(/```sh\n([\s\S]*?)```/g)].flatMap((m) => m[1].trim().split('\n'));
    expect(commands.length).toBeGreaterThan(0);
    for (const line of commands) {
      expect(line).toMatch(/^docker image /);
      if (line.includes('prune')) expect(line).toContain('--filter label=');
      expect(line).not.toMatch(/ -(a|f)\b|--all|--force|volume/);
    }
  });
});
