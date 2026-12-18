import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  API_BASE,
  CARRIERS_URL,
  loadConfig,
  createParcel,
} from '../mcp_hub/servers/parcel-mcp/lib.mjs';

const KEY = 'test-parcel-key-0123456789';
const CARRIERS = {
  ups: { name: 'UPS' },
  usps: { name: 'USPS' },
  pholder: { name: 'Placeholder Delivery' },
  allied: { name: 'Allied Express', extra_required: 1 },
  apple: { name: 'Apple Store Orders', extra_required: 2 },
  blp: { name: 'Belpost', name_variations: { ru: 'Белпочта' } },
};
const DELIVERY = {
  carrier_code: 'ups',
  description: 'New keyboard',
  status_code: 4,
  tracking_number: '1Z999AA10123456784',
  events: [
    { event: 'Out for delivery', date: '2026-12-17 08:00', location: 'Oakland, CA' },
    { event: 'Arrived at facility', date: '2026-12-16 22:00' },
    { event: 'Departed facility', date: '2026-12-16 12:00' },
    { event: 'Label created', date: '2026-12-15 09:00' },
  ],
  date_expected: '2026-12-17',
  timestamp_expected: 1797523200,
};

const json = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

// Routes by URL; records every call so tests can assert what was (not) sent.
function fakeFetch(routes = {}) {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
    const path = url.split('?')[0];
    const route = routes[path];
    if (route instanceof Error) throw route;
    if (typeof route === 'function') return route(url, init);
    if (route) return route;
    if (path === CARRIERS_URL) return json(200, CARRIERS);
    if (path === `${API_BASE}/deliveries/`) return json(200, { success: true, deliveries: [DELIVERY] });
    if (path === `${API_BASE}/add-delivery/`) return json(200, { success: true });
    throw new Error(`unexpected fetch ${url}`);
  };
  f.calls = calls;
  f.to = (path) => calls.filter((c) => c.url.split('?')[0] === path);
  return f;
}

function clock(start = 1_000_000) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  return now;
}

const configured = () => loadConfig({ PARCEL_API_KEY: KEY });

test('loadConfig reads and trims the key, and reports it missing when blank', () => {
  assert.deepEqual(loadConfig({}).missing, ['PARCEL_API_KEY']);
  assert.deepEqual(loadConfig({ PARCEL_API_KEY: '   ' }).missing, ['PARCEL_API_KEY']);
  const c = loadConfig({ PARCEL_API_KEY: `  ${KEY}\n` });
  assert.equal(c.apiKey, KEY);
  assert.deepEqual(c.missing, []);
});

test('listDeliveries refuses without a key and sends nothing', async () => {
  const f = fakeFetch();
  const r = await createParcel({ config: loadConfig({}), fetchImpl: f }).listDeliveries({});
  assert.equal(r.ok, false);
  assert.match(r.error, /PARCEL_API_KEY/);
  assert.equal(f.to(`${API_BASE}/deliveries/`).length, 0);
});

test('listDeliveries calls the deliveries endpoint with the key header and no redirects', async () => {
  const f = fakeFetch();
  const r = await createParcel({ config: configured(), fetchImpl: f }).listDeliveries({ filter_mode: 'active' });
  assert.equal(r.ok, true);
  const [call] = f.to(`${API_BASE}/deliveries/`);
  assert.equal(call.url, `${API_BASE}/deliveries/?filter_mode=active`);
  assert.equal(call.init.headers['api-key'], KEY);
  assert.equal(call.init.redirect, 'error');
  assert.ok(call.init.signal, 'has a timeout signal');
});

test('listDeliveries defaults to recent', async () => {
  const f = fakeFetch();
  await createParcel({ config: configured(), fetchImpl: f }).listDeliveries({});
  assert.equal(f.to(`${API_BASE}/deliveries/`)[0].url, `${API_BASE}/deliveries/?filter_mode=recent`);
});

