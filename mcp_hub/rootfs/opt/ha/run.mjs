// Container command for the Home Assistant App. Runs as root, then hands over to
// mcp-hub as the unprivileged `node` user (uid/gid 1000).
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { buildHubEnv, missingVars } from './options.mjs';
import { seedConfig } from './seed.mjs';

const OPTIONS_PATH = '/data/options.json';
const CONFIG_PATH = '/config/mcp.json';
const EXAMPLE_PATH = '/opt/ha/mcp.json.example';
const log = (msg) => console.log(`[mcp-hub app] ${msg}`);

let env;
try {
  const options = JSON.parse(fs.readFileSync(OPTIONS_PATH, 'utf8'));
  const bcrypt = createRequire('/app/package.json')('bcryptjs');
  env = buildHubEnv(options, (pw) => bcrypt.hashSync(pw, 10));
} catch (err) {
  console.error(`[mcp-hub app] config error: ${err.message}`);
  process.exit(1);
}

if (seedConfig(CONFIG_PATH, EXAMPLE_PATH)) {
  log('No mcp.json found; created one from the example.');
  log('Edit it in /addon_configs/<this app>/mcp.json (set your mail addresses), then restart the App.');
}

const fullEnv = { ...process.env, ...env, HOME: '/home/node' };
for (const name of missingVars(fs.readFileSync(CONFIG_PATH, 'utf8'), fullEnv)) {
  log(`WARNING: mcp.json references \${${name}} but no env entry defines it; mcp-hub will reject the config. Add it under "env" in the App options.`);
}

execFileSync('chown', ['-R', '1000:1000', '/data', '/config']);

const envNames = Object.keys(env).filter((k) => !['PASSWORD_HASH', 'TOTP_SECRET'].includes(k));
log(`Starting mcp-hub: external_url=${env.EXTERNAL_URL} trusted_proxies=${env.TRUSTED_PROXIES || '(none)'} two_factor=${env.TWO_FACTOR} env=[${envNames.join(', ')}]`);

process.chdir('/app');
process.execve(
  '/usr/bin/setpriv',
  ['setpriv', '--reuid=1000', '--regid=1000', '--init-groups', '--inh-caps=-all', 'node', 'dist/index.js'],
  fullEnv,
);
