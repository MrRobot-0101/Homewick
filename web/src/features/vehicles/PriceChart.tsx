import { useMemo } from 'react';
import type { ChargePriceSlot, ChargeWindow } from '@homewick/shared';
import { useSettings } from '../../lib/hooks';
import { rate } from './format';
import { Bars, type Bar } from './parts';

const HALF_HOUR = 30 * 60_000;
const MAX_BARS = 48;

/** True when the price is not the same all day (a flat rate needs no chart). */
export const pricesVary = (slots: ChargePriceSlot[] | undefined): boolean => !!slots && new Set(slots.map((s) => s.rate)).size > 1;

/**
 * Electricity prices for the next 24 hours, half hour by half hour. The half hours inside the
 * planned charging time are picked out; stand-in prices (not published yet) are paler.
 */
export function PriceChart({ slots, window }: { slots: ChargePriceSlot[]; window?: ChargeWindow | null }) {
  const timezone = useSettings()?.timezone;
  const fmt = useMemo(() => {
    const make = (options: Intl.DateTimeFormatOptions) => {
      try {
        return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: timezone });
      } catch {
        return new Intl.DateTimeFormat('en-GB', options);
      }
    };
    const clock = make({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const day = make({ weekday: 'short' });
    return { clock: (t: number) => clock.format(new Date(t)), day: (t: number) => day.format(new Date(t)) };
  }, [timezone]);

  const { bars, cheapest, dearest } = useMemo(() => {
    const parsed = slots.map((s) => ({ from: Date.parse(s.from), to: Date.parse(s.to), rate: s.rate, estimated: s.estimated })).filter((s) => Number.isFinite(s.from) && Number.isFinite(s.to));
    if (parsed.length === 0) return { bars: [] as Bar[], cheapest: null, dearest: null };
    const start = parsed[0].from;
    const end = Math.min(parsed[parsed.length - 1].to, start + MAX_BARS * HALF_HOUR);
    const winStart = window ? Date.parse(window.start) : null;
    const winEnd = window ? Date.parse(window.end) : null;
    const out: Bar[] = [];
    let lo: { rate: number; at: number } | null = null;
    let hi: { rate: number; at: number } | null = null;
    for (let t = start, i = 0; t < end; t += HALF_HOUR, i++) {
      const mid = t + HALF_HOUR / 2;
      const slot = parsed.find((s) => s.from <= mid && mid < s.to);
      const label = fmt.clock(t);
      const inWindow = winStart !== null && winEnd !== null ? t + HALF_HOUR > winStart && t < winEnd : true;
      if (slot && !slot.estimated) {
        if (!lo || slot.rate < lo.rate) lo = { rate: slot.rate, at: t };
        if (!hi || slot.rate > hi.rate) hi = { rate: slot.rate, at: t };
      }
      out.push({
        key: String(t),
        label: `${fmt.day(t)} ${label}–${fmt.clock(t + HALF_HOUR)}${slot?.estimated ? ' (a stand-in until the real price is out)' : ''}`,
        value: slot ? slot.rate : null,
        readout: slot ? `${rate(slot.rate)} a unit` : 'Not known yet',
        strong: inWindow,
        faded: slot?.estimated,
        // A label every three hours, kept clear of the two ends so none is cut off.
        tick: label.endsWith(':00') && Number(label.slice(0, 2)) % 3 === 0 && i >= 3 ? label : undefined,
      });
    }
    for (let i = Math.max(0, out.length - 3); i < out.length; i++) out[i] = { ...out[i], tick: undefined };
    return { bars: out, cheapest: lo, dearest: hi };
  }, [slots, window, fmt]);

  if (bars.length === 0) return null;
  return (
    <Bars
      bars={bars}
      height={148}
      ariaLabel={`Electricity price for each half hour of the next ${Math.round(bars.length / 2)} hours${cheapest && dearest ? `: cheapest ${rate(cheapest.rate)} a unit at ${fmt.clock(cheapest.at)}, dearest ${rate(dearest.rate)} at ${fmt.clock(dearest.at)}` : ''}`}
      summary={
        cheapest && dearest ? (
          <>
            <strong>{rate(cheapest.rate)}</strong> <span>a unit at its cheapest ({fmt.clock(cheapest.at)})</span> · <strong>{rate(dearest.rate)}</strong> <span>at its dearest ({fmt.clock(dearest.at)})</span>
          </>
        ) : (
          <span>Pence a unit, half hour by half hour</span>
        )
      }
      topLabel={(max) => rate(max)}
    />
  );
}
