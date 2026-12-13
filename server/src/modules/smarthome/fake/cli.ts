/**
 * Run the fake Home Assistant on its own, to look at the Smart home pages without a real house:
 *
 *   cd server && node --import tsx src/modules/smarthome/fake/cli.ts --port 8169 --token my-test-token --live
 *
 * Then connect Homewick to http://localhost:8169 with that token.
 *
 * A second, unauthenticated port (--control, default port + 1) drives the house from a script:
 *   POST /set    {"entity_id":"binary_sensor.front_door","state":"on","attributes":{}}
 *   POST /drop   cut every socket          POST /refuse {"refuse":true}   POST /down {"down":true}
 *   POST /slow {"ms":10000}   answer service calls late    POST /ignore {"ignore":true}   accept service calls but change nothing (a device that never confirms)
 *   GET  /calls  every service call received so far
 * It listens on 127.0.0.1 only. Development and tests only — never part of a running Homewick.
 */
import http from 'node:http';
import { startFakeHomeAssistant } from './server.js';

const arg = (name: string, fallback: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const port = Number(arg('port', '8169'));
const controlPort = Number(arg('control', String(port + 1)));
const ha = await startFakeHomeAssistant({ port, token: arg('token', 'fake-long-lived-token'), host: arg('host', '127.0.0.1') });

if (process.argv.includes('--live')) {
  // A little life: the meter wanders, the sun goes in and out.
  let step = 0;
  const timer = setInterval(() => {
    step++;
    const house = 380 + Math.round(120 * Math.sin(step / 7) + 40 * Math.sin(step / 2.3));
    const solar = Math.max(0, 1700 + Math.round(400 * Math.sin(step / 11)));
    const battery = 900;
    ha.set('sensor.smart_meter_electricity_power', String(house));
    ha.set('sensor.solar_power', String(solar));
    ha.set('sensor.grid_power', String(house + battery - solar));
    if (step % 10 === 0) {
      const used = Number(ha.get('sensor.smart_meter_electricity_today')?.state ?? 6.42) + 0.01;
      ha.set('sensor.smart_meter_electricity_today', used.toFixed(2));
    }
  }, 3_000);
  timer.unref();
}

const control = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => {
    let body: { entity_id?: string; state?: string; attributes?: Record<string, unknown>; refuse?: boolean; down?: boolean } = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    } catch {
      /* treated as empty */
    }
    const send = (status: number, out: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out));
    };
    const path = (req.url ?? '/').split('?')[0];
    if (req.method === 'GET' && path === '/calls') return send(200, ha.calls);
    if (req.method === 'GET' && path === '/state') return send(200, ha.get(new URL(req.url ?? '/', 'http://x').searchParams.get('entity_id') ?? '') ?? null);
    if (req.method !== 'POST') return send(404, { error: 'not_found' });
    if (path === '/set' && typeof body.entity_id === 'string' && typeof body.state === 'string') {
      ha.set(body.entity_id, body.state, body.attributes);
      return send(200, ha.get(body.entity_id));
    }
    if (path === '/drop') {
      ha.dropSockets();
      return send(200, { ok: true });
    }
    if (path === '/refuse') {
      ha.refuseSockets(Boolean(body.refuse));
      return send(200, { ok: true });
    }
    if (path === '/down') {
      ha.setDown(Boolean(body.down));
      return send(200, { ok: true });
    }
    if (path === '/slow') {
      // Answer service calls only after this many milliseconds (0 = straight away).
      ha.slowServices(Number((body as { ms?: number }).ms) || 0);
      return send(200, { ok: true });
    }
    if (path === '/ignore') {
      // Accept service calls but change nothing: the device "never answers".
      ha.ignoreServices(Boolean((body as { ignore?: boolean }).ignore));
      return send(200, { ok: true });
    }
    return send(404, { error: 'not_found' });
  });
});
control.listen(controlPort, '127.0.0.1');

console.log(`Fake Home Assistant on ${ha.url} (control on http://127.0.0.1:${controlPort})`);

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    control.close();
    void ha.stop().then(() => process.exit(0));
  });
}
