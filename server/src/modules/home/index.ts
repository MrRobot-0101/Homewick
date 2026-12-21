import { warnIfDataProxyIgnored } from '../../core/data-proxy.js';
import type { HomewickModule } from '../../core/types.js';
import { binMigrations, registerBins } from './bins.js';
import { councilMigrations, registerCouncil } from './council/index.js';
import { noticeMigrations } from './council/notices.js';
import { registerGeocode } from './geocode.js';
import { holidayMigrations, registerHolidays } from './holidays.js';
import { registerWeather, weatherMigrations } from './weather.js';

/**
 * Home: the things about the house itself — the weather outside, which bins go
 * out when (entered by hand, or fetched from the council — see ./council), and
 * bank / school holidays. Topics: `weather`, `bins`, `holidays`.
 */
const mod: HomewickModule = {
  name: 'home',
  migrations: [...weatherMigrations, ...binMigrations, ...holidayMigrations, ...councilMigrations, ...noticeMigrations],
  register(app) {
    warnIfDataProxyIgnored(app);
    registerWeather(app);
    registerGeocode(app);
    const bins = registerBins(app);
    registerCouncil(app, bins);
    registerHolidays(app);
  },
};

export default mod;
