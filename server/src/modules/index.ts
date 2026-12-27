import type { HomewickModule } from '../core/types.js';
import calendar from './calendar/index.js';
import lists from './lists/index.js';
import chores from './chores/index.js';
import photos from './photos/index.js';
import home from './home/index.js';
import discover from './discover/index.js';
import notifications from './notifications/index.js';
import location from './location/index.js';
import assistant from './assistant/index.js';
import renewals from './renewals/index.js';
import gcal from './gcal/index.js';
import attachments from './attachments/index.js';
import occasions from './occasions/index.js';
import pets from './pets/index.js';
import medicines from './medicines/index.js';
import trips from './trips/index.js';
import house from './house/index.js';
import money from './money/index.js';
import vehicles from './vehicles/index.js';
import meals from './meals/index.js';
import smarthome from './smarthome/index.js';
import guests from './guests/index.js';
import places from './places/index.js';
import integrations from './integrations/index.js';

/** Registration order matters only for migrations; services are resolved lazily. */
export const modules: HomewickModule[] = [guests, calendar, lists, chores, photos, home, discover, notifications, location, assistant, renewals, gcal, attachments, occasions, pets, medicines, trips, house, money, vehicles, meals, smarthome, places, integrations];
