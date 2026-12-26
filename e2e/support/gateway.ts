import { createServer, request, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestServer } from './server.ts';

/**
 * How the gateway treats requests: pass them on; answer 502 as a proxy does while Homewick restarts; take them and
 * never answer, as when a cable is pulled out; or cut every connection.
 */
export type GatewayState = 'open' | '502' | 'silent' | 'cut';

export interface Gateway {
  url: string;
  /** Change how requests are treated. Live streams already open are dropped, except by 'silent', which only stops them. */
  become(state: GatewayState): void;
  /**
   * Serve the service worker as a newer version of Homewick would: with different contents. `gone` are files that only
   * the old version had: they are answered 404 until the app has asked about one (HEAD) and the browser has then fetched
   * the new worker. Browsers also look for a new worker by themselves, at moments a test cannot choose: until the app
   * has asked, they get the old one, as a new one could not install without the files it names.
   * `takesOverAfterMs`: how long the new worker waits when the page asks it to take over, as on a slow device.
   * `failsFirst`: the first request for the new worker gets no useful answer.
   */
  newVersion(gone?: RegExp, takesOverAfterMs?: number, failsFirst?: boolean): void;
  /** How often a browser has asked for the service worker. */
  workerRequests(): number;
  /** Live streams the server has accepted so far. */
  streams(): number;
  stop(): Promise<void>;
}

/** A small reverse proxy in front of the test server, like the one many households have. */
export async function startGateway(server: TestServer): Promise<Gateway> {
  let state: GatewayState = 'open';
  let workerNote = '';
  let gone: RegExp | null = null;
  let askedAbout = false;
  let refuseWorker = false;
  let workerRequests = 0;
  let streams = 0;
  const live = new Set<ServerResponse>();

  const gateway = createServer((req, res) => {
    if (req.url === '/sw.js') workerRequests++;
    if (state === '502') return void res.writeHead(502, { 'content-type': 'text/html' }).end('<h1>Bad gateway</h1>');
    if (state === 'silent') return;
    if (state === 'cut') return void req.socket.destroy();
    if (gone?.test(req.url ?? '')) {
      askedAbout ||= req.method === 'HEAD';
      return void res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"not_found"}');
    }
    const newer = req.url === '/sw.js' && workerNote !== '' && (!gone || askedAbout);
    if (newer && askedAbout && refuseWorker) {
      refuseWorker = false;
      return void res.writeHead(502, { 'content-type': 'text/html' }).end('<h1>Bad gateway</h1>');
    }
    if (newer && askedAbout) gone = null;
    const sent = { ...req.headers };
    if (newer) {
      // The note goes on the end of the plain file: not of a compressed copy, nor of "not changed".
      for (const name of ['accept-encoding', 'if-none-match', 'if-modified-since']) delete sent[name];
    }
    const upstream = request({ host: server.host, port: server.port, method: req.method, path: req.url, headers: sent }, (answer) => {
      if (newer && answer.statusCode === 200) {
        const { 'content-length': _length, etag: _etag, 'last-modified': _modified, ...headers } = answer.headers;
        res.writeHead(200, headers);
        answer.on('data', (d) => res.write(d));
        answer.on('end', () => res.end(workerNote));
        return;
      }
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      if (req.url === '/api/stream' && answer.statusCode === 200) {
        streams++;
        live.add(res);
        res.flushHeaders();
      }
      answer.on('data', (d) => {
        if (state !== 'silent') res.write(d);
      });
      answer.on('end', () => res.end());
      answer.on('error', () => res.destroy());
    });
    upstream.on('error', () => res.destroy());
    res.on('close', () => {
      live.delete(res);
      upstream.destroy();
    });
    req.pipe(upstream);
  });
  await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve));

  return {
    url: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`,
    become(next) {
      state = next;
      if (next === 'cut') gateway.closeAllConnections();
      else if (next !== 'silent') for (const res of live) res.destroy();
    },
    newVersion(files, takesOverAfterMs = 0, failsFirst = false) {
      refuseWorker = failsFirst;
      gone = files ?? null;
      askedAbout = false;
      // A slow device: the page has asked the new worker to take over, and it does so only later.
      const slow = `const now = self.skipWaiting.bind(self); self.skipWaiting = () => new Promise((done) => setTimeout(done, ${takesOverAfterMs})).then(now);\n`;
      workerNote = `\n// A newer version.\n${takesOverAfterMs ? slow : ''}`;
    },
    workerRequests: () => workerRequests,
    streams: () => streams,
    async stop() {
      gateway.closeAllConnections();
      await new Promise((resolve) => gateway.close(resolve));
    },
  };
}
