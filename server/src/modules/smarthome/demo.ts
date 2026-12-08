/**
 * Demo mode: a simulated Home Assistant inside the Homewick process.
 *
 * The fake Home Assistant used by the tests (./fake) is started on loopback with a fixed
 * token, and the saved connection always points at it (its port changes at every start). The
 * meter, solar and battery wander a little so the dashboard looks alive. Changing or removing
 * the connection is refused: a demo never talks to a real house. See core/demo.ts.
 */
import type { FastifyInstance } from 'fastify';
import { httpError } from '../../core/util.js';
import { startFakeHomeAssistant, type FakeHomeAssistant } from './fake/server.js';
import type { Runtime } from './runtime.js';

export const SIMULATED_HA_TOKEN = 'demo-simulated-home-assistant';
const LIFE_MS = 15_000;

export async function startSimulatedHouse(app: FastifyInstance, rt: Runtime): Promise<FakeHomeAssistant> {
  const ha = await startFakeHomeAssistant({ token: SIMULATED_HA_TOKEN, host: '127.0.0.1', port: 0 });
  rt.store.setAddress(ha.url);
  rt.store.setToken(SIMULATED_HA_TOKEN);
  rt.store.setKv('houseName', 'Hazel Cottage (simulated)');
  rt.connect();

  // A little life: the house's use wanders, the sun goes in and out.
  let step = 0;
  const timer = setInterval(() => {
    step++;
    const house = 380 + Math.round(120 * Math.sin(step / 7) + 40 * Math.sin(step / 2.3));
    const solar = Math.max(0, 1500 + Math.round(400 * Math.sin(step / 11)));
    ha.set('sensor.smart_meter_electricity_power', String(house));
    ha.set('sensor.solar_power', String(solar));
    ha.set('sensor.grid_power', String(house + 900 - solar));
  }, LIFE_MS);
  timer.unref();

  // The connection belongs to the demo: nobody may point it anywhere else, or take it away.
  app.addHook('onRequest', async (req) => {
    const url = req.url.split('?')[0];
    if (url === '/api/smarthome/connection' || url === '/api/smarthome/connection/test') {
      if (req.method !== 'GET') throw httpError(403, 'demo', 'This demo household uses a simulated Home Assistant, so the connection cannot be changed.');
    }
  });

  app.addHook('onClose', async () => {
    clearInterval(timer);
    await ha.stop();
  });
  return ha;
}
