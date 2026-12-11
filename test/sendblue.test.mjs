import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  API_BASE,
  normalizeNumber,
  parseAllowlist,
  loadConfig,
  createRateLimiter,
  sendText,
} from '../mcp_hub/servers/sendblue-mcp/lib.mjs';

test('normalizeNumber accepts E.164 and common US spellings', () => {
  assert.equal(normalizeNumber('+14155550123'), '+14155550123');
  assert.equal(normalizeNumber('+1 (415) 555-0123'), '+14155550123');
  assert.equal(normalizeNumber('415.555.0123'), '+14155550123');
  assert.equal(normalizeNumber('14155550123'), '+14155550123');
  assert.equal(normalizeNumber('+447700900123'), '+447700900123');
});

test('normalizeNumber rejects anything that is not a phone number', () => {
  for (const bad of ['', '555-0123', 'abc', '+0123456789', '+1415555012345678', 'mailto:x@y.z', '4155550123x']) {
    assert.equal(normalizeNumber(bad), null, bad);
  }
});

test('parseAllowlist normalizes entries and reports bad ones', () => {
  const { numbers, invalid } = parseAllowlist(' +1 415 555 0123, 4155550199 ,, nope ');
  assert.deepEqual([...numbers].sort(), ['+14155550123', '+14155550199']);
  assert.deepEqual(invalid, ['nope']);
});

test('parseAllowlist has no wildcard', () => {
  const { numbers, invalid } = parseAllowlist('*');
  assert.equal(numbers.size, 0);
  assert.deepEqual(invalid, ['*']);
});

test('loadConfig reads env and lists what is missing', () => {
  const c = loadConfig({});
  assert.deepEqual(c.missing, ['SENDBLUE_API_KEY_ID', 'SENDBLUE_API_SECRET_KEY', 'SENDBLUE_ALLOWED_NUMBERS', 'SENDBLUE_FROM_NUMBER']);
  assert.equal(c.maxPerHour, 20);
  const ok = loadConfig({
    SENDBLUE_API_KEY_ID: 'k', SENDBLUE_API_SECRET_KEY: 's',
    SENDBLUE_ALLOWED_NUMBERS: '+14155550123', SENDBLUE_FROM_NUMBER: '(415) 555-0100',
    SENDBLUE_MAX_PER_HOUR: '5',
  });
  assert.deepEqual(ok.missing, []);
  assert.equal(ok.fromNumber, '+14155550100');
  assert.equal(ok.maxPerHour, 5);
});

test('loadConfig treats an unparseable SENDBLUE_FROM_NUMBER as missing', () => {
  const c = loadConfig({ SENDBLUE_API_KEY_ID: 'k', SENDBLUE_API_SECRET_KEY: 's', SENDBLUE_ALLOWED_NUMBERS: '+14155550123', SENDBLUE_FROM_NUMBER: 'my line' });
  assert.deepEqual(c.missing, ['SENDBLUE_FROM_NUMBER']);
});

test('sendText refuses without a from number instead of letting Sendblue hang', async () => {
  const f = fakeFetch();
  const cfg = loadConfig({ SENDBLUE_API_KEY_ID: 'k', SENDBLUE_API_SECRET_KEY: 's', SENDBLUE_ALLOWED_NUMBERS: '+14155550123' });
  const r = await sendText({ config: cfg, to: '+14155550123', message: 'hi', fetchImpl: f, limiter: createRateLimiter(5, 1000) });
  assert.equal(r.ok, false);
  assert.match(r.error, /SENDBLUE_FROM_NUMBER/);
  assert.equal(f.calls.length, 0);
});

test('loadConfig ignores a nonsensical hourly cap', () => {
  assert.equal(loadConfig({ SENDBLUE_MAX_PER_HOUR: '-3' }).maxPerHour, 20);
  assert.equal(loadConfig({ SENDBLUE_MAX_PER_HOUR: 'lots' }).maxPerHour, 20);
});

test('rate limiter allows max per window, then refuses until it slides', () => {
  let now = 0;
  const rl = createRateLimiter(2, 1000, () => now);
  assert.equal(rl.take(), true);
  assert.equal(rl.take(), true);
  assert.equal(rl.take(), false);
  assert.equal(rl.remaining(), 0);
  now = 1001;
  assert.equal(rl.remaining(), 2);
  assert.equal(rl.take(), true);
});

