// Preloaded into the test server (node --import).
//  - The one outside data service the home screens ask for on their own (the bank holiday list) is answered
//    here with an empty list, so the app behaves as it does online without the test needing the internet.
//  - Any other attempt to reach a machine other than this one is refused and written to the log with a marker,
//    which the test fixture reads at the end and fails on.
import net from 'node:net';

const isLocal = (host) => !host || host === 'localhost' || host === '::1' || host === '0.0.0.0' || /^127\./.test(host);
const original = net.Socket.prototype.connect;

net.Socket.prototype.connect = function (...args) {
  const first = args[0];
  const options = Array.isArray(first) ? first[0] : first;
  let host;
  if (options && typeof options === 'object') {
    if (options.path) return original.apply(this, args);
    host = options.host;
  }
  if (!isLocal(host)) {
    console.error(`E2E_BLOCKED_OUTBOUND ${host}`);
    const error = new Error(`Outbound connection to ${host} refused by the test harness`);
    process.nextTick(() => this.destroy(error));
    return this;
  }
  return original.apply(this, args);
};

const realFetch = globalThis.fetch;
const emptyBankHolidays = {
  'england-and-wales': { division: 'england-and-wales', events: [] },
  scotland: { division: 'scotland', events: [] },
  'northern-ireland': { division: 'northern-ireland', events: [] },
};

globalThis.fetch = async function (input, init) {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.hostname === 'www.gov.uk' && url.pathname === '/bank-holidays.json') {
    return new Response(JSON.stringify(emptyBankHolidays), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (!isLocal(url.hostname)) {
    console.error(`E2E_BLOCKED_OUTBOUND ${url.hostname}`);
    throw new TypeError(`Outbound request to ${url.hostname} refused by the test harness`);
  }
  return realFetch(input, init);
};
