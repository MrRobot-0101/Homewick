/**
 * What the log keeps when one of Ember's own requests fails: where it was going, never what was asked.
 */
import { describe, expect, it, vi } from 'vitest';
import { call, type ToolContext } from '../modules/assistant/tools.js';

describe("Ember's tool failure log", () => {
  it('names the path and leaves out the query string', async () => {
    const warn = vi.fn();
    const ctx = {
      app: { log: { warn } },
      inject: async () => {
        throw new Error('connection reset');
      },
      headers: {},
    } as unknown as ToolContext;
    const res = await call(ctx, 'GET', '/api/search', { query: { q: 'ear drops for Robin', from: '2026-12-01' } });
    expect(res).toMatchObject({ ok: false, status: 500 });
    expect(warn).toHaveBeenCalledTimes(1);
    const [fields, message] = warn.mock.calls[0] as [Record<string, unknown>, string];
    expect(message).toBe('assistant tool request failed');
    expect(fields.path).toBe('/api/search');
    expect(fields.url).toBeUndefined();
    expect(JSON.stringify(fields)).not.toMatch(/Robin|drops|2026-12-01/);
  });
});