test('listDeliveries rejects an unknown filter_mode without a request', async () => {
  const f = fakeFetch();
  const r = await createParcel({ config: configured(), fetchImpl: f }).listDeliveries({ filter_mode: 'all' });
  assert.equal(r.ok, false);
  assert.match(r.error, /active.*recent/);
  assert.equal(f.calls.length, 0);
});

test('listDeliveries labels status, names the carrier and keeps the newest events', async () => {
  const f = fakeFetch();
  const r = await createParcel({ config: configured(), fetchImpl: f }).listDeliveries({ max_events: 2 });
  const [d] = r.deliveries;
  assert.equal(d.status, 'out for delivery');
  assert.equal(d.status_code, 4);
  assert.equal(d.carrier, 'UPS');
  assert.equal(d.carrier_code, 'ups');
  assert.equal(d.tracking_number, '1Z999AA10123456784');
  assert.equal(d.description, 'New keyboard');
  assert.equal(d.date_expected, '2026-12-17');
  assert.equal(d.expected_at, new Date(1797523200 * 1000).toISOString());
  assert.equal(d.event_count, 4);
  assert.deepEqual(d.events.map((e) => e.event), ['Out for delivery', 'Arrived at facility']);
  assert.equal(r.count, 1);
  assert.equal(r.filter_mode, 'recent');
});

test('the public carrier list is fetched without the API key', async () => {
  const f = fakeFetch();
  await createParcel({ config: configured(), fetchImpl: f }).listDeliveries({});
  const [call] = f.to(CARRIERS_URL);
  assert.ok(call, 'carrier list fetched');
  assert.equal(call.init.headers?.['api-key'], undefined);
  assert.equal(call.init.redirect, 'error');
});

test('listDeliveries still works when the carrier list is down, showing codes', async () => {
  const f = fakeFetch({ [CARRIERS_URL]: new Error('down') });
  const r = await createParcel({ config: configured(), fetchImpl: f }).listDeliveries({});
  assert.equal(r.ok, true);
  assert.equal(r.deliveries[0].carrier, 'ups');
});

test('listDeliveries serves a repeat from a 3-minute cache, then fetches again', async () => {
  const f = fakeFetch();
  const now = clock();
  const p = createParcel({ config: configured(), fetchImpl: f, now });
  const first = await p.listDeliveries({});
  assert.equal(first.cached, false);
  now.advance(60_000);
  const second = await p.listDeliveries({});
  assert.equal(second.cached, true);
  assert.equal(second.cache_age_seconds, 60);
  assert.equal(f.to(`${API_BASE}/deliveries/`).length, 1);
  now.advance(121_000);
  const third = await p.listDeliveries({});
  assert.equal(third.cached, false);
  assert.equal(f.to(`${API_BASE}/deliveries/`).length, 2);
});

test('the cache is kept per filter_mode', async () => {
  const f = fakeFetch();
  const p = createParcel({ config: configured(), fetchImpl: f, now: clock() });
  await p.listDeliveries({ filter_mode: 'recent' });
  await p.listDeliveries({ filter_mode: 'active' });
  assert.equal(f.to(`${API_BASE}/deliveries/`).length, 2);
});

test('listDeliveries reports a local budget and refuses once it is spent', async () => {
  const f = fakeFetch();
  const now = clock();
  const p = createParcel({ config: configured(), fetchImpl: f, now, limits: { deliveries: 2 } });
  const a = await p.listDeliveries({});
  assert.deepEqual(
    { limit: a.rate_limit.limit, per: a.rate_limit.per, remaining_at_most: a.rate_limit.remaining_at_most },
    { limit: 2, per: 'hour', remaining_at_most: 1 },
  );
  now.advance(181_000);
  await p.listDeliveries({});
  now.advance(181_000);
  const c = await p.listDeliveries({});
  assert.equal(c.ok, false);
  assert.match(c.error, /hour/);
  assert.equal(f.to(`${API_BASE}/deliveries/`).length, 2);
});

test('a cached listing costs no budget', async () => {
  const f = fakeFetch();
  const p = createParcel({ config: configured(), fetchImpl: f, now: clock(), limits: { deliveries: 1 } });
  await p.listDeliveries({});
  const again = await p.listDeliveries({});
  assert.equal(again.ok, true);
  assert.equal(again.cached, true);
});

