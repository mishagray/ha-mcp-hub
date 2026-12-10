import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedConfig } from '../mcp_hub/rootfs/opt/ha/seed.mjs';

function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-'));
  const example = path.join(dir, 'example.json');
  fs.writeFileSync(example, '{"example":true}');
  return { dir, example };
}

test('copies the example when mcp.json is missing', () => {
  const { dir, example } = tmp();
  const target = path.join(dir, 'mcp.json');
  assert.equal(seedConfig(target, example), true);
  assert.equal(fs.readFileSync(target, 'utf8'), '{"example":true}');
});

test('never overwrites an existing mcp.json', () => {
  const { dir, example } = tmp();
  const target = path.join(dir, 'mcp.json');
  fs.writeFileSync(target, '{"mine":1}');
  assert.equal(seedConfig(target, example), false);
  assert.equal(fs.readFileSync(target, 'utf8'), '{"mine":1}');
});

test('creates the parent directory if missing', () => {
  const { dir, example } = tmp();
  const target = path.join(dir, 'nested', 'mcp.json');
  assert.equal(seedConfig(target, example), true);
  assert.ok(fs.existsSync(target));
});
