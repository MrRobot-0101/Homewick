import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ManagedSchedule } from './BackupsSection';

const show = (quotaBytes: number | null) => renderToStaticMarkup(<ManagedSchedule m={{ keepDays: 7, quotaBytes }} time="02:30" />);

describe('Settings → Backups → daily backups on Homewick Cloud', () => {
  it('says older backups can go sooner where there is an allowance', () => {
    const html = show(5_000_000_000);
    expect(html).toContain('kept for up to 7 days');
    expect(html).toContain('The newest from each of the last three days is always kept.');
  });
  it('promises the seven days where there is none', () => {
    const html = show(null);
    expect(html).toContain('kept for 7 days.');
    expect(html).not.toContain('allowance');
  });
});