const baseConfig = () => loadConfig({
  SENDBLUE_API_KEY_ID: 'kid', SENDBLUE_API_SECRET_KEY: 'secret',
  SENDBLUE_ALLOWED_NUMBERS: '+14155550123', SENDBLUE_FROM_NUMBER: '+14155550100',
});

function fakeFetch(response = { ok: true, status: 200, body: { status: 'QUEUED', message_handle: 'h1' } }) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    return { ok: response.ok, status: response.status, json: async () => response.body };
  };
  fn.calls = calls;
  return fn;
}

test('sendText refuses a number that is not on the allowlist, without any request', async () => {
  const f = fakeFetch();
  const r = await sendText({ config: baseConfig(), to: '+14155559999', message: 'hi', fetchImpl: f, limiter: createRateLimiter(5, 1000) });
  assert.equal(r.ok, false);
  assert.match(r.error, /not on the allowlist/);
  assert.equal(f.calls.length, 0);
});

test('sendText refuses an invalid number and an empty or oversized message', async () => {
  const f = fakeFetch();
  const cfg = baseConfig();
  const lim = createRateLimiter(5, 1000);
  assert.equal((await sendText({ config: cfg, to: 'x', message: 'hi', fetchImpl: f, limiter: lim })).ok, false);
  assert.equal((await sendText({ config: cfg, to: '+14155550123', message: '  ', fetchImpl: f, limiter: lim })).ok, false);
  assert.equal((await sendText({ config: cfg, to: '+14155550123', message: 'a'.repeat(2001), fetchImpl: f, limiter: lim })).ok, false);
  assert.equal(f.calls.length, 0);
});

test('sendText refuses when credentials are missing', async () => {
  const f = fakeFetch();
  const cfg = loadConfig({ SENDBLUE_ALLOWED_NUMBERS: '+14155550123' });
  const r = await sendText({ config: cfg, to: '+14155550123', message: 'hi', fetchImpl: f, limiter: createRateLimiter(5, 1000) });
  assert.equal(r.ok, false);
  assert.match(r.error, /SENDBLUE_API_KEY_ID/);
  assert.equal(f.calls.length, 0);
});

test('sendText posts exactly number, content and from_number to the fixed API', async () => {
  const f = fakeFetch();
  const r = await sendText({ config: baseConfig(), to: '(415) 555-0123', message: 'hello', fetchImpl: f, limiter: createRateLimiter(5, 1000) });
  assert.equal(r.ok, true);
  assert.equal(r.to, '+14155550123');
  assert.equal(r.status, 'QUEUED');
  assert.equal(f.calls.length, 1);
  const { url, init } = f.calls[0];
  assert.equal(url, `${API_BASE}/api/send-message`);
  assert.equal(API_BASE, 'https://api.sendblue.com');
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'error');
  assert.equal(init.headers['sb-api-key-id'], 'kid');
  assert.equal(init.headers['sb-api-secret-key'], 'secret');
  assert.deepEqual(JSON.parse(init.body), { number: '+14155550123', content: 'hello', from_number: '+14155550100' });
});

test('sendText counts against the hourly cap and stops at it', async () => {
  const f = fakeFetch();
  const lim = createRateLimiter(1, 3600_000);
  assert.equal((await sendText({ config: baseConfig(), to: '+14155550123', message: 'a', fetchImpl: f, limiter: lim })).ok, true);
  const r = await sendText({ config: baseConfig(), to: '+14155550123', message: 'b', fetchImpl: f, limiter: lim });
  assert.equal(r.ok, false);
  assert.match(r.error, /hourly limit/);
  assert.equal(f.calls.length, 1);
});

test('sendText reports an API error without echoing credentials', async () => {
  const f = fakeFetch({ ok: false, status: 400, body: { error_message: 'contact not verified' } });
  const r = await sendText({ config: baseConfig(), to: '+14155550123', message: 'hi', fetchImpl: f, limiter: createRateLimiter(5, 1000) });
  assert.equal(r.ok, false);
  assert.match(r.error, /400.*contact not verified/);
  assert.doesNotMatch(r.error, /secret/);
});

test('sendText reports a network failure as an error, not a throw', async () => {
  const f = async () => { throw new Error('ECONNRESET'); };
  const r = await sendText({ config: baseConfig(), to: '+14155550123', message: 'hi', fetchImpl: f, limiter: createRateLimiter(5, 1000) });
  assert.equal(r.ok, false);
  assert.match(r.error, /ECONNRESET/);
});