for (const [name, response, pattern] of [
  ['HTTP 401', json(401, {}), /rejected the API key/],
  ['HTTP 429', json(429, {}), /rate limit/i],
  ['success:false', json(200, { success: false, error_message: 'Invalid filter' }), /Invalid filter/],
  ['a non-JSON body', { ok: true, status: 200, json: async () => { throw new SyntaxError('bad'); } }, /not JSON/],
  ['a network error', new Error('ECONNRESET'), /Could not reach Parcel.*ECONNRESET/],
]) {
  test(`listDeliveries turns ${name} into an error and never echoes the key`, async () => {
    const f = fakeFetch({ [`${API_BASE}/deliveries/`]: response });
    const r = await createParcel({ config: configured(), fetchImpl: f }).listDeliveries({});
    assert.equal(r.ok, false);
    assert.match(r.error, pattern);
    assert.doesNotMatch(JSON.stringify(r), new RegExp(KEY));
  });
}

const ADD = { tracking_number: ' 1Z999AA10123456784 ', carrier_code: 'UPS', description: ' New keyboard ' };

test('addDelivery posts exactly the documented fields, trimmed, with defaults', async () => {
  const f = fakeFetch();
  const r = await createParcel({ config: configured(), fetchImpl: f }).addDelivery(ADD);
  assert.equal(r.ok, true);
  const [call] = f.to(`${API_BASE}/add-delivery/`);
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.headers['api-key'], KEY);
  assert.equal(call.init.redirect, 'error');
  assert.deepEqual(call.body, {
    tracking_number: '1Z999AA10123456784',
    carrier_code: 'ups',
    description: 'New keyboard',
    language: 'en',
    send_push_confirmation: false,
  });
  assert.equal(r.added.carrier, 'UPS');
  assert.match(r.note, /No data available/);
  assert.equal(r.rate_limit.per, 'day');
  assert.equal(r.rate_limit.remaining_at_most, 19);
});

test('addDelivery refuses an unknown carrier without spending a request', async () => {
  const f = fakeFetch();
  const r = await createParcel({ config: configured(), fetchImpl: f }).addDelivery({ ...ADD, carrier_code: 'nope' });
  assert.equal(r.ok, false);
  assert.match(r.error, /search_carriers/);
  assert.equal(f.to(`${API_BASE}/add-delivery/`).length, 0);
});

test('addDelivery refuses when the carrier list cannot be checked', async () => {
  const f = fakeFetch({ [CARRIERS_URL]: new Error('down') });
  const r = await createParcel({ config: configured(), fetchImpl: f }).addDelivery(ADD);
  assert.equal(r.ok, false);
  assert.match(r.error, /carrier list/);
  assert.equal(f.to(`${API_BASE}/add-delivery/`).length, 0);
});

test('addDelivery requires a postcode or email when the carrier does', async () => {
  const f = fakeFetch();
  const p = createParcel({ config: configured(), fetchImpl: f });
  const a = await p.addDelivery({ ...ADD, carrier_code: 'allied' });
  assert.match(a.error, /Allied Express requires a postcode/);
  const b = await p.addDelivery({ ...ADD, carrier_code: 'apple' });
  assert.match(b.error, /Apple Store Orders requires an email/);
  assert.equal(f.to(`${API_BASE}/add-delivery/`).length, 0);
  const ok = await p.addDelivery({ ...ADD, carrier_code: 'apple', email: 'me@example.com' });
  assert.equal(ok.ok, true);
  assert.equal(f.to(`${API_BASE}/add-delivery/`)[0].body.email, 'me@example.com');
});

