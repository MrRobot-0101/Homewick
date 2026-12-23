import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LimitedNotice } from './CloudPanel';

describe('Homewick Cloud allowance notice', () => {
  it('names the allowance that was reached', () => {
    expect(renderToStaticMarkup(<LimitedNotice period="day" />)).toContain('Today&#x27;s allowance has been used');
    expect(renderToStaticMarkup(<LimitedNotice period="month" />)).toContain('This month&#x27;s allowance has been used');
  });
  it('does not blame the month when it is not known which one', () => {
    const html = renderToStaticMarkup(<LimitedNotice period={null} />);
    expect(html).toContain('The allowance has been used for now');
    expect(html).not.toContain('month');
  });
});
