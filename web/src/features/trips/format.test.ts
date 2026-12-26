import { describe, expect, it } from 'vitest';
import { parseAmount } from './format';

describe('an amount typed on a trip', () => {
  it('reads a comma before the pence as a decimal point', () => {
    expect(parseAmount('12,50')).toBe(12.5);
    expect(parseAmount('£1,200.50')).toBe(1200.5);
    expect(parseAmount('45')).toBe(45);
    expect(parseAmount('  ')).toBeNull();
    for (const bad of ['-3', 'lots', '12,5,0']) expect(parseAmount(bad), bad).toBeNaN();
  });
});
