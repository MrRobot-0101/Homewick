import { describe, expect, it } from 'vitest';
import { switchQuestion } from './shell';

describe('switchQuestion', () => {
  it('says what will happen and that nothing is sent until Connect is pressed', () => {
    const text = switchQuestion('evil.example');
    expect(text).toContain('evil.example');
    expect(text).toContain('forgets any saved access header');
    expect(text).toContain('Nothing is sent to evil.example until you press Connect');
  });
});
