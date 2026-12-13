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

type Tone = 'sun' | 'moon' | 'cloud' | 'rain' | 'snow' | 'storm';

const ICONS: Record<WeatherCondition, { day: LucideIcon; night: LucideIcon; tone: Tone }> = {
  clear: { day: Sun, night: Moon, tone: 'sun' },
  'partly-cloudy': { day: CloudSun, night: CloudMoon, tone: 'sun' },
  cloudy: { day: Cloud, night: Cloud, tone: 'cloud' },
  fog: { day: CloudFog, night: CloudFog, tone: 'cloud' },
  drizzle: { day: CloudDrizzle, night: CloudDrizzle, tone: 'rain' },
  rain: { day: CloudRain, night: CloudRain, tone: 'rain' },
  'heavy-rain': { day: CloudRainWind, night: CloudRainWind, tone: 'rain' },
  snow: { day: CloudSnow, night: CloudSnow, tone: 'snow' },
  sleet: { day: CloudHail, night: CloudHail, tone: 'snow' },
  thunder: { day: CloudLightning, night: CloudLightning, tone: 'storm' },
};

/** Conditions in which something is falling from the sky right now. */
export const WET: ReadonlySet<WeatherCondition> = new Set(['drizzle', 'rain', 'heavy-rain', 'snow', 'sleet', 'thunder']);

/**
 * A weather glyph for the wall display. Sized by the surrounding font size
 * (1em) so it scales with the display's type; tinted by mood via CSS
 * (`.wd-wicon--sun` etc. in display.css), never by hard-coded colour.
 */
export function WeatherIcon({ condition, isDay = true, className }: { condition: WeatherCondition; isDay?: boolean; className?: string }) {
  const entry = ICONS[condition] ?? ICONS.cloudy;
  const Icon = isDay ? entry.day : entry.night;
  const tone: Tone = entry.tone === 'sun' && !isDay ? 'moon' : entry.tone;
  return <Icon className={`wd-wicon wd-wicon--${tone}${className ? ` ${className}` : ''}`} strokeWidth={1.6} aria-hidden />;
}
