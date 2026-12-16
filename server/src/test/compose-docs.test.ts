import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The install guides tell people which fixed addresses their proxy gets from compose.yaml. These checks keep the
// two in step: every address the guides name must be one compose.yaml really hands out.
const root = path.resolve(__dirname, '../../..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

const compose = read('compose.yaml');
const guides = ['docs/INSTALL.md', 'docs/SECURITY.md', '.env.example', 'deploy/Caddyfile.example'];
const addressPattern = /172\.30\.57\.\d{1,3}/g;

describe('compose.yaml and the install guides agree', () => {
  it('names every fixed address the guides name', () => {
    for (const rel of guides) {
      const named = new Set(read(rel).match(addressPattern) ?? []);
      expect(named.size, `${rel} names no 172.30.57.x address`).toBeGreaterThan(0);
      for (const address of named) {
        expect(compose.includes(address), `${rel} names ${address}, which compose.yaml never uses`).toBe(true);
      }
    }
  });

  it('gives Caddy .10, the Pangolin connector .11 and the network a .1 gateway in the optional networks block', () => {
    expect(compose).toMatch(/caddy:[\s\S]*?ipv4_address: 172\.30\.57\.10/);
    expect(compose).toMatch(/newt:[\s\S]*?ipv4_address: 172\.30\.57\.11/);
    expect(compose).toMatch(/# networks:\n#   default:\n#     ipam:\n#       config:\n#         - subnet: 172\.30\.57\.0\/24\n#           gateway: 172\.30\.57\.1\n/);
  });

  it('keeps the networks block off until it is uncommented', () => {
    const live = compose.split('\n').filter((line) => !line.trimStart().startsWith('#'));
    expect(live.join('\n')).not.toMatch(/172\.30\.57|^networks:/m);
  });

  it('says to remove the published port when Caddy is used', () => {
    expect(compose).toMatch(/Remove the "ports:" section from the homewick service/);
    expect(read('docs/INSTALL.md')).toMatch(/remove the `ports:` section from the `homewick`\s+service/);
  });

  it('does not point at a docker-compose.yml that does not exist', () => {
    for (const rel of guides) expect(read(rel), rel).not.toMatch(/docker-compose\.yml/);
  });

  it('still has the hardening options spelled out for the homewick service', () => {
    expect(compose).toMatch(/no-new-privileges:true/);
    expect(compose).toMatch(/cap_drop: \[ALL\]/);
  });
});
