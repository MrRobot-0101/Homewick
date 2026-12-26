/** Remembered time-zone offsets must give exactly what asking Intl each time gives, across clock changes. */
import { describe, expect, it, vi } from 'vitest';
import { localParts, tzOffsetMs, zonedToUtc } from './util.js';

const direct = (tz: string, at: Date) => {
  const p = localParts(tz, at);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at.getTime() / 1000) * 1000;
};

describe('time-zone offsets', () => {
  it('match Intl at every minute around clock changes, in zones with odd offsets too', () => {
    const cases: [string, string][] = [
      ['Europe/London', '2026-03-29T00:00:00Z'],
      ['Europe/London', '2026-10-25T00:00:00Z'],
      ['America/New_York', '2026-03-08T06:00:00Z'],
      ['Australia/Lord_Howe', '2026-04-04T14:00:00Z'],
      ['Asia/Kathmandu', '2026-06-01T00:00:00Z'],
      ['Australia/Adelaide', '2026-10-03T15:00:00Z'],
    ];
    for (const [tz, from] of cases) {
      const start = Date.parse(from);
      for (let m = 0; m < 6 * 60; m++) {
        const at = new Date(start + m * 60_000 + 17_000);
        expect(tzOffsetMs(tz, at), `${tz} ${at.toISOString()}`).toBe(direct(tz, at));
      }
    }
  });

  it('keeps zonedToUtc right across a clock change', () => {
    expect(zonedToUtc('Europe/London', '2026-03-29', '00:30').toISOString()).toBe('2026-03-29T00:30:00.000Z');
    expect(zonedToUtc('Europe/London', '2026-03-29', '03:00').toISOString()).toBe('2026-03-29T02:00:00.000Z');
    expect(zonedToUtc('Europe/London', '2026-10-25', '12:00').toISOString()).toBe('2026-10-25T12:00:00.000Z');
  });
});

describe('time-zone formatters', () => {
  it('are kept once for each zone however it is spelt, and only so many of them', () => {
    const Real = Intl.DateTimeFormat;
    let made = 0;
    const spy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
      made += 1;
      return new Real(...args);
    } as never);
    try {
      const at = new Date('2026-06-01T00:00:00Z');
      for (const tz of ['Pacific/Chatham', 'pacific/chatham', 'PACIFIC/CHATHAM', 'Pacific/CHATHAM']) localParts(tz, at);
      expect(made).toBe(1);
      // More zones than are kept: the first is made again when it is next asked for.
      const two = (n: number) => String(n).padStart(2, '0');
      for (let minute = 0; minute < 1_100; minute++) localParts(`+${two(Math.floor(minute / 60))}:${two(minute % 60)}`, at);
      made = 0;
      localParts('Pacific/Chatham', at);
      expect(made).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
});
