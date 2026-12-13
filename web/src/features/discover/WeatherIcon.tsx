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
import clsx from 'clsx';
import type { WeatherCondition } from '@homewick/shared';

const ICONS: Record<WeatherCondition, LucideIcon> = {
  clear: Sun,
  'partly-cloudy': CloudSun,
  cloudy: Cloud,
  fog: CloudFog,
  drizzle: CloudDrizzle,
  rain: CloudRain,
  'heavy-rain': CloudRainWind,
  snow: CloudSnow,
  sleet: CloudHail,
  thunder: CloudLightning,
};

const NIGHT_ICONS: Partial<Record<WeatherCondition, LucideIcon>> = {
  clear: Moon,
  'partly-cloudy': CloudMoon,
};

/** Colour family, styled from tokens in discover.css (`.dsc-wx--sun` etc.). */
const TONE: Record<WeatherCondition, 'sun' | 'cloud' | 'wet' | 'cold' | 'storm'> = {
  clear: 'sun',
  'partly-cloudy': 'sun',
  cloudy: 'cloud',
  fog: 'cloud',
  drizzle: 'wet',
  rain: 'wet',
  'heavy-rain': 'wet',
  snow: 'cold',
  sleet: 'cold',
  thunder: 'storm',
};

/** Maps a `WeatherCondition` to a lucide icon. Decorative unless `title` is given. */
export function WeatherIcon({ condition, size = 22, night = false, title, className }: { condition: WeatherCondition; size?: number; night?: boolean; title?: string; className?: string }) {
  const Icon = (night && NIGHT_ICONS[condition]) || ICONS[condition] || Cloud;
  const tone = night && condition === 'clear' ? 'cloud' : (TONE[condition] ?? 'cloud');
  return (
    <span className={clsx('dsc-wx', `dsc-wx--${tone}`, className)} role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : true}>
      <Icon size={size} strokeWidth={2} />
    </span>
  );
}
