import { describe, expect, it } from 'vitest';
import type { ModuleKey } from '@homewick/shared';
import { hitVisible } from './hitVisible';
import { moduleOfPath } from '../../shell/areas';

const enabled = (m: ModuleKey) => m !== 'photos';

describe('hitVisible', () => {
  it('hides results from a switched-off area', () => {
    expect(hitVisible({ module: 'photos', url: '/photos/a1' }, enabled)).toBe(false);
    expect(hitVisible({ module: 'attachments', url: '/photos/a1?x=1' }, enabled)).toBe(false);
  });
  it('keeps everything else', () => {
    expect(hitVisible({ module: 'lists', url: '/lists/l1' }, enabled)).toBe(true);
    expect(hitVisible({ module: 'calendar', url: '/calendar' }, enabled)).toBe(true);
  });
  it('maps paths to their area', () => {
    expect(moduleOfPath('/photos/abc?x=1')).toBe('photos');
    expect(moduleOfPath('/calendar')).toBeNull();
    expect(moduleOfPath('/')).toBeNull();
  });
});
