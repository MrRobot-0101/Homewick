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

  it('keeps feed addresses, invite codes and query values out of the log Caddy writes', () => {
    const caddy = read('deploy/Caddyfile.example');
    const rule = /^\t+request>uri regexp `\(\?i\)(.+)` "\$\{1\}\[removed\]"$/m.exec(caddy);
    expect(rule, 'no filter for request>uri').not.toBeNull();
    const logged = (uri: string) => uri.replace(new RegExp(rule![1]!, 'i'), '$1[removed]');
    expect(logged('/ical/made-up-key.ics')).toBe('/ical/[removed]');
    expect(logged('/ICAL/discover/made-up-key/all.ics')).toBe('/ICAL/[removed]');
    expect(logged('/api/auth/invites/made-up-code/accept')).toBe('/api/auth/invites/[removed]');
    expect(logged('/join?code=made-up-code')).toBe('/join?[removed]');
    expect(logged('/api/events')).toBe('/api/events');
    // The page a request came from can hold the same codes.
    expect(caddy).toMatch(/^\t+request>headers>Referer delete$/m);
  });

  it('does not point at a docker-compose.yml that does not exist', () => {
    for (const rel of guides) expect(read(rel), rel).not.toMatch(/docker-compose\.yml/);
  });

  it('takes away the powers Homewick does not need, but keeps the four the backup and restore commands use', () => {
    expect(compose).toMatch(/^    cap_drop: \[ALL\]$/m);
    // docs/BACKUP.md runs tar, the restore command and chown as root on files that belong to the "node" user. Without
    // these, root can neither open nor hand over those files, and a restore fails when it is needed most.
    expect(compose).toMatch(/^    cap_add: \[CHOWN, DAC_OVERRIDE, FOWNER, FSETID\]$/m);
  });

  it('sets no resource limit itself, because Compose refuses it beside limits a household has under "deploy"', () => {
    // With "deploy: {resources: {limits: {memory: 1g}}}" in compose.override.yaml, a live pids_limit makes the whole
    // project invalid, so even "docker compose stop" fails. A limit under "deploy" here would clash with mem_limit.
    expect(compose).toMatch(/^    # pids_limit: 512$/m);
    expect(compose).not.toMatch(/^    (pids_limit|mem_limit|cpus|deploy):/m);
  });

  it('leaves no-new-privileges off, because Homewick would not start with it on the snap version of Docker', () => {
    expect(compose).toMatch(/^    # security_opt: \["no-new-privileges:true"\]$/m);
    expect(compose).not.toMatch(/^\s*security_opt:/m);
  });
});
