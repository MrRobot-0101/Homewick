import {
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudHail,
  CloudLightning,
  CloudMoon,
  CloudRain,
  CloudRainWind,
  CloudSnow,
  CloudSun,
  Moon,
  Sun,
  type LucideIcon,
} from 'lucide-react';
import type { WeatherCondition } from '@homewick/shared';

/** Broad mood of a condition — drives the icon tint and the weather card's wash. */
export type WeatherTone = 'sun' | 'night' | 'cloud' | 'rain' | 'snow' | 'storm';

const ICONS: Record<WeatherCondition, { day: LucideIcon; night: LucideIcon }> = {
  clear: { day: Sun, night: Moon },
  'partly-cloudy': { day: CloudSun, night: CloudMoon },
  cloudy: { day: Cloud, night: Cloud },
  fog: { day: CloudFog, night: CloudFog },
  drizzle: { day: CloudDrizzle, night: CloudDrizzle },
  rain: { day: CloudRain, night: CloudRain },
  'heavy-rain': { day: CloudRainWind, night: CloudRainWind },
  snow: { day: CloudSnow, night: CloudSnow },
  sleet: { day: CloudHail, night: CloudHail },
  thunder: { day: CloudLightning, night: CloudLightning },
};

const TONE_COLOR: Record<WeatherTone, string> = {
  sun: 'var(--sun)',
  night: 'var(--text-2)',
  cloud: 'var(--text-3)',
  rain: 'var(--info)',
  snow: 'var(--info)',
  storm: 'var(--warning)',
};

export function weatherTone(condition: WeatherCondition, isDay = true): WeatherTone {
  switch (condition) {
    case 'clear':
    case 'partly-cloudy':
      return isDay ? 'sun' : 'night';
    case 'cloudy':
    case 'fog':
      return 'cloud';
    case 'snow':
      return 'snow';
    case 'thunder':
      return 'storm';
    default:
      return 'rain';
  }
}

/** True for anything you would want a coat or umbrella for. */
export function isWet(condition: WeatherCondition): boolean {
  return condition === 'drizzle' || condition === 'rain' || condition === 'heavy-rain' || condition === 'sleet' || condition === 'snow' || condition === 'thunder';
}

interface WeatherIconProps {
  condition: WeatherCondition;
  /** Night-time swaps sun for moon. Defaults to day. */
  isDay?: boolean;
  size?: number;
  /** Tint by condition (default). Pass false to inherit the surrounding text colour. */
  tinted?: boolean;
  /** Accessible name; omit when the condition is also written out next to the icon. */
  label?: string;
  className?: string;
}

/** A lucide icon for a `WeatherCondition`, tinted from the design tokens (no stylesheet needed). */
export function WeatherIcon({ condition, isDay = true, size = 24, tinted = true, label, className }: WeatherIconProps) {
  const entry = ICONS[condition] ?? ICONS.cloudy;
  const Icon = isDay ? entry.day : entry.night;
  return (
    <Icon
      size={size}
      strokeWidth={size >= 40 ? 1.5 : 1.75}
      className={className}
      style={tinted ? { color: TONE_COLOR[weatherTone(condition, isDay)], flex: 'none' } : { flex: 'none' }}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    />
  );
}