test('addDelivery validates its fields locally', async () => {
  const f = fakeFetch();
  const p = createParcel({ config: configured(), fetchImpl: f });
  for (const [args, pattern] of [
    [{ ...ADD, tracking_number: '  ' }, /tracking_number/],
    [{ ...ADD, description: '' }, /description/],
    [{ ...ADD, language: 'english' }, /language/],
    [{ ...ADD, carrier_code: 'apple', email: 'not-an-email' }, /email/],
  ]) {
    const r = await p.addDelivery(args);
    assert.equal(r.ok, false, JSON.stringify(args));
    assert.match(r.error, pattern);
  }
  assert.equal(f.to(`${API_BASE}/add-delivery/`).length, 0);
});

test('addDelivery accepts a placeholder and passes language and push through', async () => {
  const f = fakeFetch();
  const r = await createParcel({ config: configured(), fetchImpl: f })
    .addDelivery({ tracking_number: 'gift', carrier_code: 'pholder', description: 'Gift', language: 'DE', send_push_confirmation: true });
  assert.equal(r.ok, true);
  const { body } = f.to(`${API_BASE}/add-delivery/`)[0];
  assert.equal(body.language, 'de');
  assert.equal(body.send_push_confirmation, true);
});

test('a failed add still counts against the daily budget, as Parcel counts it', async () => {
  const f = fakeFetch({ [`${API_BASE}/add-delivery/`]: json(200, { success: false, error_message: 'Unknown format' }) });
  const p = createParcel({ config: configured(), fetchImpl: f, limits: { add: 1 } });
  const a = await p.addDelivery(ADD);
  assert.match(a.error, /Unknown format/);
  const b = await p.addDelivery(ADD);
  assert.equal(b.ok, false);
  assert.match(b.error, /day/);
  assert.equal(f.to(`${API_BASE}/add-delivery/`).length, 1);
});

test('a successful add drops the cached listings', async () => {
  const f = fakeFetch();
  const p = createParcel({ config: configured(), fetchImpl: f, now: clock() });
  await p.listDeliveries({});
  await p.addDelivery(ADD);
  const after = await p.listDeliveries({});
  assert.equal(after.cached, false);
  assert.equal(f.to(`${API_BASE}/deliveries/`).length, 2);
});

test('addDelivery refuses without a key', async () => {
  const f = fakeFetch();
  const r = await createParcel({ config: loadConfig({}), fetchImpl: f }).addDelivery(ADD);
  assert.match(r.error, /PARCEL_API_KEY/);
  assert.equal(f.to(`${API_BASE}/add-delivery/`).length, 0);
});

test('searchCarriers works without a key and matches code, name and other-language names', async () => {
  const f = fakeFetch();
  const p = createParcel({ config: loadConfig({}), fetchImpl: f });
  assert.deepEqual((await p.searchCarriers({ query: 'UPS' })).carriers.map((c) => c.code), ['ups']);
  assert.deepEqual((await p.searchCarriers({ query: 'usp' })).carriers.map((c) => c.code), ['usps']);
  assert.deepEqual((await p.searchCarriers({ query: 'apple' })).carriers, [{ code: 'apple', name: 'Apple Store Orders', requires: 'email' }]);
  assert.deepEqual((await p.searchCarriers({ query: 'Белпочта' })).carriers.map((c) => c.code), ['blp']);
  assert.equal((await p.searchCarriers({ query: 'allied' })).carriers[0].requires, 'postcode');
  assert.equal(f.to(CARRIERS_URL).length, 1, 'the list is cached');
});

test('searchCarriers sorts by name, limits results and reports the total', async () => {
  const r = await createParcel({ config: loadConfig({}), fetchImpl: fakeFetch() }).searchCarriers({ limit: 2 });
  assert.equal(r.total, 6);
  assert.equal(r.count, 2);
  assert.deepEqual(r.carriers.map((c) => c.name), ['Allied Express', 'Apple Store Orders']);
});

test('searchCarriers reports a carrier list outage as an error', async () => {
  const r = await createParcel({ config: loadConfig({}), fetchImpl: fakeFetch({ [CARRIERS_URL]: json(503, {}) }) })
    .searchCarriers({ query: 'ups' });
  assert.equal(r.ok, false);
  assert.match(r.error, /carrier list/);
});
