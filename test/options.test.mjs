import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildHubEnv, missingVars, HUB_MANAGED } from '../mcp_hub/rootfs/opt/ha/options.mjs';

const hash = (pw) => 'H:' + pw;
const base = () => ({
  external_url: 'https://mcp.voxability.com',
  password: 'pw',
  trusted_proxies: '172.30.32.0/23',
  two_factor: false,
  env: [{ name: 'IMAP_GMAIL_PASSWORD', value: 'x' }],
});
const withOpts = (o) => ({ ...base(), ...o });

test('basic options map to hub env', () => {
  assert.deepEqual(buildHubEnv(base(), hash), {
    EXTERNAL_URL: 'https://mcp.voxability.com',
    PASSWORD_HASH: 'H:pw',
    TRUSTED_PROXIES: '172.30.32.0/23',
    TWO_FACTOR: 'off',
    IMAP_GMAIL_PASSWORD: 'x',
  });
});

test('trailing slash on external_url is stripped', () => {
  const env = buildHubEnv(withOpts({ external_url: 'https://mcp.voxability.com/' }), hash);
  assert.equal(env.EXTERNAL_URL, 'https://mcp.voxability.com');
});

test('external_url with a path is rejected', () => {
  assert.throws(() => buildHubEnv(withOpts({ external_url: 'https://x.example/hub' }), hash), /external_url/);
});

test('non-https external_url is rejected', () => {
  assert.throws(() => buildHubEnv(withOpts({ external_url: 'http://x.example' }), hash), /external_url/);
});

test('empty password is rejected', () => {
  assert.throws(() => buildHubEnv(withOpts({ password: '' }), hash), /password/);
});

test('two_factor with secret sets totp vars', () => {
  const env = buildHubEnv(withOpts({ two_factor: true, totp_secret: 'S' }), hash);
  assert.equal(env.TWO_FACTOR, 'totp');
  assert.equal(env.TOTP_SECRET, 'S');
});

test('two_factor without secret is rejected', () => {
  assert.throws(() => buildHubEnv(withOpts({ two_factor: true }), hash), /totp_secret/);
});

test('env entry using a hub-managed name is rejected', () => {
  assert.ok(HUB_MANAGED.includes('PORT'));
  assert.throws(() => buildHubEnv(withOpts({ env: [{ name: 'PORT', value: '1' }] }), hash), /PORT/);
});

test('invalid env name is rejected', () => {
  assert.throws(() => buildHubEnv(withOpts({ env: [{ name: 'imap-pw', value: '1' }] }), hash), /imap-pw/);
});

test('duplicate env name is rejected', () => {
  const env = [{ name: 'IMAP_X', value: '1' }, { name: 'IMAP_X', value: '2' }];
  assert.throws(() => buildHubEnv(withOpts({ env }), hash), /IMAP_X/);
});

test('empty env value is kept', () => {
  const env = buildHubEnv(withOpts({ env: [{ name: 'IMAP_X', value: '' }] }), hash);
  assert.equal(env.IMAP_X, '');
});

test('missing env option is treated as empty list', () => {
  const o = base();
  delete o.env;
  assert.equal(buildHubEnv(o, hash).TWO_FACTOR, 'off');
});

test('missingVars lists undefined references once, sorted', () => {
  assert.deepEqual(missingVars('{"a":"${A}","b":"${B}","c":"${A}","d":"${C}"}', { A: '1' }), ['B', 'C']);
});
