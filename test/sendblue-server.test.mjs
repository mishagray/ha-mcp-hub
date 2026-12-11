// Starts the real sendblue-mcp over stdio and speaks MCP to it. Needs the
// servers' node_modules (CI installs them before running this file); skipped
// otherwise. No network: the only call made is refused by the allowlist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const servers = fileURLToPath(new URL('../mcp_hub/servers/', import.meta.url));
const entry = `${servers}sendblue-mcp/server.mjs`;
const installed = existsSync(`${servers}node_modules/@modelcontextprotocol/server`);

function rpc(child) {
  let buf = '';
  const waiting = new Map();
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
  return {
    request(method, params) {
      const n = ++id;
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
      return new Promise((resolve) => waiting.set(n, resolve));
    },
    notify(method, params) { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'); },
  };
}

test('sendblue-mcp serves exactly two tools and refuses a number off the allowlist', { skip: !installed && 'servers not installed', timeout: 20_000 }, async () => {
  const child = spawn(process.execPath, [entry], {
    env: {
      PATH: process.env.PATH,
      SENDBLUE_API_KEY_ID: 'test-key', SENDBLUE_API_SECRET_KEY: 'test-secret',
      SENDBLUE_ALLOWED_NUMBERS: '+14155550123', SENDBLUE_FROM_NUMBER: '+14155550100',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });
  try {
    const c = rpc(child);
    const init = await c.request('initialize', {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' },
    });
    assert.equal(init.result.serverInfo.name, 'sendblue-mcp');
    c.notify('notifications/initialized', {});

    const list = await c.request('tools/list', {});
    assert.deepEqual(list.result.tools.map((t) => t.name).sort(), ['list_allowed_numbers', 'send_text']);
    const send = list.result.tools.find((t) => t.name === 'send_text');
    assert.deepEqual(Object.keys(send.inputSchema.properties).sort(), ['message', 'to']);

    const allowed = await c.request('tools/call', { name: 'list_allowed_numbers', arguments: {} });
    assert.deepEqual(allowed.result.structuredContent.allowed_numbers, ['+14155550123']);

    const refused = await c.request('tools/call', { name: 'send_text', arguments: { to: '+14155559999', message: 'hi' } });
    assert.equal(refused.result.isError, true);
    assert.match(refused.result.content[0].text, /not on the allowlist/);

    assert.doesNotMatch(stderr, /test-secret/);
  } finally {
    child.kill();
  }
});
