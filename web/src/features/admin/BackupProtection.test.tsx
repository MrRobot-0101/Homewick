import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { BackupOverview, BackupRun } from '@homewick/shared';
import { BackupProtection } from './BackupProtection';
import { pinPrompt } from './BackupsSection';

const kept = (...protection: BackupRun['protection'][]) => protection.map((p) => ({ protection: p }));
const show = (o: Partial<BackupOverview> | { kept: unknown[] }) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <BackupProtection o={{ kept: [], sameDiskAsData: false, ...o } as unknown as BackupOverview} queryKey={['x']} />
    </QueryClientProvider>,
  );
const on = { on: true, since: '2026-06-10T03:00:00.000Z' };

describe('Settings → Backups → Passphrase', () => {
  it('is not there on Homewick Cloud, nor with an older server', () => {
    expect(show({ protection: null })).toBe('');
    expect(show({})).toBe('');
  });
  it('is off to begin with', () => {
    const html = show({ protection: { on: false, since: null }, kept: kept('no', undefined) });
    expect(html).toContain('Protect backups with a passphrase');
    expect(html).not.toContain('Change passphrase');
  });
  it('says when backups can still be read, or need an earlier passphrase', () => {
    const html = show({ protection: on, kept: kept('yes', 'earlier', 'no', undefined) });
    expect(html).toContain('2 backups below were made without a passphrase, so anyone with the disk can read them');
    expect(html).toContain('one made before an update can stay for months');
    expect(html).toContain('1 backup below needs an earlier passphrase or recovery key');
    expect(show({ protection: { on: false, since: null }, kept: kept('earlier') })).toContain('1 backup below still needs its passphrase or recovery key');
  });
  it('says it adds nothing while backups are on the same disk as the data', () => {
    expect(show({ protection: on, sameDiskAsData: true })).toContain('can be read without the passphrase');
    expect(show({ protection: on })).not.toContain('can be read without the passphrase');
  });
});

describe('Settings → Backups → the PIN for a change to the schedule', () => {
  it('says what is being confirmed', () => {
    expect(pinPrompt({ enabled: false }).title).toBe('Turn off nightly backups?');
    for (const patch of [{ keepNightly: 1 }, { keepWeekly: 0 }]) {
      expect(pinPrompt(patch)).toMatchObject({ title: 'Keep fewer backups?', confirmLabel: 'Keep fewer', danger: true });
    }
  });
});
