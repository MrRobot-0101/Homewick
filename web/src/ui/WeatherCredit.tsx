import clsx from 'clsx';
import type { WeatherForecast } from '@homewick/shared';

/**
 * Who the forecast came from ("Weather data from MET Norway, CC BY 4.0"). The provider's licence asks for it
 * wherever the forecast is shown. `link` is off on the wall display, where nobody can follow a link.
 */
export function WeatherCredit({ forecast, className, link = true }: { forecast: WeatherForecast | null | undefined; className?: string; link?: boolean }) {
  const a = forecast?.attribution;
  if (!a) return null;
  const text = a.licence ? `${a.text} (${a.licence})` : a.text;
  return (
    <span className={clsx('weather-credit', className)}>
      {link ? (
        <a href={a.url} target="_blank" rel="noreferrer noopener">
          {text}
        </a>
      ) : (
        text
      )}
    </span>
  );
}
