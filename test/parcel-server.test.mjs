// Starts the real parcel-mcp over stdio and speaks MCP to it. Needs the
// servers' node_modules (CI installs them before running this file); skipped
// otherwise. No network: the only tool called is refused for a missing key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const servers = fileURLToPath(new URL('../mcp_hub/servers/', import.meta.url));
const entry = `${servers}parcel-mcp/server.mjs`;
const installed = existsSync(`${servers}node_modules/@modelcontextprotocol/server`);
const skip = !installed && 'servers not installed';

function start(env) {
  const child = spawn(process.execPath, [entry], { env: { PATH: process.env.PATH, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  let stderr = '';
  const waiting = new Map();
  child.stderr.on('data', (d) => { stderr += d; });
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
    }
  });
  let id = 0;
  const request = (method, params) => {
    const n = ++id;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
    return new Promise((resolve) => waiting.set(n, resolve));
  };
  const init = async () => {
    const r = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    return r;
  };
  return { child, request, init, stderr: () => stderr };
}

test('parcel-mcp serves its three tools with the documented inputs', { skip, timeout: 20_000 }, async () => {
  const s = start({ PARCEL_API_KEY: 'test-parcel-secret' });
  try {
    const init = await s.init();
    assert.equal(init.result.serverInfo.name, 'parcel-mcp');
    const { result } = await s.request('tools/list', {});
    const tools = Object.fromEntries(result.tools.map((t) => [t.name, t]));
    assert.deepEqual(Object.keys(tools).sort(), ['add_delivery', 'list_deliveries', 'search_carriers']);
    assert.deepEqual(Object.keys(tools.list_deliveries.inputSchema.properties).sort(), ['filter_mode', 'max_events']);
    assert.deepEqual(
      Object.keys(tools.add_delivery.inputSchema.properties).sort(),
      ['carrier_code', 'description', 'email', 'language', 'postcode', 'send_push_confirmation', 'tracking_number'],
    );
    assert.deepEqual(tools.add_delivery.inputSchema.required.sort(), ['carrier_code', 'description', 'tracking_number']);
    assert.equal(tools.list_deliveries.annotations.readOnlyHint, true);
    assert.equal(tools.search_carriers.annotations.readOnlyHint, true);
    assert.equal(tools.add_delivery.annotations.readOnlyHint, false);
    assert.equal(tools.add_delivery.annotations.destructiveHint, false);
    assert.doesNotMatch(s.stderr(), /test-parcel-secret/);
  } finally {
    s.child.kill();
  }
});

test('parcel-mcp without a key says so instead of calling Parcel', { skip, timeout: 20_000 }, async () => {
  const s = start({});
  try {
    await s.init();
    const r = await s.request('tools/call', { name: 'list_deliveries', arguments: {} });
    assert.equal(r.result.isError, true);
    assert.match(r.result.content[0].text, /PARCEL_API_KEY/);
    assert.match(s.stderr(), /not configured/);
  } finally {
    s.child.kill();
  }
});
